import { isRecord } from '../api/client';
import type { ExecutionTarget, SelfReportDetails } from '../api/execution';
import { isResourceId } from '../api/study';
import { isCalendarDate } from '../lib/datetime';

export type PendingStudyReport = { key: string; target: ExecutionTarget; details: SelfReportDetails };

function wholeMinutes(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

export function decodePendingStudyReport(saved: string): PendingStudyReport {
  const record: unknown = JSON.parse(saved);
  if (!isRecord(record) || typeof record.key !== 'string' || !/^execution-[a-z0-9-]{1,118}$/.test(record.key) ||
      !isRecord(record.target) || !isRecord(record.details)) {
    throw new Error('Invalid stored study report.');
  }
  const { task_id, plan_id, block_id } = record.target;
  const { outcome, remaining_minutes, preserve_remaining, active_minutes, work_date } = record.details;
  if (!isResourceId(task_id) ||
      (outcome !== 'session_finished' && outcome !== 'task_completed' && outcome !== 'incomplete') ||
      (remaining_minutes != null && !wholeMinutes(remaining_minutes, 0, 14400)) ||
      (preserve_remaining !== undefined && (preserve_remaining !== true ||
        remaining_minutes !== undefined || outcome === 'task_completed')) ||
      (outcome === 'task_completed' && remaining_minutes != null && remaining_minutes !== 0) ||
      !wholeMinutes(active_minutes, 1, 1440) || typeof work_date !== 'string' || !isCalendarDate(work_date)) {
    throw new Error('Invalid stored study report.');
  }

  let target: ExecutionTarget;
  if (plan_id === undefined && block_id === undefined) {
    target = { task_id };
  } else if (isResourceId(plan_id) && isResourceId(block_id)) {
    target = { task_id, plan_id, block_id };
  } else {
    throw new Error('Invalid stored study report.');
  }
  const facts = { outcome, active_minutes, work_date } as const;
  const details = preserve_remaining ? { ...facts, preserve_remaining: true } as const : { ...facts,
    ...(remaining_minutes === undefined ? {} : { remaining_minutes }),
  };
  return { key: record.key, target, details };
}
