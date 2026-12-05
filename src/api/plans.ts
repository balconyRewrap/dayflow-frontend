import { isCalendarDate } from '../lib/datetime';
import { isValidTimeZone } from './account';
import {
  decodeBlock, decodePlan, decodeRisk, isNonnegativeInteger,
  type ActivePlan, type DeadlineRisk, type PlanBlock,
} from './briefing';
import { ApiError, isRecord, type ApiClient } from './client';
import { isInstant, isResourceId } from './study';

type UnallocatedWork = { task_id: string; remaining_minutes: number | null; reason: string };
type EstimateSuggestion = { task_id: string; minutes: number; sample_count: number };

export type PlanCandidate = {
  id: string;
  blocks: PlanBlock[];
  study_minutes?: number;
  high_focus_minutes?: number;
  unallocated: UnallocatedWork[];
  risks: DeadlineRisk[];
  strategy?: string;
  explanation?: string;
  estimate_suggestion?: EstimateSuggestion;
  diff?: { added: string[]; removed: string[]; moved: string[] };
};

export type PlanProposal = {
  id: string;
  date: string;
  timezone: string;
  base_revision: number;
  status: 'pending' | 'confirmed' | 'rejected' | 'expired';
  expires_at: string;
  candidates: PlanCandidate[];
  proposed_changes: Record<string, unknown>[];
};

export type DraftBlock = { id?: string; task_id: string | null; start: string; end: string; locked: boolean };
export type DraftInput = {
  base_revision: number;
  blocks: DraftBlock[];
  late_task_ids: string[];
  unlock_ids: string[];
};
export type ConfirmInput = { candidate_id: string; late_task_ids: string[]; accept_changes?: boolean };
type PlanRequest = { date: string; base_revision: number };
type GenerationResult = { kind: 'proposal'; proposal: PlanProposal }
  | { kind: 'clarification' | 'infeasible'; message: string };

function protocolError(): never {
  throw new ApiError('protocol');
}

function decodeUnallocated(value: unknown): UnallocatedWork {
  if (!isRecord(value) || !isResourceId(value.task_id) || typeof value.reason !== 'string' ||
      (value.remaining_minutes !== null && !isNonnegativeInteger(value.remaining_minutes))) return protocolError();
  return { task_id: value.task_id, remaining_minutes: value.remaining_minutes, reason: value.reason };
}

function decodeEstimate(value: unknown): EstimateSuggestion {
  if (!isRecord(value) || !isResourceId(value.task_id) || !isNonnegativeInteger(value.minutes) ||
      value.minutes < 1 || !isNonnegativeInteger(value.sample_count) || value.sample_count < 3) return protocolError();
  return { task_id: value.task_id, minutes: value.minutes, sample_count: value.sample_count };
}

function distinct(ids: string[]): boolean {
  return new Set(ids).size === ids.length;
}

function decodeDiff(value: unknown): NonNullable<PlanCandidate['diff']> {
  if (!isRecord(value) ||
      !Array.isArray(value.added) || !value.added.every(isResourceId) ||
      !Array.isArray(value.removed) || !value.removed.every(isResourceId) ||
      !Array.isArray(value.moved) || !value.moved.every(isResourceId)) return protocolError();
  return { added: value.added, removed: value.removed, moved: value.moved };
}

function decodeCandidate(value: unknown): PlanCandidate {
  if (!isRecord(value) || !isResourceId(value.id) || !Array.isArray(value.blocks) ||
      (value.study_minutes !== undefined && !isNonnegativeInteger(value.study_minutes)) ||
      (value.high_focus_minutes !== undefined && !isNonnegativeInteger(value.high_focus_minutes)) ||
      (value.unallocated !== undefined && !Array.isArray(value.unallocated)) ||
      (value.risks !== undefined && !Array.isArray(value.risks)) ||
      (value.strategy !== undefined && typeof value.strategy !== 'string') ||
      (value.explanation !== undefined && typeof value.explanation !== 'string')) return protocolError();
  const blocks = value.blocks.map(decodeBlock);
  if (!distinct(blocks.map(({ id }) => id))) return protocolError();
  return {
    id: value.id, blocks, study_minutes: value.study_minutes, high_focus_minutes: value.high_focus_minutes,
    strategy: value.strategy, explanation: value.explanation,
    unallocated: value.unallocated?.map(decodeUnallocated) ?? [],
    risks: value.risks?.map(decodeRisk) ?? [],
    estimate_suggestion: value.estimate_suggestion === undefined ? undefined : decodeEstimate(value.estimate_suggestion),
    diff: value.diff === undefined || value.diff === null ? undefined : decodeDiff(value.diff),
  };
}

export function decodeProposal(value: unknown): PlanProposal {
  if (!isRecord(value) || !isResourceId(value.id) || typeof value.date !== 'string' || !isCalendarDate(value.date) ||
      !isValidTimeZone(value.timezone) || !isNonnegativeInteger(value.base_revision) || !isInstant(value.expires_at) ||
      (value.status !== 'pending' && value.status !== 'confirmed' && value.status !== 'rejected' && value.status !== 'expired') ||
      !Array.isArray(value.candidates) || value.candidates.length > 2 ||
      !Array.isArray(value.proposed_changes) || !value.proposed_changes.every(isRecord)) return protocolError();
  const candidates = value.candidates.map(decodeCandidate);
  if (!distinct(candidates.map(({ id }) => id))) return protocolError();
  return {
    id: value.id, date: value.date, timezone: value.timezone, base_revision: value.base_revision,
    status: value.status, expires_at: value.expires_at, candidates, proposed_changes: value.proposed_changes,
  };
}

function decodeExpectedProposal(value: unknown, date: string, id?: string): PlanProposal {
  const proposal = decodeProposal(value);
  return proposal.date === date && (id === undefined || proposal.id === id) ? proposal : protocolError();
}

function decodeGeneration(value: unknown, date: string): GenerationResult {
  if (!isRecord(value) || typeof value.message !== 'string') return protocolError();
  if (value.kind === 'proposal') return { kind: value.kind, proposal: decodeExpectedProposal(value.proposal, date) };
  if ((value.kind === 'clarification' || value.kind === 'infeasible') && value.proposal === null) {
    return { kind: value.kind, message: value.message };
  }
  return protocolError();
}

function proposalPath(id: string): `/proposals/${string}` {
  if (!isResourceId(id)) return protocolError();
  return `/proposals/${id}`;
}

function decodeProviderConsent(value: unknown): boolean {
  return isRecord(value) && typeof value.provider_processing_acknowledged === 'boolean'
    ? value.provider_processing_acknowledged : protocolError();
}

export function createPlansApi(client: ApiClient) {
  return {
    providerConsent: () => client.request({ path: '/me', decode: decodeProviderConsent }),
    acknowledgeProvider: () => client.request({
      path: '/me', method: 'PATCH', body: { provider_processing_acknowledged: true }, decode: decodeProviderConsent,
    }),
    generate: (body: PlanRequest) => client.request({
      path: '/plans/generate', method: 'POST', body, decode: (value) => decodeGeneration(value, body.date),
    }),
    replan: (body: PlanRequest) => client.request({
      path: '/plans/replan', method: 'POST', body, decode: (value) => decodeGeneration(value, body.date),
    }),
    draft: (date: string, body: DraftInput, idempotencyKey: string) => client.request({
      path: `/plans/${date}/drafts`, method: 'POST', body, idempotencyKey,
      decode: (value) => decodeExpectedProposal(value, date),
    }),
    edit: (date: string, id: string, body: DraftInput) => client.request({
      path: proposalPath(id), method: 'PATCH', body, decode: (value) => decodeExpectedProposal(value, date, id),
    }),
    confirm: (date: string, id: string, body: ConfirmInput, idempotencyKey: string): Promise<ActivePlan> =>
      client.request({
        path: `${proposalPath(id)}/confirm`, method: 'POST', body, idempotencyKey,
        decode: (value) => decodePlan(value, date),
      }),
    reject: (date: string, id: string) => client.request({
      path: `${proposalPath(id)}/reject`, method: 'POST', decode: (value) => decodeExpectedProposal(value, date, id),
    }),
  };
}
