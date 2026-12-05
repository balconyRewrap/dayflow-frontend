import { isCalendarDate } from '../lib/datetime';
import { isValidTimeZone } from './account';
import { isNonnegativeInteger } from './briefing';
import { ApiError, isRecord, type ApiClient } from './client';
import { isInstant, isResourceId, type EnergyLevel } from './study';

export type ExecutionTarget = { task_id: string } & (
  { plan_id?: never; block_id?: never } | { plan_id: string; block_id: string }
);
export type FinishOutcome = 'session_finished' | 'task_completed' | 'incomplete';
export type FinishDetails = { outcome: FinishOutcome } & (
  { remaining_minutes?: number | null; preserve_remaining?: never } |
  { preserve_remaining: true; remaining_minutes?: never }
);
export type SelfReportDetails = FinishDetails & { active_minutes: number; work_date: string };
export type SessionStatus = 'active' | 'paused' | 'finished' | 'incomplete' | 'cancelled';
export type StudySession = {
  id: string;
  task_id: string;
  plan_id: string | null;
  block_id: string | null;
  status: SessionStatus;
  source: 'measured' | 'self_reported';
  session_revision: number;
  base_revision: number;
  server_time: string;
  started_at: string | null;
  ended_at: string | null;
  work_date: string;
  timezone: string;
  active_minutes: number;
  completed_task: boolean;
  remaining_minutes: number | null;
  original_estimate_minutes: number;
  planned_minutes: number | null;
  started_late: boolean | null;
  ended_late: boolean | null;
  ended_early: boolean | null;
};

const actions = [
  'on_track', 'completed', 'need_more_time', 'not_started', 'need_break', 'harder_than_expected', 'energy_changed',
] as const;
export type ProgressAction = typeof actions[number];
export type ProgressInput = {
  action: ProgressAction;
  task_id?: string;
  plan_id?: string;
  block_id?: string;
  session_id?: string;
  session_revision?: number;
  reminder_revision?: number;
  remaining_minutes?: number;
  check_in?: { energy: EnergyLevel; high_focus_minutes: number };
};
type ProgressReceipt = {
  action: ProgressAction;
  hints: string[];
  session: StudySession | null;
};

function protocolError(): never {
  throw new ApiError('protocol');
}

function isProgressAction(value: unknown): value is ProgressAction {
  return actions.some((action) => action === value);
}

function isSessionStatus(value: unknown): value is SessionStatus {
  return value === 'active' || value === 'paused' || value === 'finished' ||
    value === 'incomplete' || value === 'cancelled';
}

function nullableInstant(value: unknown): value is string | null {
  return value === null || isInstant(value);
}

function nullableMinutes(value: unknown): value is number | null {
  return value === null || isNonnegativeInteger(value);
}

function nullableBoolean(value: unknown): value is boolean | null {
  return value === null || typeof value === 'boolean';
}

function decodeSession(value: unknown): StudySession {
  if (!isRecord(value) || !isResourceId(value.id) || !isResourceId(value.task_id) ||
      !(value.plan_id === null && value.block_id === null || isResourceId(value.plan_id) && isResourceId(value.block_id)) ||
      !isSessionStatus(value.status) || (value.source !== 'measured' && value.source !== 'self_reported') ||
      !isNonnegativeInteger(value.session_revision) || value.session_revision < 1 ||
      !isNonnegativeInteger(value.base_revision) || !isInstant(value.server_time) ||
      !nullableInstant(value.started_at) || !nullableInstant(value.ended_at) ||
      typeof value.work_date !== 'string' || !isCalendarDate(value.work_date) || !isValidTimeZone(value.timezone) ||
      !isNonnegativeInteger(value.active_minutes) || !isNonnegativeInteger(value.original_estimate_minutes) ||
      typeof value.completed_task !== 'boolean' || !nullableMinutes(value.remaining_minutes) ||
      !nullableMinutes(value.planned_minutes) || !nullableBoolean(value.started_late) ||
      !nullableBoolean(value.ended_late) || !nullableBoolean(value.ended_early)) return protocolError();
  return value as StudySession;
}

function decodeSessionForTarget(value: unknown, target: ExecutionTarget, source: StudySession['source']): StudySession {
  const result = decodeSession(value);
  if (result.task_id !== target.task_id || result.plan_id !== (target.plan_id ?? null) ||
      result.block_id !== (target.block_id ?? null) || result.source !== source) return protocolError();
  return result;
}

function decodeCurrent(value: unknown): StudySession | null {
  if (!isRecord(value)) return protocolError();
  if (value.session === null) return null;
  const result = decodeSession(value.session);
  if (result.source !== 'measured' || (result.status !== 'active' && result.status !== 'paused')) return protocolError();
  return result;
}

function decodeProgress(value: unknown, input: ProgressInput): ProgressReceipt {
  if (!isRecord(value) || !isResourceId(value.id) || !isProgressAction(value.action) || value.action !== input.action ||
      !Array.isArray(value.hints) || !value.hints.every((hint) => typeof hint === 'string') ||
      (input.task_id !== undefined && value.task_id !== input.task_id) ||
      (input.block_id !== undefined && value.block_id !== input.block_id)) return protocolError();
  const session = value.session === null ? null : decodeSession(value.session);
  if (input.session_id !== undefined && session !== null && session.id !== input.session_id) return protocolError();
  return { action: value.action, hints: value.hints, session };
}

function sessionPath(id: string): `/sessions/${string}` {
  if (!isResourceId(id)) return protocolError();
  return `/sessions/${id}`;
}

type Transition = { action: 'pause' } | { action: 'resume' } | { action: 'finish'; details: FinishDetails };

export function createExecutionApi(client: ApiClient) {
  return {
    current: () => client.request({ path: '/sessions/current', decode: decodeCurrent }),
    start: (target: ExecutionTarget, idempotencyKey: string) => client.request({
      path: '/sessions/start', method: 'POST', body: target, idempotencyKey,
      decode: (value) => {
        const result = decodeSessionForTarget(value, target, 'measured');
        return result.status === 'active' ? result : protocolError();
      },
    }),
    transition: (current: StudySession, transition: Transition, idempotencyKey: string) => client.request({
      path: `${sessionPath(current.id)}/${transition.action}`, method: 'POST', idempotencyKey,
      body: { session_revision: current.session_revision, ...('details' in transition ? transition.details : {}) },
      decode: (value) => {
        const result = decodeSession(value);
        const status = transition.action === 'pause' ? 'paused' : transition.action === 'resume' ? 'active'
          : transition.details.outcome === 'incomplete' ? 'incomplete' : 'finished';
        if (result.id !== current.id || result.task_id !== current.task_id ||
            result.plan_id !== current.plan_id || result.block_id !== current.block_id ||
            result.status !== status || result.source !== 'measured' ||
            result.completed_task !== (transition.action === 'finish' && transition.details.outcome === 'task_completed') ||
            result.session_revision <= current.session_revision) return protocolError();
        return result;
      },
    }),
    selfReport: (target: ExecutionTarget, details: SelfReportDetails, idempotencyKey: string) =>
      client.request({
        path: '/sessions/self-reports', method: 'POST', body: { ...target, ...details }, idempotencyKey,
        decode: (value) => {
          const result = decodeSessionForTarget(value, target, 'self_reported');
          const status = details.outcome === 'incomplete' ? 'incomplete' : 'finished';
          return result.status === status && result.active_minutes === details.active_minutes && result.work_date === details.work_date &&
            result.completed_task === (details.outcome === 'task_completed') ? result : protocolError();
        },
      }),
    progress: (body: ProgressInput, idempotencyKey: string) => client.request({
      path: '/progress-check-ins', method: 'POST', body, idempotencyKey,
      decode: (value) => decodeProgress(value, body),
    }),
  };
}
