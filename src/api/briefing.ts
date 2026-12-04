import { isValidTimeZone } from './account';
import { ApiError, isRecord, type ApiClient } from './client';
import {
  decodeCheckIn, decodeStudyTask, isInstant, isResourceId, type DailyCheckIn, type StudyTask,
} from './study';

export type DeadlineRisk = {
  task_id: string;
  deadline: string;
  status: 'overdue' | 'at_risk' | 'insufficient_information' | 'no_known_time_conflict';
  reported_missed: boolean;
  shortfall_minutes: number | null;
  affected_task_ids: string[];
};

export type PlanBlock = {
  id: string;
  task_id: string | null;
  title: string;
  kind: 'study' | 'rest';
  load: string | null;
  start: string;
  end: string;
  planned_minutes?: number;
  locked: boolean;
  fixed: boolean;
};

export type ActivePlan = {
  date: string;
  timezone: string;
  id: string | null;
  base_revision?: number;
  revision: number | null;
  blocks: PlanBlock[];
  study_minutes?: number;
  high_focus_minutes?: number;
  replan_needed?: boolean;
};

type HistoryHint = {
  id: string;
  activity_type: string;
  count: number;
  load: 'low' | 'medium' | 'high';
  source: 'measured' | 'self_reported';
  median_ratio: number;
};

export type Briefing = {
  date: string;
  timezone: string;
  plan: ActivePlan;
  tasks: StudyTask[];
  risks: DeadlineRisk[];
  availability_confirmed: boolean;
  available_minutes: number | null;
  check_in: DailyCheckIn | null;
  history_hints: HistoryHint[];
};

type BlockProgress = {
  block_id: string;
  task_id: string;
  outcome: string;
  started_at: string | null;
  planned_after_deadline: boolean;
};

export type TimelineProgress = {
  plan_id: string | null;
  plan_revision: number | null;
  blocks: BlockProgress[];
};

function protocolError(): never {
  throw new ApiError('protocol');
}

export function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function decodeRisk(value: unknown): DeadlineRisk {
  if (!isRecord(value) || !isResourceId(value.task_id) || !isInstant(value.deadline) ||
      (value.status !== 'overdue' && value.status !== 'at_risk' &&
        value.status !== 'insufficient_information' && value.status !== 'no_known_time_conflict') ||
      typeof value.reported_missed !== 'boolean' ||
      (value.shortfall_minutes !== null && !isNonnegativeInteger(value.shortfall_minutes)) ||
      !Array.isArray(value.affected_task_ids) || !value.affected_task_ids.every(isResourceId)) {
    return protocolError();
  }
  return {
    task_id: value.task_id, deadline: value.deadline, status: value.status, reported_missed: value.reported_missed,
    shortfall_minutes: value.shortfall_minutes, affected_task_ids: value.affected_task_ids,
  };
}

export function decodeBlock(value: unknown): PlanBlock {
  if (!isRecord(value) || !isResourceId(value.id) || (value.task_id !== null && !isResourceId(value.task_id)) ||
      !isInstant(value.start) || !isInstant(value.end) || Date.parse(value.end) <= Date.parse(value.start) ||
      (value.kind !== 'study' && value.kind !== 'rest') || typeof value.title !== 'string' ||
      (value.load !== null && typeof value.load !== 'string') ||
      (value.planned_minutes !== undefined && !isNonnegativeInteger(value.planned_minutes)) ||
      typeof value.locked !== 'boolean' || typeof value.fixed !== 'boolean') {
    return protocolError();
  }
  return {
    id: value.id, task_id: value.task_id, title: value.title, kind: value.kind, load: value.load,
    start: value.start, end: value.end, planned_minutes: value.planned_minutes, locked: value.locked, fixed: value.fixed,
  };
}

export function decodePlan(value: unknown, date: string): ActivePlan {
  if (!isRecord(value) || value.date !== date || !isValidTimeZone(value.timezone) ||
      !Array.isArray(value.blocks) || (value.id !== null && !isResourceId(value.id)) ||
      (value.id === null ? value.revision !== null || value.blocks.length !== 0 : !isNonnegativeInteger(value.revision)) ||
      (value.base_revision !== undefined && !isNonnegativeInteger(value.base_revision)) ||
      (value.study_minutes !== undefined && !isNonnegativeInteger(value.study_minutes)) ||
      (value.high_focus_minutes !== undefined && !isNonnegativeInteger(value.high_focus_minutes)) ||
      (value.replan_needed !== undefined && typeof value.replan_needed !== 'boolean')) {
    return protocolError();
  }
  return {
    date, timezone: value.timezone, id: value.id, revision: value.revision as number | null, base_revision: value.base_revision,
    blocks: value.blocks.map(decodeBlock), study_minutes: value.study_minutes,
    high_focus_minutes: value.high_focus_minutes, replan_needed: value.replan_needed,
  };
}

function readHistoryHint(value: unknown): HistoryHint[] {
  if (!isRecord(value) || typeof value.id !== 'string' || typeof value.activity_type !== 'string' ||
      !isNonnegativeInteger(value.count) || value.count < 3 ||
      typeof value.median_ratio !== 'number' || !Number.isFinite(value.median_ratio) || value.median_ratio <= 0 ||
      (value.load !== 'low' && value.load !== 'medium' && value.load !== 'high') ||
      (value.source !== 'measured' && value.source !== 'self_reported')) {
    return [];
  }
  return [{
    id: value.id, activity_type: value.activity_type, count: value.count, load: value.load,
    source: value.source, median_ratio: value.median_ratio,
  }];
}

function decodeBriefing(value: unknown, date: string): Briefing {
  if (!isRecord(value) || value.date !== date || !isValidTimeZone(value.timezone) ||
      !Array.isArray(value.tasks) || !Array.isArray(value.risks) ||
      typeof value.availability_confirmed !== 'boolean' ||
      (value.available_minutes !== null && !isNonnegativeInteger(value.available_minutes)) ||
      !Array.isArray(value.history_hints)) {
    return protocolError();
  }

  return {
    date, timezone: value.timezone, plan: decodePlan(value.plan, date),
    tasks: value.tasks.map(decodeStudyTask), risks: value.risks.map(decodeRisk),
    availability_confirmed: value.availability_confirmed, available_minutes: value.available_minutes,
    check_in: value.check_in === null ? null : decodeCheckIn(value.check_in, date),
    history_hints: value.history_hints.flatMap(readHistoryHint),
  };
}

function decodeBlockProgress(value: unknown): BlockProgress {
  if (!isRecord(value) || !isResourceId(value.block_id) || !isResourceId(value.task_id) ||
      typeof value.outcome !== 'string' || (value.started_at !== null && !isInstant(value.started_at)) ||
      typeof value.planned_after_deadline !== 'boolean') {
    return protocolError();
  }
  return {
    block_id: value.block_id, task_id: value.task_id, outcome: value.outcome,
    started_at: value.started_at, planned_after_deadline: value.planned_after_deadline,
  };
}

function decodeProgress(value: unknown, date: string): TimelineProgress {
  if (!isRecord(value) || value.date !== date ||
      (value.plan_id !== null && !isResourceId(value.plan_id)) ||
      (value.plan_revision !== null && !isNonnegativeInteger(value.plan_revision)) || !Array.isArray(value.blocks)) {
    return protocolError();
  }
  return { plan_id: value.plan_id, plan_revision: value.plan_revision, blocks: value.blocks.map(decodeBlockProgress) };
}

export function createBriefingApi(client: ApiClient) {
  return {
    briefing: (date: string) => client.request({
      path: `/briefing/${date}`, decode: (body) => decodeBriefing(body, date),
    }),
    timelineProgress: (date: string) => client.request({
      path: `/reminders/${date}`, decode: (body) => decodeProgress(body, date),
    }),
  };
}
