import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';

import type { ActivePlan, PlanBlock, TimelineProgress } from '../api/briefing';
import type { StudySession } from '../api/execution';
import type { Preferences } from '../api/preferences';

export const STUDY_CHANNEL_ID = 'dayflow-study-reminders';
export const MORNING_CHANNEL_ID = 'dayflow-morning-briefing';
export const STUDY_CATEGORY_ID = 'dayflow-study-actions';

export const NOTIF_ACTION_COMPLETED = 'completed';
export const NOTIF_ACTION_ON_TRACK = 'on_track';
export const NOTIF_ACTION_NEED_MORE_TIME = 'need_more_time';

const STUDY_INTERVAL_MS = 30 * 60 * 1000;
const SHORT_BLOCK_THRESHOLD_MS = 35 * 60 * 1000;
const END_DEDUPE_WINDOW_MS = 10 * 60 * 1000;
const MIN_FUTURE_LEAD_MS = 60 * 1000;

export type NotificationKind = 'morning' | 'study';

export type DayFlowNotificationData = {
  kind: NotificationKind;
  dedupeKey: string;
  accountId: string;
  taskId?: string;
  planId?: string;
  planRevision?: number;
  blockId?: string;
  sessionId?: string;
  sessionRevision?: number;
  reminderRevision?: number;
};

export type DesiredNotification = {
  dedupeKey: string;
  channelId: string;
  categoryIdentifier?: string;
  title: string;
  body: string;
  trigger:
    | { kind: 'daily'; hour: number; minute: number }
    | { kind: 'date'; timestampMs: number };
  data: DayFlowNotificationData;
};

export type ComputeDesiredInput = {
  accountId: string;
  nowMs: number;
  preferences: Pick<Preferences, 'reminders_enabled' | 'morning_reminder_time'>;
  plan?: ActivePlan | null;
  progress?: TimelineProgress | null;
  session?: StudySession | null;
  taskTitles?: Map<string, string>;
};

export type ParsedNotificationAction = DayFlowNotificationData & {
  notificationId: string;
  actionIdentifier: string;
};

const handledResponses = new Set<string>();
let channelsInitialized = false;

export function resetNotificationRuntimeForTests() {
  handledResponses.clear();
  channelsInitialized = false;
}

function parseTimeParts(value: string | null): { hour: number; minute: number } | null {
  if (!value) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function isBlockDone(block: PlanBlock, progress?: TimelineProgress | null, session?: StudySession | null): boolean {
  if (session && session.block_id === block.id) {
    if (session.status === 'paused' || session.status === 'finished' ||
        session.status === 'incomplete' || session.status === 'cancelled') {
      return true;
    }
  }
  const item = progress?.blocks.find((entry) => entry.block_id === block.id);
  if (!item) return false;
  return item.outcome === 'completed' || item.outcome === 'task_completed' ||
    item.outcome === 'session_finished' || item.outcome === 'finished';
}

/**
 * Compute the desired local notifications for the current account, preferences, plan and session.
 */
export function computeDesiredNotifications(input: ComputeDesiredInput): DesiredNotification[] {
  const { accountId, nowMs, preferences, plan, progress, session, taskTitles } = input;
  if (!preferences.reminders_enabled) return [];

  const desired: DesiredNotification[] = [];
  const morning = parseTimeParts(preferences.morning_reminder_time);
  if (morning) {
    const dedupeKey = `morning:${accountId}:${morning.hour}:${morning.minute}`;
    desired.push({
      dedupeKey,
      channelId: MORNING_CHANNEL_ID,
      title: 'DayFlow morning briefing',
      body: 'Open Today to review your schedule, risks and daily check-in.',
      trigger: { kind: 'daily', hour: morning.hour, minute: morning.minute },
      data: { kind: 'morning', dedupeKey, accountId },
    });
  }

  if (!plan || !plan.id) return desired;

  for (const block of plan.blocks) {
    if (block.kind !== 'study') continue;
    if (isBlockDone(block, progress, session)) continue;

    const startMs = Date.parse(block.start);
    const endMs = Date.parse(block.end);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= nowMs + MIN_FUTURE_LEAD_MS) {
      continue;
    }

    const activeForBlock = session && session.block_id === block.id && session.status === 'active'
      ? session
      : undefined;
    const sessionId = activeForBlock?.id;
    const sessionRevision = activeForBlock?.session_revision;
    const label = (block.task_id && taskTitles?.get(block.task_id)) || block.title || 'Study block';

    const fireTimes: number[] = [];
    const durationMs = endMs - startMs;
    if (durationMs > SHORT_BLOCK_THRESHOLD_MS) {
      const anchorMs = Math.max(startMs, nowMs);
      for (let t = anchorMs + STUDY_INTERVAL_MS; t < endMs - END_DEDUPE_WINDOW_MS; t += STUDY_INTERVAL_MS) {
        if (t > nowMs + MIN_FUTURE_LEAD_MS) {
          fireTimes.push(t);
        }
      }
    }
    fireTimes.push(endMs);

    for (const fireAtMs of fireTimes) {
      const isEnd = fireAtMs === endMs;
      const dedupeKey = [
        'study', accountId, plan.id, plan.revision, block.id,
        sessionId ?? 'none', sessionRevision ?? 0, fireAtMs,
      ].join(':');
      desired.push({
        dedupeKey,
        channelId: STUDY_CHANNEL_ID,
        categoryIdentifier: STUDY_CATEGORY_ID,
        title: isEnd ? `Block ending: ${label}` : `Study check-in: ${label}`,
        body: isEnd
          ? 'Planned study block is ending. Mark completed, on track, or need more time.'
          : 'How is this study block going? Tap to update progress.',
        trigger: { kind: 'date', timestampMs: fireAtMs },
        data: {
          kind: 'study',
          dedupeKey,
          accountId,
          taskId: block.task_id ?? undefined,
          planId: plan.id,
          planRevision: plan.revision ?? undefined,
          blockId: block.id,
          sessionId,
          sessionRevision,
          reminderRevision: plan.revision ?? undefined,
        },
      });
    }
  }

  return desired;
}

export async function ensureNotificationSetup(requestPermission = false): Promise<boolean> {
  try {
    if (Platform.OS === 'android' && !channelsInitialized) {
      const defaultImportance = (
        Notifications as unknown as { AndroidImportance?: { DEFAULT?: number } }
      ).AndroidImportance?.DEFAULT ?? 3;
      await Notifications.setNotificationChannelAsync(STUDY_CHANNEL_ID, {
        name: 'Study progress reminders',
        importance: defaultImportance,
      });
      await Notifications.setNotificationChannelAsync(MORNING_CHANNEL_ID, {
        name: 'Morning briefing',
        importance: defaultImportance,
      });
      await Notifications.setNotificationCategoryAsync(STUDY_CATEGORY_ID, [
        { identifier: NOTIF_ACTION_COMPLETED, buttonTitle: 'Completed', options: { opensAppToForeground: true } },
        { identifier: NOTIF_ACTION_ON_TRACK, buttonTitle: 'On track', options: { opensAppToForeground: true } },
        { identifier: NOTIF_ACTION_NEED_MORE_TIME, buttonTitle: 'Need more time', options: { opensAppToForeground: true } },
      ]);
      channelsInitialized = true;
    }

    const current = await Notifications.getPermissionsAsync();
    if (current.granted || current.status === 'granted') return true;
    if (!requestPermission || current.canAskAgain === false) return false;
    const requested = await Notifications.requestPermissionsAsync();
    return Boolean(requested.granted || requested.status === 'granted');
  } catch {
    return false;
  }
}

function readNotificationData(raw: unknown): DayFlowNotificationData | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if ((record.kind !== 'morning' && record.kind !== 'study') ||
      typeof record.dedupeKey !== 'string' || typeof record.accountId !== 'string') {
    return null;
  }
  return {
    kind: record.kind,
    dedupeKey: record.dedupeKey,
    accountId: record.accountId,
    taskId: typeof record.taskId === 'string' ? record.taskId : undefined,
    planId: typeof record.planId === 'string' ? record.planId : undefined,
    planRevision: typeof record.planRevision === 'number' ? record.planRevision : undefined,
    blockId: typeof record.blockId === 'string' ? record.blockId : undefined,
    sessionId: typeof record.sessionId === 'string' ? record.sessionId : undefined,
    sessionRevision: typeof record.sessionRevision === 'number' ? record.sessionRevision : undefined,
    reminderRevision: typeof record.reminderRevision === 'number' ? record.reminderRevision : undefined,
  };
}

/**
 * Reconcile scheduled device notifications with the desired set, cancelling stale entries and avoiding duplicates.
 */
export async function reconcileNotifications(
  input: ComputeDesiredInput,
  options: { requestPermission?: boolean } = {},
): Promise<{ permitted: boolean; scheduled: number; cancelled: number }> {
  const desired = computeDesiredNotifications(input);
  const desiredByKey = new Map(desired.map((item) => [item.dedupeKey, item]));

  let existing: Notifications.NotificationRequest[] = [];
  try {
    existing = await Notifications.getAllScheduledNotificationsAsync();
  } catch {
    return { permitted: false, scheduled: 0, cancelled: 0 };
  }

  let cancelled = 0;
  const keptKeys = new Set<string>();
  for (const item of existing) {
    const data = readNotificationData(item.content?.data);
    if (!data) continue;
    const matchesCurrentAccount = data.accountId === input.accountId;
    if (matchesCurrentAccount && desiredByKey.has(data.dedupeKey) && !keptKeys.has(data.dedupeKey)) {
      keptKeys.add(data.dedupeKey);
      continue;
    }
    try {
      await Notifications.cancelScheduledNotificationAsync(item.identifier);
      cancelled += 1;
    } catch {
      // Best-effort cancellation.
    }
  }

  if (desired.length === 0) {
    return { permitted: true, scheduled: 0, cancelled };
  }

  const permitted = await ensureNotificationSetup(Boolean(options.requestPermission));
  if (!permitted) {
    return { permitted: false, scheduled: 0, cancelled };
  }

  let scheduled = 0;
  for (const item of desired) {
    if (keptKeys.has(item.dedupeKey)) continue;
    const trigger: Notifications.NotificationTriggerInput = item.trigger.kind === 'daily'
      ? {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour: item.trigger.hour,
          minute: item.trigger.minute,
          channelId: item.channelId,
        }
      : {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: new Date(item.trigger.timestampMs),
          channelId: item.channelId,
        };
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: item.title,
          body: item.body,
          categoryIdentifier: item.categoryIdentifier,
          data: item.data,
        },
        trigger,
      });
      scheduled += 1;
    } catch {
      // Notification delivery is best-effort on Android.
    }
  }

  return { permitted: true, scheduled, cancelled };
}

export async function cancelAllDayFlowNotifications(): Promise<void> {
  handledResponses.clear();
  try {
    await Notifications.cancelAllScheduledNotificationsAsync();
  } catch {
    // Best-effort cleanup on sign out or storage reset.
  }
}

export function parseNotificationResponse(
  response: Notifications.NotificationResponse | null | undefined,
): ParsedNotificationAction | null {
  if (!response) return null;
  const notificationId = response.notification?.request?.identifier;
  const actionIdentifier = response.actionIdentifier || Notifications.DEFAULT_ACTION_IDENTIFIER;
  const data = readNotificationData(response.notification?.request?.content?.data);
  if (!notificationId || !data) return null;
  return { ...data, notificationId, actionIdentifier };
}

export function markResponseHandled(notificationId: string, actionIdentifier: string): boolean {
  const key = `${notificationId}:${actionIdentifier}`;
  if (handledResponses.has(key)) return false;
  handledResponses.add(key);
  return true;
}

export function isStaleNotificationAction(
  parsed: DayFlowNotificationData,
  context: {
    accountId: string;
    currentPlanId?: string | null;
    currentPlanRevision?: number;
    currentSession?: StudySession | null;
  },
): boolean {
  if (parsed.accountId !== context.accountId) return true;
  if (parsed.kind !== 'study') return false;
  if (context.currentPlanId && parsed.planId && parsed.planId !== context.currentPlanId) {
    return true;
  }
  if (context.currentPlanId && parsed.planId && parsed.planId === context.currentPlanId &&
      context.currentPlanRevision !== undefined && parsed.planRevision !== undefined &&
      parsed.planRevision < context.currentPlanRevision) {
    return true;
  }
  if (parsed.sessionId) {
    if (!context.currentSession || parsed.sessionId !== context.currentSession.id) return true;
    if (parsed.sessionRevision !== undefined && parsed.sessionRevision < context.currentSession.session_revision) {
      return true;
    }
  }
  if (context.currentSession) {
    if (parsed.taskId && parsed.taskId !== context.currentSession.task_id) return true;
    if (parsed.blockId && context.currentSession.block_id && parsed.blockId !== context.currentSession.block_id) {
      return true;
    }
  }
  return false;
}
