import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { AppState, type AppStateStatus } from 'react-native';

import type { Account, AccountApi } from '../src/api/account';
import type { Briefing, PlanBlock } from '../src/api/briefing';
import { ApiError, type ApiClient, type ApiOperation } from '../src/api/client';
import type { ExecutionTarget, StudySession } from '../src/api/execution';
import { Session } from '../src/auth/session';
import { todayInTimeZone } from '../src/lib/datetime';
import { ExecutionScreen } from '../src/study/ExecutionScreen';
import { PlanScreen } from '../src/study/PlanScreen';

const account: Account = {
  id: '36a02e24-985f-4dcf-95bd-99b90774d58c', email: 'person@example.test', timezone: 'UTC', planning_revision: 4,
};
const taskId = '406db858-a6fb-40ea-a5a3-4f61f8e0456a';
const planId = '360e8c89-c206-4cee-b806-3b52015c23da';
const blockId = '7f0ab3e3-e6dd-4004-8eb6-051593ebde0e';
const lockId = '3ec6b756-6b69-4165-9ee7-5e97b9711570';
const pastId = '221614a4-4d15-4759-a692-ad11b79a552b';
const sessionId = 'a56a9dce-132d-49e1-9cab-a658200c387b';
const reportId = 'dd068bf5-e703-4dc2-a352-f44d981e6845';
const proposalId = 'ccfb8f30-7ad3-4404-a327-212d4256d53d';
const candidateId = '20afa199-d3bd-488b-b4d3-821fea173e2d';
const target = { task_id: taskId, block_id: blockId, plan_id: planId };
const date = todayInTimeZone('UTC');
const time = (local: string) => `${date}T${local}:00Z`;
const block: PlanBlock = {
  id: blockId, task_id: taskId, title: 'Review economics', kind: 'study', load: 'high',
  start: time('10:00'), end: time('10:45'), locked: false, fixed: false, planned_minutes: 45,
};
const locked = { ...block, id: lockId, title: 'Locked reading', start: time('18:00'), end: time('18:45'), locked: true };
const past = { ...block, id: pastId, title: 'Completed notes', start: time('09:00'), end: time('09:45'), fixed: true };

function studyState(state: Partial<StudySession> = {}): StudySession {
  return {
    id: sessionId, ...target, source: 'measured', status: 'active', session_revision: 1, base_revision: 4,
    server_time: time('10:03'), started_at: time('10:03'), ended_at: null, work_date: date, timezone: 'UTC',
    active_minutes: 0, completed_task: false, remaining_minutes: 60,
    original_estimate_minutes: 80, planned_minutes: 45, started_late: true, ended_late: null, ended_early: null, ...state,
  };
}

function briefing(revision = 4, blocks = [past, block, locked]): Briefing {
  return {
    date, timezone: 'UTC', plan: { id: planId, date, timezone: 'UTC', revision: 1, base_revision: revision, blocks },
    tasks: [{ id: taskId, title: block.title, status: 'in_progress', deadline: null,
      estimate_minutes: 60, remaining_minutes: 60, original_estimate_minutes: 80, load: 'high' }],
    availability_confirmed: true, available_minutes: 120, check_in: null, risks: [], history_hints: [],
  };
}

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

function renderExecution(session: Session, initialTarget: ExecutionTarget = target) {
  function ReplanRoute() {
    const { replanDate } = useLocalSearchParams<{ replanDate?: string }>();
    return <PlanScreen account={account} session={session} replanDate={replanDate} />;
  }
  return renderRouter({
    _layout: () => <Stack screenOptions={{ headerShown: false, animation: 'none' }} />,
    index: () => <ExecutionScreen account={account} session={session} initialTarget={initialTarget} />,
    plan: ReplanRoute,
  });
}

function button(name: string) {
  return screen.getByRole('button', { name });
}

async function press(name: string) {
  await fireEvent.press(button(name));
}

function record(operation: ApiOperation<unknown>, writes: jest.Mock) {
  if (operation.method) writes(operation.path, operation.body, operation.idempotencyKey);
}

it('measures a study session through pause, restart, resume and an explicit early completion', async () => {
  let current: StudySession | null = null;
  const writes = jest.fn();
  const handler = (operation: ApiOperation<unknown>) => {
    record(operation, writes);
    switch (operation.path) {
      case '/sessions/current': return { session: current };
      case `/briefing/${date}`: return briefing();
      case '/sessions/start': return current = studyState();
      case `/sessions/${sessionId}/pause`:
        return current = studyState({ status: 'paused', session_revision: 2, active_minutes: 1, server_time: time('10:04') });
      case `/sessions/${sessionId}/resume`:
        return current = studyState({ session_revision: 3, active_minutes: 1, server_time: time('10:14') });
      case `/sessions/${sessionId}/finish`:
        current = null;
        return studyState({ status: 'finished', session_revision: 4, active_minutes: 2, server_time: time('10:15'),
          ended_at: time('10:15'), ended_early: true, ended_late: false, completed_task: true, remaining_minutes: 0 });
      default: throw new Error(`Unexpected operation ${operation.path}`);
    }
  };
  const first = await renderExecution(await login(handler));
  await screen.findByRole('button', { name: 'Start study' });
  expect(writes).not.toHaveBeenCalled();
  await press('Start study');
  await screen.findByRole('button', { name: 'Pause session' });
  await press('Pause session');
  await screen.findByText('Paused');
  expect(screen.getByText('1 min measured active study')).toBeTruthy();
  await first.unmount();

  await renderExecution(await login(handler));
  await screen.findByRole('button', { name: 'Resume session' });
  expect(writes).toHaveBeenCalledTimes(2);
  expect(screen.getByText('1 min measured active study')).toBeTruthy();
  await press('Resume session');
  await screen.findByRole('button', { name: 'Pause session' });
  await press('Finish session');
  await fireEvent.press(screen.getByRole('radio', { name: 'Whole task completed' }));
  expect(writes).toHaveBeenCalledTimes(3);
  await press('Save study outcome');
  await screen.findByText('2 min measured active study');
  expect(screen.getByText('Original estimate · 80 min')).toBeTruthy();
  expect(screen.getByText('Planned block · 45 min')).toBeTruthy();
  expect(screen.getByText('Ended before the planned block end.')).toBeTruthy();
  expect(screen.getByText('Task completed.')).toBeTruthy();
  expect(writes.mock.calls).toEqual([
    ['/sessions/start', target, expect.any(String)],
    [`/sessions/${sessionId}/pause`, { session_revision: 1 }, expect.any(String)],
    [`/sessions/${sessionId}/resume`, { session_revision: 2 }, expect.any(String)],
    [`/sessions/${sessionId}/finish`, { session_revision: 3, outcome: 'task_completed' }, expect.any(String)],
  ]);
  expect(new Set(writes.mock.calls.map((call) => call[2])).size).toBe(4);
}, 20_000);

it('retries an uncertain action with the same body and key and refreshes on a stale session', async () => {
  let current = studyState();
  let paused: (() => void) | undefined;
  let pauseAttempts = 0;
  const writes = jest.fn();
  const session = await login((operation) => {
    record(operation, writes);
    switch (operation.path) {
      case '/sessions/current': return { session: current };
      case `/briefing/${date}`: return briefing();
      case `/sessions/${sessionId}/pause`:
        if (++pauseAttempts === 1) return new Promise((_, reject) => {
          current = studyState({ status: 'paused', session_revision: 2 });
          paused = () => reject(new ApiError('network'));
        });
        if (pauseAttempts === 2) throw new ApiError('http', 429);
        return current;
      case `/sessions/${sessionId}/resume`:
        current = studyState({ status: 'paused', session_revision: 4, active_minutes: 3 });
        throw new ApiError('http', 409);
      default: throw new Error(`Unexpected operation ${operation.path}`);
    }
  });
  await renderExecution(session);
  const pause = await screen.findByRole('button', { name: 'Pause session' });
  await act(async () => {
    void fireEvent.press(pause);
    void fireEvent.press(pause);
  });
  expect(writes).toHaveBeenCalledTimes(1);
  await act(async () => paused?.());
  await screen.findByText(/Could not verify this action/);
  expect(screen.queryByRole('button', { name: 'Resume session' })).toBeNull();
  await press('Retry same study action');
  await press('Retry same study action');
  await screen.findByRole('button', { name: 'Resume session' });
  expect(writes.mock.calls).toEqual([writes.mock.calls[0], writes.mock.calls[0], writes.mock.calls[0]]);
  await press('Resume session');
  await screen.findByText('3 min measured active study');
  expect(screen.getByText(/Study state changed/)).toBeTruthy();
  expect(writes).toHaveBeenLastCalledWith(`/sessions/${sessionId}/resume`, { session_revision: 2 }, expect.any(String));
}, 20_000);

it('blocks execution while offline and accepts only explicitly entered self-reported time', async () => {
  let offline = true;
  const writes = jest.fn();
  const session = await login((operation) => {
    record(operation, writes);
    switch (operation.path) {
      case '/sessions/current':
        if (offline) throw new ApiError('network');
        return { session: null };
      case `/briefing/${date}`: return briefing();
      case '/sessions/self-reports':
        return studyState({ id: reportId, source: 'self_reported', status: 'incomplete', active_minutes: 17,
          started_at: null, started_late: null, remaining_minutes: 23 });
      default: throw new Error(`Unexpected operation ${operation.path}`);
    }
  });
  await renderExecution(session);
  await screen.findByText(/Could not check the current session/);
  expect(screen.queryByRole('button', { name: 'Start study' })).toBeNull();
  expect(writes).not.toHaveBeenCalled();
  offline = false;
  await press('Refresh study state');
  await screen.findByRole('button', { name: 'Log study time' });
  await press('Log study time');
  await press('Save study outcome');
  expect(screen.getByText(/Enter the actual whole minutes/)).toBeTruthy();
  expect(writes).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Actual study minutes'), '17');
  await fireEvent.changeText(screen.getByLabelText('Remaining minutes (optional)'), '23');
  await fireEvent.press(screen.getByRole('radio', { name: 'Ended incomplete' }));
  await press('Save study outcome');
  await screen.findByText('17 min self-reported study');
  expect(screen.getByText('Remaining work · 23 min')).toBeTruthy();
  expect(screen.getByText('Session ended incomplete.')).toBeTruthy();
  expect(writes.mock.calls).toEqual([['/sessions/self-reports', {
    ...target, outcome: 'incomplete', active_minutes: 17, remaining_minutes: 23,
  }, expect.any(String)]]);
}, 20_000);

it('discards an unsaved outcome form when the server session changes while the app is backgrounded', async () => {
  let foreground: ((state: AppStateStatus) => void) | undefined;
  const appState = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    foreground = listener;
    return { remove: jest.fn() };
  });
  try {
    let revision = 1;
    const session = await login((operation) => {
      switch (operation.path) {
        case '/sessions/current': return { session: studyState({ session_revision: revision, active_minutes: revision }) };
        case `/briefing/${date}`: return briefing();
        default: throw new Error(`Unexpected operation ${operation.path}`);
      }
    });
    await renderExecution(session);
    await screen.findByRole('button', { name: 'Finish session' });
    await press('Finish session');
    await fireEvent.press(screen.getByRole('radio', { name: 'Whole task completed' }));
    revision = 3;
    await act(async () => foreground?.('active'));
    await screen.findByText('3 min measured active study');
    expect(screen.queryByRole('button', { name: 'Save study outcome' })).toBeNull();
    await press('Finish session');
    expect(screen.getByRole('radio', { name: 'Session finished, task still open' })).toBeChecked();
  } finally {
    appState.mockImplementation(() => ({ remove: jest.fn() }));
  }
}, 20_000);

it('records extra time independently and confirms only an explicit replan preserving fixed blocks', async () => {
  const writes = jest.fn();
  let current = studyState();
  let revision = 4;
  let blocks = [past, block, locked];
  const moved = { ...block, start: time('11:00'), end: time('11:45') };
  const session = await login((operation) => {
    record(operation, writes);
    switch (operation.path) {
      case '/sessions/current': return { session: current };
      case `/briefing/${date}`: return briefing(revision, blocks);
      case '/progress-check-ins':
        current = { ...current, remaining_minutes: 90, session_revision: 2, base_revision: ++revision };
        return { id: reportId, action: 'need_more_time', hints: ['extend', 'replan'], session: current };
      case '/me': return { provider_processing_acknowledged: true };
      case '/plans/replan': return { kind: 'proposal', message: '', proposal: {
        id: proposalId, status: 'pending', date, timezone: 'UTC', base_revision: revision,
        expires_at: new Date(Date.now() + 1_800_000).toISOString(), proposed_changes: [],
        candidates: [{ id: candidateId, blocks: [past, moved, locked], diff: { added: [], moved: [blockId], removed: [] } }],
      } };
      case `/proposals/${proposalId}/confirm`:
        blocks = [past, moved, locked];
        return briefing(++revision, blocks).plan;
      default: throw new Error(`Unexpected operation ${operation.path}`);
    }
  });
  await renderExecution(session);
  await screen.findByRole('button', { name: 'Report progress' });
  await press('Report progress');
  await fireEvent.press(screen.getByRole('radio', { name: 'Need more time' }));
  await fireEvent.changeText(screen.getByLabelText('Remaining minutes (optional)'), '90');
  await press('Save progress');
  await screen.findByText('Progress saved.');
  expect(writes.mock.calls).toEqual([['/progress-check-ins', { session_id: sessionId, session_revision: 1,
    action: 'need_more_time', remaining_minutes: 90 }, expect.any(String)]]);
  await waitFor(() => expect(button('Review replan')).toBeEnabled());
  await press('Review replan');
  await screen.findByRole('button', { name: 'Generate replan draft' });
  expect(button('Create manual draft')).toBeEnabled();
  expect(writes).toHaveBeenCalledTimes(1);
  await press('Generate replan draft');
  await screen.findByText('Blocks added · 0 · moved · 1 · removed · 0');
  expect(screen.getAllByText(/Completed notes.*Preserved/)).toHaveLength(2);
  expect(screen.getAllByText(/Locked reading.*Locked/)).toHaveLength(2);
  expect(blocks).toEqual([past, block, locked]);
  expect(writes).toHaveBeenLastCalledWith('/plans/replan', { date, base_revision: 5 }, undefined);
  await press('Confirm plan');
  await screen.findByText('Plan confirmed.');
  expect(writes).toHaveBeenLastCalledWith(`/proposals/${proposalId}/confirm`,
    { candidate_id: candidateId, late_task_ids: [] }, `confirm-${proposalId}-${candidateId}`);
  expect(blocks).toEqual([past, moved, locked]);
}, 20_000);

it('clears the selected target on whole-task completion and skips foreground refresh while a retry is pending', async () => {
  let foreground: ((state: AppStateStatus) => void) | undefined;
  const appState = jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    foreground = listener;
    return { remove: jest.fn() };
  });
  let currentLoads = 0;
  let completed = false;
  let progressCalls = 0;
  try {
    const session = await login((operation) => {
      switch (operation.path) {
        case '/sessions/current':
          currentLoads += 1;
          return { session: null };
        case `/briefing/${date}`: {
          const base = briefing();
          return completed ? { ...base, tasks: [] } : base;
        }
        case '/progress-check-ins':
          progressCalls += 1;
          if (progressCalls === 1) throw new ApiError('network');
          completed = true;
          return { id: '33333333-3333-4333-8333-333333333333', action: 'completed', hints: [], session: null, task_id: taskId };
        default: throw new Error(`Unexpected operation ${operation.path}`);
      }
    });
    await renderExecution(session, { task_id: taskId });
    await screen.findByRole('button', { name: 'Report progress' });
    await press('Report progress');
    await fireEvent.press(screen.getByRole('radio', { name: 'Whole task completed' }));
    await press('Save progress');
    await screen.findByRole('button', { name: 'Retry same study action' });
    const loadsBeforeForeground = currentLoads;
    await act(async () => foreground?.('active'));
    expect(currentLoads).toBe(loadsBeforeForeground);
    await press('Retry same study action');
    await screen.findByText('Task completed.');
    expect(screen.queryByText('The selected task or block is no longer available. Choose again from the current plan.')).toBeNull();
  } finally {
    appState.mockImplementation(() => ({ remove: jest.fn() }));
  }
}, 20_000);
