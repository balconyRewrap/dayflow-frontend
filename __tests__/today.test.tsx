import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import type { Account, AccountApi } from '../src/api/account';
import { ApiError, type ApiClient, type ApiOperation } from '../src/api/client';
import type { Preferences } from '../src/api/preferences';
import type { DailyCheckIn, StudyTask } from '../src/api/study';
import { Session } from '../src/auth/session';
import { todayInTimeZone } from '../src/lib/datetime';
import { DaySetupScreen } from '../src/study/DaySetupScreen';
import { SettingsScreen } from '../src/study/SettingsScreen';
import { TodayScreen } from '../src/study/TodayScreen';

const account: Account = {
  id: '36a02e24-985f-4dcf-95bd-99b90774d58c', email: 'person@example.test', timezone: 'UTC', planning_revision: 0,
};
const planId = '406db858-a6fb-40ea-a5a3-4f61f8e0456a';
const blockId = '360e8c89-c206-4cee-b806-3b52015c23da';
const scheduledTask: StudyTask = {
  id: '7f0ab3e3-e6dd-4004-8eb6-051593ebde0e', title: 'Read economics', original_estimate_minutes: 30,
  estimate_minutes: 30, remaining_minutes: 30, status: 'pending', deadline: '2026-12-04T20:00:00Z',
};
const overdueTask: StudyTask = {
  ...scheduledTask, id: '3ec6b756-6b69-4165-9ee7-5e97b9711570', title: 'Submit problem set', deadline: '2026-12-02T18:00:00Z',
};

async function login(handler: (op: ApiOperation<unknown>) => unknown | Promise<unknown>) {
  const accountApi: AccountApi = {
    register: async () => undefined, login: async () => ({ access: 'access', refresh: 'refresh' }),
    logout: async () => undefined, refresh: async () => ({ access: 'access', refresh: 'refresh' }), me: async () => account,
  };
  const api: ApiClient = {
    async request({ decode, ...operation }) {
      return decode(await handler({ ...operation, decode: (body) => body }));
    },
  };
  const session = new Session(api, accountApi, {
    read: async () => null, write: async () => undefined, clear: async () => undefined,
    hasPendingLogout: () => false, markLogoutPending: () => undefined,
  });
  await session.restore();
  await session.signIn({ email: account.email, password: 'fixture' });
  return session;
}

function emptyBriefing(date: string, checkIn: DailyCheckIn | null = null) {
  return {
    date, timezone: 'UTC', availability_confirmed: false, available_minutes: null, check_in: checkIn,
    plan: { id: null, revision: null, date, timezone: 'UTC', blocks: [] },
    tasks: [], risks: [], history_hints: [],
  };
}

async function pressButton(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

function layout() {
  return <Stack screenOptions={{ headerShown: false, animation: 'none' }} />;
}

it('opens an empty Today and refreshes the briefing after a check-in changes', async () => {
  let checkIn: DailyCheckIn | null = null;
  const visited = jest.fn();
  const session = await login(({ path, method, body }) => {
    const [, resource, date] = path.split('/');
    visited(path, method);
    if (resource === 'briefing') return emptyBriefing(date, checkIn);
    if (resource === 'availability') return { date, timezone: 'UTC', confirmed: false, free: [], busy: [], effective: [] };
    if (resource === 'check-ins') {
      if (method === 'PUT') checkIn = { ...body as Omit<DailyCheckIn, 'day'>, day: date };
      if (checkIn === null) throw new ApiError('http', 404);
      return checkIn;
    }
    throw new Error(`Unexpected operation ${method} ${path}`);
  });

  await renderRouter({
    _layout: layout,
    index: () => <TodayScreen account={account} session={session} />,
    'day-setup': () => <DaySetupScreen account={account} session={session} />,
  });
  await screen.findByRole('header', { name: 'Today' });
  await screen.findByText('Study availability is unknown.');
  expect(screen.getByText('No confirmed plan for today.')).toBeTruthy();
  expect(screen.getByText('No remaining tasks.')).toBeTruthy();
  expect(screen.getByText('Check in to set your energy and high-focus budget.')).toBeTruthy();

  await pressButton('Availability and check-in');
  await screen.findByText('No check-in saved for this date.');
  await fireEvent.press(screen.getByRole('radio', { name: 'Low' }));
  await fireEvent.changeText(screen.getByLabelText('High-focus minutes'), '45');
  await pressButton('Save check-in');
  await screen.findByText('Check-in saved.');
  await pressButton('Back');
  await screen.findByText('Low energy · 45 min high-focus budget');
  expect(visited.mock.calls.filter(([path]) => path === `/briefing/${todayInTimeZone('UTC')}`).length)
    .toBeGreaterThanOrEqual(2);
  expect(visited.mock.calls.every(([, method]) => method === undefined || method === 'PUT')).toBe(true);
}, 20000);

it('shows missing progress independently of overdue deadlines and uses only qualified study hints', async () => {
  const session = await login(({ path }) => {
    const [, resource, date] = path.split('/');
    if (resource === 'reminders') return {
      date, plan_id: planId, plan_revision: 3, blocks: [{
        block_id: blockId, task_id: scheduledTask.id, outcome: 'awaiting_feedback',
        started_at: null, planned_after_deadline: false,
      }],
    };
    if (resource === 'briefing') return {
      ...emptyBriefing(date), availability_confirmed: true, available_minutes: 90,
      plan: { date, timezone: 'UTC', id: planId, revision: 3, study_minutes: 30, high_focus_minutes: 30, blocks: [{
        id: blockId, task_id: scheduledTask.id, title: scheduledTask.title, kind: 'study', load: 'high',
        locked: false, fixed: true, start: `${date}T09:00:00Z`, end: `${date}T09:30:00Z`,
      }] },
      tasks: [scheduledTask, overdueTask], risks: [{
        task_id: scheduledTask.id, deadline: scheduledTask.deadline, status: 'at_risk',
        reported_missed: false, shortfall_minutes: 15, affected_task_ids: [scheduledTask.id],
      }, {
        task_id: overdueTask.id, deadline: overdueTask.deadline, status: 'overdue',
        reported_missed: false, shortfall_minutes: null, affected_task_ids: [],
      }],
      history_hints: [{ id: 'pattern', activity_type: 'reading', load: 'medium', source: 'measured', count: 3, median_ratio: 1.5 },
        { id: 'small-sample', activity_type: 'spelling', load: 'low', source: 'measured', count: 1, median_ratio: 3 }],
    };
    throw new Error(`Unexpected operation ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <TodayScreen account={account} session={session} /> });

  expect(await screen.findByText('Scheduled time passed, no progress reported.')).toBeTruthy();
  expect(screen.getByText(/Deadline overdue ·/)).toBeTruthy();
  expect(screen.getByText(/Deadline at risk ·/)).toBeTruthy();
  expect(screen.getByText('15 min short of available study time.')).toBeTruthy();
  expect(screen.getByText('90 min available for study')).toBeTruthy();
  expect(screen.getByText('30 min planned study · 30 min high-focus')).toBeTruthy();
  expect(screen.getByText(/Median measured time was 1.5×/)).toBeTruthy();
  expect(screen.queryByText(/spelling/i)).toBeNull();
  expect(screen.queryByText('Reported as missed.')).toBeNull();
}, 20000);

it('ignores block progress for a different confirmed revision', async () => {
  const session = await login(({ path }) => {
    const [, resource, date] = path.split('/');
    if (resource === 'reminders') return {
      date, plan_id: planId, plan_revision: 1, blocks: [{
        block_id: blockId, task_id: scheduledTask.id, outcome: 'awaiting_feedback', started_at: null, planned_after_deadline: false,
      }],
    };
    return {
      ...emptyBriefing(date), plan: { date, timezone: 'UTC', id: planId, revision: 2, blocks: [{
        id: blockId, task_id: scheduledTask.id, title: scheduledTask.title, kind: 'study', load: 'high',
        locked: false, fixed: true, start: `${date}T09:00:00Z`, end: `${date}T09:30:00Z`,
      }] },
    };
  });
  await renderRouter({ _layout: layout, index: () => <TodayScreen account={account} session={session} /> });
  expect(await screen.findByText('Block progress is unavailable.')).toBeTruthy();
  expect(screen.queryByText('Scheduled time passed, no progress reported.')).toBeNull();
  expect(screen.getByText('Read economics')).toBeTruthy();
});

it('refreshes block progress and deadline risk while Today remains open', async () => {
  jest.useFakeTimers({ now: new Date('2026-12-04T09:29:00Z') });
  try {
    const blockEnd = '2026-12-04T09:30:00Z';
    const deadline = '2026-12-04T09:31:00Z';
    const session = await login(({ path }) => {
      const [, resource, date] = path.split('/');
      if (resource === 'reminders') return {
        date, plan_id: planId, plan_revision: 3, blocks: [{
          block_id: blockId, task_id: scheduledTask.id, started_at: null, planned_after_deadline: false,
          outcome: Date.now() >= Date.parse(blockEnd) ? 'awaiting_feedback' : 'scheduled',
        }],
      };
      return {
        ...emptyBriefing(date),
        plan: { date, timezone: 'UTC', id: planId, revision: 3, blocks: [{
          id: blockId, task_id: scheduledTask.id, title: scheduledTask.title, kind: 'study', load: 'high',
          locked: false, fixed: true, start: `${date}T09:00:00Z`, end: blockEnd,
        }] },
        tasks: [{ ...scheduledTask, deadline }],
        risks: [{
          task_id: scheduledTask.id, deadline, reported_missed: false, shortfall_minutes: null, affected_task_ids: [],
          status: Date.now() >= Date.parse(deadline) ? 'overdue' : 'no_known_time_conflict',
        }],
      };
    });
    await renderRouter({ _layout: layout, index: () => <TodayScreen account={account} session={session} /> });
    await screen.findByText('No deadline warnings in this briefing.');
    expect(screen.queryByText('Scheduled time passed, no progress reported.')).toBeNull();

    await act(async () => { await jest.advanceTimersByTimeAsync(61_000); });
    expect(screen.getByText('Scheduled time passed, no progress reported.')).toBeTruthy();
    expect(screen.queryByText(/Deadline overdue ·/)).toBeNull();

    await act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
    expect(screen.getByText(/Deadline overdue ·/)).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
}, 20000);

it('validates reminder time, saves history opt-out, and only clears history with confirmation', async () => {
  const written = jest.fn();
  let preferences: Preferences = { reminders_enabled: false, morning_reminder_time: '07:30:45', use_history: true };
  let rejectClear = true;
  const session = await login(({ path, method, body }) => {
    if (path === '/me') {
      if (method === 'PATCH') {
        written(path, method, body);
        preferences = { ...preferences, ...body as Partial<Preferences> };
      }
      return preferences;
    }
    if (path === '/history/clear') {
      written(path, method, body);
      if (rejectClear) {
        rejectClear = false;
        throw new ApiError('network');
      }
      return undefined;
    }
    throw new Error(`Unexpected operation ${method} ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <SettingsScreen account={account} session={session} /> });
  await screen.findByRole('radio', { name: 'Use history', checked: true });
  await fireEvent.press(screen.getByRole('radio', { name: 'Reminders on' }));
  await fireEvent.press(screen.getByRole('radio', { name: 'Opt out of history' }));
  await fireEvent.changeText(screen.getByLabelText('Morning reminder time (HH:mm)'), '24:00');
  await pressButton('Save settings');
  expect(screen.getByRole('alert')).toHaveTextContent(/Enter the morning reminder time/);
  expect(written).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Morning reminder time (HH:mm)'), '07:30');
  await pressButton('Save settings');
  await screen.findByText('Settings saved.');
  expect(written).toHaveBeenLastCalledWith('/me', 'PATCH', { reminders_enabled: true, use_history: false });
  expect(preferences.morning_reminder_time).toBe('07:30:45');
  await fireEvent.changeText(screen.getByLabelText('Morning reminder time (HH:mm)'), '08:15');
  await pressButton('Save settings');
  await screen.findByText('Settings saved.');
  expect(written).toHaveBeenLastCalledWith('/me', 'PATCH', { morning_reminder_time: '08:15' });

  await pressButton('Clear learning history');
  expect(screen.getByText(/discards pending AI proposals/)).toBeTruthy();
  expect(written).toHaveBeenCalledTimes(2);
  await pressButton('Cancel');
  expect(written).toHaveBeenCalledTimes(2);
  await pressButton('Clear learning history');
  await pressButton('Clear history');
  await screen.findByText(/Could not reach DayFlow/);
  expect(screen.getByRole('header', { name: 'Clear learning history?' })).toBeTruthy();
  await pressButton('Clear history');
  expect(await screen.findByText('Learning history cleared.')).toBeTruthy();
  expect(written).toHaveBeenLastCalledWith('/history/clear', 'POST', undefined);
}, 20000);

it('holds settings navigation and sign-out until a pending history change finishes', async () => {
  let release!: () => void;
  const pendingWrite = new Promise<void>((resolve) => { release = resolve; });
  let useHistory = true;
  const session = await login(async ({ path, method }) => {
    if (path === '/me') {
      if (method === 'PATCH') {
        await pendingWrite;
        useHistory = false;
      }
      return { reminders_enabled: false, morning_reminder_time: null, use_history: useHistory };
    }
    const date = path.split('/')[2];
    return {
      ...emptyBriefing(date), history_hints: useHistory
        ? [{ id: 'pattern', activity_type: 'reading', load: 'medium', source: 'measured', count: 3, median_ratio: 1.5 }]
        : [],
    };
  });
  await renderRouter({
    _layout: layout,
    index: () => <TodayScreen account={account} session={session} />,
    settings: () => <SettingsScreen account={account} session={session} />,
  });
  await screen.findByText(/Median measured time/);
  await pressButton('Settings');
  await fireEvent.press(await screen.findByRole('radio', { name: 'Opt out of history' }));
  await pressButton('Save settings');
  expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeDisabled();
  await act(async () => router.back());
  expect(screen.getByRole('header', { name: 'Settings' })).toBeTruthy();

  await act(async () => release());
  await screen.findByText('Settings saved.');
  await pressButton('Back');
  await screen.findByText('No confirmed plan for today.');
  expect(screen.queryByText(/Median measured time/)).toBeNull();
}, 20000);
