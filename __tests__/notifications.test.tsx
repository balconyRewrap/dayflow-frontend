import * as Notifications from 'expo-notifications';

import type { ActivePlan } from '../src/api/briefing';
import type { ApiClient } from '../src/api/client';
import type { StudySession } from '../src/api/execution';
import type { Session } from '../src/auth/session';
import {
  cancelAllDayFlowNotifications, computeDesiredNotifications, ensureNotificationSetup,
  isStaleNotificationAction, markResponseHandled, MORNING_CHANNEL_ID, parseNotificationResponse,
  reconcileNotifications, resetNotificationRuntimeForTests, STUDY_CHANNEL_ID,
} from '../src/notifications/scheduler';
import { syncNotificationsForPlan } from '../src/notifications/sync';

jest.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  SchedulableTriggerInputTypes: { DATE: 'date', DAILY: 'daily' },
  DEFAULT_ACTION_IDENTIFIER: 'expo.modules.notifications.actions.DEFAULT',
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => undefined),
  setNotificationCategoryAsync: jest.fn(async () => undefined),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true, canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted', granted: true })),
  getAllScheduledNotificationsAsync: jest.fn(async () => []),
  scheduleNotificationAsync: jest.fn(async () => 'notif-new'),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => undefined),
}));

const mocked = Notifications as jest.Mocked<typeof Notifications>;
const accountId = '36a02e24-985f-4dcf-95bd-99b90774d58c';
const nowMs = Date.parse('2026-12-05T08:00:00Z');

const basePlan: ActivePlan = {
  date: '2026-12-05',
  timezone: 'UTC',
  id: '406db858-a6fb-40ea-a5a3-4f61f8e0456a',
  revision: 2,
  base_revision: 2,
  blocks: [
    {
      id: 'b-short',
      task_id: 't-1',
      title: 'Short reading',
      kind: 'study',
      start: '2026-12-05T09:00:00Z',
      end: '2026-12-05T09:30:00Z',
      locked: false,
      fixed: false,
      load: 'normal',
    },
    {
      id: 'b-break',
      task_id: null,
      title: 'Break',
      kind: 'rest',
      start: '2026-12-05T09:30:00Z',
      end: '2026-12-05T09:45:00Z',
      locked: false,
      fixed: false,
      load: 'low',
    },
    {
      id: 'b-long',
      task_id: 't-2',
      title: 'Deep problem set',
      kind: 'study',
      start: '2026-12-05T10:00:00Z',
      end: '2026-12-05T11:30:00Z',
      locked: false,
      fixed: false,
      load: 'high',
    },
  ],
};

beforeEach(() => {
  jest.clearAllMocks();
  resetNotificationRuntimeForTests();
});

describe('Local Android notifications (M08)', () => {
  it('schedules only an end reminder for short blocks, skips breaks, and uses ~30m cadence for long blocks', () => {
    const desired = computeDesiredNotifications({
      accountId,
      nowMs,
      preferences: { reminders_enabled: true, morning_reminder_time: '08:00' },
      plan: basePlan,
    });

    const morning = desired.filter((item) => item.data.kind === 'morning');
    const shortBlock = desired.filter((item) => item.data.blockId === 'b-short');
    const breakBlock = desired.filter((item) => item.data.blockId === 'b-break');
    const longBlock = desired.filter((item) => item.data.blockId === 'b-long');

    expect(morning).toHaveLength(1);
    expect(morning[0].channelId).toBe(MORNING_CHANNEL_ID);
    expect(morning[0].trigger).toEqual({ kind: 'daily', hour: 8, minute: 0 });

    expect(shortBlock).toHaveLength(1);
    expect(shortBlock[0].trigger).toEqual({ kind: 'date', timestampMs: Date.parse('2026-12-05T09:30:00Z') });
    expect(shortBlock[0].channelId).toBe(STUDY_CHANNEL_ID);

    expect(breakBlock).toHaveLength(0);

    // 10:00-11:30 (90m) -> 10:30, 11:00, and end 11:30.
    expect(longBlock.map((item) => item.trigger)).toEqual([
      { kind: 'date', timestampMs: Date.parse('2026-12-05T10:30:00Z') },
      { kind: 'date', timestampMs: Date.parse('2026-12-05T11:00:00Z') },
      { kind: 'date', timestampMs: Date.parse('2026-12-05T11:30:00Z') },
    ]);
  });

  it('skips reminders for paused sessions and reconciles obsolete revisions without duplicating active ones', async () => {
    const pausedSession: StudySession = {
      id: 'sess-1',
      task_id: 't-2',
      plan_id: basePlan.id,
      block_id: 'b-long',
      status: 'paused',
      source: 'measured',
      session_revision: 3,
      base_revision: 2,
      server_time: '2026-12-05T10:15:00Z',
      started_at: '2026-12-05T10:00:00Z',
      ended_at: null,
      work_date: '2026-12-05',
      timezone: 'UTC',
      active_minutes: 15,
      completed_task: false,
      remaining_minutes: 75,
      original_estimate_minutes: 90,
      planned_minutes: 90,
      started_late: false,
      ended_late: null,
      ended_early: null,
    };

    const shortKey = `study:${accountId}:${basePlan.id}:2:b-short:none:0:${Date.parse('2026-12-05T09:30:00Z')}`;
    const staleRevKey = `study:${accountId}:${basePlan.id}:1:b-long:none:0:${Date.parse('2026-12-05T11:30:00Z')}`;
    const pausedBlockKey = `study:${accountId}:${basePlan.id}:2:b-long:none:0:${Date.parse('2026-12-05T11:30:00Z')}`;

    mocked.getAllScheduledNotificationsAsync.mockResolvedValueOnce([
      { identifier: 'keep-short', content: { data: { kind: 'study', dedupeKey: shortKey, accountId } }, trigger: null } as never,
      { identifier: 'dup-short', content: { data: { kind: 'study', dedupeKey: shortKey, accountId } }, trigger: null } as never,
      { identifier: 'old-rev', content: { data: { kind: 'study', dedupeKey: staleRevKey, accountId } }, trigger: null } as never,
      { identifier: 'paused-long', content: { data: { kind: 'study', dedupeKey: pausedBlockKey, accountId } }, trigger: null } as never,
    ]);

    const result = await reconcileNotifications({
      accountId,
      nowMs,
      preferences: { reminders_enabled: true, morning_reminder_time: null },
      plan: basePlan,
      session: pausedSession,
    });

    expect(result).toEqual({ permitted: true, scheduled: 0, cancelled: 3 });
    expect(mocked.cancelScheduledNotificationAsync).toHaveBeenCalledWith('dup-short');
    expect(mocked.cancelScheduledNotificationAsync).toHaveBeenCalledWith('old-rev');
    expect(mocked.cancelScheduledNotificationAsync).toHaveBeenCalledWith('paused-long');
    expect(mocked.scheduleNotificationAsync).not.toHaveBeenCalled();
  });

  it('handles denied permissions gracefully and cancels all reminders on sign out', async () => {
    mocked.getPermissionsAsync.mockResolvedValueOnce({ status: 'denied', granted: false, canAskAgain: true } as never);
    mocked.requestPermissionsAsync.mockResolvedValueOnce({ status: 'denied', granted: false } as never);

    const permitted = await ensureNotificationSetup(true);
    expect(permitted).toBe(false);

    await cancelAllDayFlowNotifications();
    expect(mocked.cancelAllScheduledNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('rejects stale notification responses and deduplicates repeated taps', () => {
    const parsed = parseNotificationResponse({
      notification: {
        request: {
          identifier: 'n-1',
          content: {
            data: {
              kind: 'study',
              dedupeKey: 'k1',
              accountId,
              taskId: 't-2',
              planId: basePlan.id,
              planRevision: 1,
              blockId: 'b-long',
              sessionId: 'sess-1',
              sessionRevision: 1,
            },
          },
        },
      },
      actionIdentifier: 'on_track',
    } as never);

    expect(parsed).not.toBeNull();
    expect(markResponseHandled('n-1', 'on_track')).toBe(true);
    expect(markResponseHandled('n-1', 'on_track')).toBe(false);

    expect(isStaleNotificationAction(parsed!, {
      accountId: 'other-account',
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
    })).toBe(true);

    expect(isStaleNotificationAction(parsed!, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 2,
    })).toBe(true);

    expect(isStaleNotificationAction(parsed!, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
      currentSession: { id: 'sess-1', session_revision: 2 } as StudySession,
    })).toBe(true);

    expect(isStaleNotificationAction(parsed!, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
      currentSession: { id: 'sess-1', task_id: 't-2', block_id: 'b-long', session_revision: 1 } as StudySession,
    })).toBe(false);

    // Rejects action when a different study session or task/block is now active.
    expect(isStaleNotificationAction(parsed!, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
      currentSession: { id: 'sess-2', task_id: 't-2', block_id: 'b-long', session_revision: 1 } as StudySession,
    })).toBe(true);

    expect(isStaleNotificationAction(parsed!, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
      currentSession: null,
    })).toBe(true);

    expect(isStaleNotificationAction({ ...parsed!, sessionId: undefined, sessionRevision: undefined }, {
      accountId,
      currentPlanId: basePlan.id,
      currentPlanRevision: 1,
      currentSession: { id: 'sess-2', task_id: 't-1', block_id: 'b-short', session_revision: 1 } as StudySession,
    })).toBe(true);
  });

  it('fetches current session during plan sync so paused sessions do not reschedule on Today', async () => {
    const validTaskId = '7f0ab3e3-e6dd-4004-8eb6-051593ebde0e';
    const validBlockId = '360e8c89-c206-4cee-b806-3b52015c23da';
    const pausedSession: StudySession = {
      id: '9c1d4c3e-6b90-4a8e-9c2f-0e4a9d8f3b11',
      task_id: validTaskId,
      plan_id: basePlan.id,
      block_id: validBlockId,
      status: 'paused',
      source: 'measured',
      session_revision: 2,
      base_revision: 2,
      server_time: '2026-12-05T10:15:00Z',
      started_at: '2026-12-05T10:00:00Z',
      ended_at: null,
      work_date: '2026-12-05',
      timezone: 'UTC',
      active_minutes: 15,
      completed_task: false,
      remaining_minutes: 75,
      original_estimate_minutes: 90,
      planned_minutes: 90,
      started_late: false,
      ended_late: null,
      ended_early: null,
    };

    const fakeSession = {
      request: jest.fn(async ({ path, decode }: Parameters<ApiClient['request']>[0]) => {
        if (path === '/me') {
          return decode({ reminders_enabled: true, morning_reminder_time: null, use_history: true });
        }
        if (path === '/sessions/current') {
          return decode({ session: pausedSession });
        }
        throw new Error(`Unexpected path ${path}`);
      }),
    } as unknown as Session;

    const futurePlan: ActivePlan = {
      ...basePlan,
      blocks: [
        {
          id: validBlockId,
          task_id: validTaskId,
          title: 'Deep problem set',
          kind: 'study',
          start: new Date(Date.now() + 10 * 60_000).toISOString(),
          end: new Date(Date.now() + 100 * 60_000).toISOString(),
          locked: false,
          fixed: false,
          load: 'high',
        },
      ],
    };

    const result = await syncNotificationsForPlan(accountId, fakeSession, { plan: futurePlan });
    expect(result).toEqual({ permitted: true, scheduled: 0, cancelled: 0 });
    expect(mocked.scheduleNotificationAsync).not.toHaveBeenCalled();
  });
});
