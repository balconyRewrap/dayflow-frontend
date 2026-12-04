import { act, fireEvent, screen } from '@testing-library/react-native';
import { router, Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';

import type { Account, AccountApi } from '../src/api/account';
import type { ActivePlan, PlanBlock } from '../src/api/briefing';
import { ApiError, createApiClient, type ApiClient, type ApiOperation } from '../src/api/client';
import type { PlanCandidate, PlanProposal } from '../src/api/plans';
import type { StudyTask } from '../src/api/study';
import { Session } from '../src/auth/session';
import { todayInTimeZone } from '../src/lib/datetime';
import { PlanScreen } from '../src/study/PlanScreen';
import { TodayScreen } from '../src/study/TodayScreen';

const account: Account = {
  id: '36a02e24-985f-4dcf-95bd-99b90774d58c', email: 'person@example.test', timezone: 'UTC', planning_revision: 0,
};
const taskId = '406db858-a6fb-40ea-a5a3-4f61f8e0456a';
const planId = '360e8c89-c206-4cee-b806-3b52015c23da';
const proposalId = '7f0ab3e3-e6dd-4004-8eb6-051593ebde0e';
const firstId = '3ec6b756-6b69-4165-9ee7-5e97b9711570';
const secondId = 'a56a9dce-132d-49e1-9cab-a658200c387b';
const fixedId = '221614a4-4d15-4759-a692-ad11b79a552b';
const date = todayInTimeZone('UTC');
const task: StudyTask = {
  id: taskId, title: 'Review economics', status: 'pending', deadline: `${date}T16:45:00Z`,
  original_estimate_minutes: 120, estimate_minutes: 120, remaining_minutes: 120, load: 'high',
};
const fixed: PlanBlock = {
  id: fixedId, title: 'Read earlier notes', task_id: taskId, kind: 'study', load: 'high',
  start: `${date}T09:00:00Z`, end: `${date}T09:20:00Z`, planned_minutes: 20, locked: false, fixed: true,
};
const flexible: PlanBlock = {
  ...fixed, id: secondId, title: task.title, start: `${date}T16:00:00Z`, end: `${date}T16:30:00Z`,
  planned_minutes: 30, fixed: false,
};

function activePlan(blocks = [fixed], revision = 2): ActivePlan {
  return { id: planId, date, timezone: 'UTC', revision, base_revision: revision, blocks };
}

function briefing(plan: ActivePlan) {
  return {
    date, timezone: 'UTC', plan, tasks: [task], risks: [], history_hints: [],
    availability_confirmed: true, available_minutes: 60, check_in: null,
  };
}

function options(): PlanCandidate[] {
  return [{
    id: firstId, blocks: [fixed, flexible], strategy: 'deadline_first', study_minutes: 50, high_focus_minutes: 50,
    unallocated: [{ task_id: task.id, remaining_minutes: 90, reason: 'Confirmed time is limited.' }],
    risks: [{ task_id: task.id, status: 'at_risk', deadline: task.deadline!,
      reported_missed: false, shortfall_minutes: 60, affected_task_ids: [task.id] }],
    explanation: 'Checked against the high-focus budget.',
  }, {
    id: secondId, blocks: [fixed], strategy: 'balanced', study_minutes: 20, high_focus_minutes: 20,
    unallocated: [], risks: [],
    estimate_suggestion: { task_id: task.id, minutes: 150, sample_count: 3 },
  }];
}

function proposal(revision: number, candidates = options()): PlanProposal {
  return {
    id: proposalId, status: 'pending', date, timezone: 'UTC', base_revision: revision,
    expires_at: new Date(Date.now() + 1_800_000).toISOString(), candidates, proposed_changes: [],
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

function layout() {
  return <Stack screenOptions={{ headerShown: false, animation: 'none' }} />;
}

async function pressButton(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

it('opens planning from Today and requests AI only after a separate permission and generation choice', async () => {
  let consent = false;
  let revision = 2;
  const write = jest.fn();
  const session = await login((operation) => {
    const { path, method, body } = operation;
    if (method) write(path, method, body);
    if (path === '/me') {
      if (method === 'PATCH') { consent = true; revision++; }
      return { provider_processing_acknowledged: consent };
    }
    if (path === `/briefing/${date}`) return briefing(activePlan([], revision));
    if (path === '/plans/generate') return { kind: 'proposal', message: '', proposal: proposal(revision) };
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({
    _layout: layout,
    index: () => <TodayScreen account={account} session={session} />,
    plan: () => <PlanScreen account={account} session={session} />,
  });
  await pressButton('Plan a day');
  await screen.findByText(/AI planning sends relevant tasks/);
  expect(write).not.toHaveBeenCalled();
  await pressButton('Allow external AI processing');
  await screen.findByRole('button', { name: 'Generate AI draft' });
  expect(write.mock.calls).toEqual([['/me', 'PATCH', { provider_processing_acknowledged: true }]]);
  await pressButton('Generate AI draft');
  await screen.findByRole('header', { name: 'Draft · review before confirming' });
  expect(screen.getByText(/90 min remaining · Confirmed time is limited/)).toBeTruthy();
  expect(screen.getByText(/Deadline at risk.*60 min short/)).toBeTruthy();
  expect(screen.getByText(/50 min study · 50 min high-focus/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('radio', { name: '2. Balanced day' }));
  expect(screen.getByText(/Suggested estimate 150 min from 3 comparable tasks/)).toBeTruthy();
  expect(screen.queryByText(/16:00–16:30/)).toBeNull();
  expect(write.mock.calls).toEqual([
    ['/me', 'PATCH', { provider_processing_acknowledged: true }],
    ['/plans/generate', 'POST', { date, base_revision: 3 }],
  ]);
}, 20000);

it('previews manual edits and locking with explicit late work, leaving fixed blocks to the server', async () => {
  let plan = activePlan([fixed, flexible]);
  const writes = jest.fn();
  const changed: PlanBlock = { ...flexible, end: `${date}T17:00:00.000Z`, locked: true };
  const session = await login(({ path, method, body, idempotencyKey }) => {
    if (method) writes(path, method, body, idempotencyKey);
    if (path === '/me') return { provider_processing_acknowledged: false };
    if (path === `/briefing/${date}`) return briefing(plan);
    if (path === `/plans/${date}/drafts`) return proposal(2, [{
      ...options()[0], blocks: [fixed, changed], strategy: 'manual',
    }]);
    if (path === `/proposals/${proposalId}/confirm`) {
      plan = activePlan([fixed, changed], 3);
      return plan;
    }
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await screen.findByRole('button', { name: 'Create manual draft' });
  await pressButton('Create manual draft');
  expect(screen.queryByLabelText('Block 1 start (HH:mm)')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Block 2 end (HH:mm or 24:00)'), '17:00');
  await fireEvent.press(screen.getByRole('radio', { name: 'Lock in confirmed plan' }));
  await pressButton('Preview draft');
  expect(screen.getByText(/blocks end after their task deadlines/)).toBeTruthy();
  expect(writes).not.toHaveBeenCalled();
  await pressButton('Allow late blocks and preview');
  await screen.findByRole('button', { name: 'Confirm plan including late work' });
  expect(screen.getByText(/16:00–16:30/)).toBeTruthy();
  expect(writes).toHaveBeenLastCalledWith(`/plans/${date}/drafts`, 'POST', {
    base_revision: 2, unlock_ids: [], late_task_ids: [taskId], blocks: [{
      id: secondId, task_id: taskId, start: flexible.start, end: changed.end, locked: true,
    }],
  }, expect.stringMatching(/^draft-/));
  await pressButton('Confirm plan including late work');
  await screen.findByText('Plan confirmed.');
  expect(await screen.findByText(/16:00–17:00.*Locked/)).toBeTruthy();
  expect(writes).toHaveBeenLastCalledWith(`/proposals/${proposalId}/confirm`, 'POST',
    { candidate_id: firstId, late_task_ids: [taskId] }, `confirm-${proposalId}-${firstId}`);
}, 20000);

it('preserves the same confirmation through a lost receipt and rate limit, and reloads server truth after restart', async () => {
  let plan = activePlan();
  const confirmed = jest.fn();
  let failReceipt!: () => void;
  const missingReceipt = new Promise<never>((_, reject) => {
    failReceipt = () => reject(new ApiError('network'));
  });
  const session = await login(({ path, method, body, idempotencyKey }) => {
    if (path === '/me') return { provider_processing_acknowledged: true };
    if (path === `/briefing/${date}`) return briefing(plan);
    if (path === '/plans/generate') return { kind: 'proposal', message: 'Draft ready', proposal: proposal(2) };
    if (path === `/proposals/${proposalId}/confirm`) {
      confirmed(method, body, idempotencyKey);
      if (confirmed.mock.calls.length === 1) {
        plan = activePlan([{ ...flexible, title: 'Persisted schedule' }], 3);
        return missingReceipt;
      }
      if (confirmed.mock.calls.length === 2) throw new ApiError('http', 429);
      return plan;
    }
    throw new Error(`Unexpected ${path}`);
  });
  const routes = {
    _layout: layout,
    index: () => <TodayScreen account={account} session={session} />,
    plan: () => <PlanScreen account={account} session={session} />,
  };
  const mounted = await renderRouter(routes);
  await pressButton('Plan a day');
  await screen.findByRole('button', { name: 'Generate AI draft' });
  await pressButton('Generate AI draft');
  await fireEvent.press(await screen.findByRole('radio', { name: '2. Balanced day' }));
  await pressButton('Confirm plan');
  expect(screen.getByRole('button', { name: 'Confirm plan' })).toBeDisabled();
  await act(async () => router.back());
  expect(screen.getByRole('header', { name: 'Plan' })).toBeTruthy();
  expect(confirmed).toHaveBeenCalledTimes(1);
  await act(async () => failReceipt());
  await screen.findByRole('button', { name: 'Retry confirmation' });
  expect(screen.getByRole('button', { name: 'Reject draft' })).toBeDisabled();
  await pressButton('Retry confirmation');
  await screen.findByText(/Too many requests/);
  expect(screen.getByRole('radio', { name: '1. Deadline first' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Reject draft' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Edit draft blocks' })).toBeNull();
  await pressButton('Retry confirmation');
  expect(await screen.findByText(/Persisted schedule/)).toBeTruthy();
  expect(confirmed.mock.calls).toEqual([
    ['POST', { candidate_id: secondId, late_task_ids: [] }, `confirm-${proposalId}-${secondId}`],
    ['POST', { candidate_id: secondId, late_task_ids: [] }, `confirm-${proposalId}-${secondId}`],
    ['POST', { candidate_id: secondId, late_task_ids: [] }, `confirm-${proposalId}-${secondId}`],
  ]);
  await mounted.unmount();
  await renderRouter(routes, { initialUrl: '/plan' });
  expect(await screen.findByText(/Persisted schedule/)).toBeTruthy();
  expect(confirmed).toHaveBeenCalledTimes(3);
}, 20000);

it('retries the same manual draft and validates changes to the server preview before confirming', async () => {
  const writes = jest.fn();
  const breakBlock: PlanBlock = {
    ...flexible, title: '', task_id: null, kind: 'rest', load: null,
    start: `${date}T19:00:00Z`, end: `${date}T19:15:00Z`,
  };
  const session = await login(({ path, method, body, idempotencyKey }) => {
    if (path === '/me') return { provider_processing_acknowledged: false };
    if (path === `/briefing/${date}`) return briefing(activePlan());
    if (path === `/plans/${date}/drafts`) {
      writes(method, body, idempotencyKey);
      if (writes.mock.calls.length === 1) throw new ApiError('network');
      return proposal(2, [{ ...options()[0], blocks: [fixed, breakBlock] }]);
    }
    if (path === `/proposals/${proposalId}` && method === 'PATCH') {
      writes(method, body, idempotencyKey);
      return proposal(2, [{ ...options()[0], id: secondId,
        blocks: [fixed, { ...breakBlock, end: `${date}T19:20:00Z` }] }]);
    }
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await screen.findByRole('button', { name: 'Create manual draft' });
  await pressButton('Create manual draft');
  await pressButton('Add break');
  await fireEvent.changeText(screen.getByLabelText('Block 2 start (HH:mm)'), '19:00');
  await fireEvent.changeText(screen.getByLabelText('Block 2 end (HH:mm or 24:00)'), '19:15');
  await pressButton('Preview draft');
  await screen.findByText(/Could not reach DayFlow/);
  expect(screen.getByLabelText('Block 2 end (HH:mm or 24:00)').props.value).toBe('19:15');
  await pressButton('Preview draft');
  await screen.findByRole('button', { name: 'Edit draft blocks' });
  expect(writes.mock.calls[0]).toEqual(writes.mock.calls[1]);
  await pressButton('Edit draft blocks');
  await fireEvent.changeText(screen.getByLabelText('Block 2 end (HH:mm or 24:00)'), '19:20');
  await pressButton('Preview draft');
  expect(await screen.findByText(/19:00–19:20 · Break/)).toBeTruthy();
  expect(writes).toHaveBeenLastCalledWith('PATCH', {
    base_revision: 2, unlock_ids: [], late_task_ids: [], blocks: [{
      id: breakBlock.id, task_id: null, locked: false, start: breakBlock.start, end: `${date}T19:20:00.000Z`,
    }],
  }, undefined);
  expect(writes).toHaveBeenCalledTimes(3);
}, 20000);

it('keeps the confirmed plan after unavailable AI, a stale draft and a rejected draft', async () => {
  const previous = activePlan([{ ...fixed, title: 'Original confirmed schedule' }]);
  let generations = 0;
  const session = await login(({ path }) => {
    if (path === '/me') return { provider_processing_acknowledged: true };
    if (path === `/briefing/${date}`) return briefing(previous);
    if (path === '/plans/generate') {
      if (generations++ === 0) throw new ApiError('http', 503);
      return { kind: 'proposal', message: '', proposal: proposal(2) };
    }
    if (path === `/proposals/${proposalId}/confirm`) throw new ApiError('http', 409);
    if (path === `/proposals/${proposalId}/reject`) return { ...proposal(2), status: 'rejected' };
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await screen.findByRole('button', { name: 'Generate AI draft' });
  await pressButton('Generate AI draft');
  await screen.findByText(/AI planning is unavailable/);
  expect(screen.getByRole('button', { name: 'Create manual draft' })).toBeEnabled();
  expect(screen.getByText(/Original confirmed schedule/)).toBeTruthy();
  await pressButton('Generate AI draft');
  await screen.findByRole('button', { name: 'Confirm plan' });
  await pressButton('Confirm plan');
  await screen.findByText(/draft no longer matches/);
  expect(screen.queryByRole('button', { name: 'Confirm plan' })).toBeNull();
  expect(screen.getByText(/Original confirmed schedule/)).toBeTruthy();
  await pressButton('Reload plan');
  await screen.findByRole('button', { name: 'Generate AI draft' });
  await pressButton('Generate AI draft');
  await screen.findByRole('button', { name: 'Reject draft' });
  await pressButton('Reject draft');
  expect(await screen.findByText('Draft rejected.')).toBeTruthy();
  expect(screen.getByText(/Original confirmed schedule/)).toBeTruthy();
}, 20000);

it.each(['remove', 'edit'] as const)('keeps the approved unlock when a future block is changed by %s and reopened', async (action) => {
  const tomorrow = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  const locked: PlanBlock = {
    ...fixed, title: task.title, start: `${tomorrow}T09:00:00Z`, end: `${tomorrow}T09:20:00Z`, locked: true,
  };
  const changed: PlanBlock = { ...locked, end: `${tomorrow}T09:30:00.000Z`, locked: false, fixed: false };
  const blocks = action === 'remove' ? [] : [changed];
  const payloads = jest.fn();
  const session = await login(({ path, method, body }) => {
    if (path === '/me') return { provider_processing_acknowledged: false };
    if (path === `/briefing/${date}`) return briefing(activePlan([]));
    if (path === `/briefing/${tomorrow}`) {
      return {
        ...briefing({ ...activePlan([locked]), date: tomorrow }), date: tomorrow,
        tasks: [{ ...task, deadline: null }],
      };
    }
    if (path === `/plans/${tomorrow}/drafts` || (path === `/proposals/${proposalId}` && method === 'PATCH')) {
      payloads(method, body);
      return { ...proposal(2, [{ ...options()[0], blocks }]), date: tomorrow };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await fireEvent.press(screen.getByRole('radio', { name: tomorrow }));
  await pressButton('Create manual draft');
  await pressButton('Unlock block 1 in draft');
  if (action === 'remove') await pressButton('Remove block 1');
  else await fireEvent.changeText(screen.getByLabelText('Block 1 end (HH:mm or 24:00)'), '09:30');
  await pressButton('Preview draft');
  await screen.findByRole('button', { name: 'Edit draft blocks' });
  await pressButton('Edit draft blocks');
  await pressButton('Preview draft');
  await screen.findByRole('button', { name: 'Confirm plan' });

  const expected = {
    base_revision: 2, unlock_ids: [fixedId], late_task_ids: [],
    blocks: action === 'remove' ? [] : [{
      id: fixedId, task_id: taskId, start: changed.start, end: changed.end, locked: false,
    }],
  };
  expect(payloads.mock.calls).toEqual([['POST', expected], ['PATCH', expected]]);
}, 20000);

it('resolves unallocated work, affected deadline tasks and history suggestions beyond the briefing page', async () => {
  const hidden = { ...task, id: '39a34804-c940-4671-a3e0-7297cc98a823', title: 'Read beyond the briefing' };
  const unavailable = 'a53cbfda-0a61-4281-af3c-7c7f5e4054ce';
  const queries = jest.fn();
  const session = await login(({ path }) => {
    if (path === '/me') return { provider_processing_acknowledged: true };
    if (path === `/briefing/${date}`) return briefing(activePlan([]));
    if (path === '/plans/generate') {
      const option = options()[0];
      return { kind: 'proposal', message: '', proposal: proposal(2, [{
        ...option,
        unallocated: [{ task_id: hidden.id, remaining_minutes: 20, reason: 'Too little free time.' }],
        risks: [{ ...option.risks[0], affected_task_ids: [hidden.id, unavailable] }],
        estimate_suggestion: { task_id: hidden.id, minutes: 50, sample_count: 3 },
      }]) };
    }
    if (path === '/tasks?page=1') {
      queries(path);
      return { results: [task], count: 2, next: 'https://dayflow.example.test/api/v1/tasks?page=2', previous: null };
    }
    if (path === '/tasks?page=2') {
      queries(path);
      return { results: [hidden], count: 2, next: null, previous: 'https://dayflow.example.test/api/v1/tasks?page=1' };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await screen.findByRole('button', { name: 'Generate AI draft' });
  await pressButton('Generate AI draft');
  expect(await screen.findByText(/Read beyond the briefing · 20 min remaining/)).toBeTruthy();
  expect(screen.getByText(/Read beyond the briefing · Suggested estimate 50 min/)).toBeTruthy();
  expect(screen.getByText(/Also affects Read beyond the briefing, Task details unavailable \(5e4054ce\)/)).toBeTruthy();
  expect(queries.mock.calls).toEqual([['/tasks?page=1'], ['/tasks?page=2']]);
}, 20000);

it('reloads and discards an obsolete preview when leaving an edit with a lost receipt', async () => {
  const previous = activePlan([{ ...fixed, title: 'Original confirmed schedule' }]);
  const edits = jest.fn();
  const loads = jest.fn();
  const session = await login(({ path, method, body }) => {
    if (path === '/me') return { provider_processing_acknowledged: true };
    if (path === `/briefing/${date}`) { loads(); return briefing(previous); }
    if (path === '/plans/generate') return { kind: 'proposal', message: '', proposal: proposal(2) };
    if (path === `/proposals/${proposalId}` && method === 'PATCH') {
      edits(body);
      // The server can have replaced the old candidate before the reply was lost.
      throw new ApiError('network');
    }
    throw new Error(`Unexpected ${path}`);
  });
  await renderRouter({ _layout: layout, index: () => <PlanScreen account={account} session={session} /> });
  await screen.findByRole('button', { name: 'Generate AI draft' });
  await pressButton('Generate AI draft');
  await screen.findByRole('button', { name: 'Edit draft blocks' });
  await pressButton('Edit draft blocks');
  await fireEvent.changeText(screen.getByLabelText('Block 2 end (HH:mm or 24:00)'), '16:40');
  await pressButton('Preview draft');
  await screen.findByText(/Could not verify the draft update/);
  expect(screen.queryByRole('button', { name: 'Confirm plan' })).toBeNull();
  expect(edits).toHaveBeenCalledTimes(1);
  await pressButton('Cancel block edits');
  await screen.findByRole('button', { name: 'Create manual draft' });
  expect(screen.queryByRole('button', { name: 'Confirm plan' })).toBeNull();
  expect(screen.getByText(/Original confirmed schedule/)).toBeTruthy();
  expect(loads).toHaveBeenCalledTimes(2);
  expect(edits).toHaveBeenCalledTimes(1);
}, 20000);

it('puts a validated idempotency key in the planning transport headers', async () => {
  const request = jest.fn(async () => ({ status: 201, ok: true, json: async () => ({}) }));
  const api = createApiClient('https://dayflow.example.test', request);
  await api.request({ path: '/drafts', method: 'POST', idempotencyKey: 'draft-transaction-1', decode: (body) => body });
  expect(request).toHaveBeenCalledWith(
    'https://dayflow.example.test/api/v1/drafts',
    expect.objectContaining({ headers: expect.objectContaining({ 'Idempotency-Key': 'draft-transaction-1' }) }),
  );
  await expect(api.request({ path: '/drafts', idempotencyKey: 'invalid\nkey', decode: (body) => body }))
    .rejects.toMatchObject({ kind: 'protocol' });
  expect(request).toHaveBeenCalledTimes(1);
});
