import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { createAccountApi, type Credentials } from '../src/api/account';
import { ApiError, type ApiClient, type ApiOperation } from '../src/api/client';
import { createStudyApi, type AvailabilityInput, type DailyCheckIn, type StudyTask, type TaskFields } from '../src/api/study';
import { Session } from '../src/auth/session';
import { todayInTimeZone, toApiInstant } from '../src/lib/datetime';
import { DaySetupScreen } from '../src/study/DaySetupScreen';
import { ProtectedStudyRoute } from '../src/study/ProtectedStudyRoute';
import { TasksScreen } from '../src/study/TasksScreen';

jest.mock('expo-router', () => ({ Redirect: () => null, router: { dismissTo: jest.fn() } }));

const timezone = 'Europe/Berlin';
const alice: Credentials = { email: 'alice@example.test', password: 'fixture' };
const bob: Credentials = { email: 'bob@example.test', password: 'fixture' };

type Handler = (operation: ApiOperation<unknown>, access?: string) => unknown | Promise<unknown>;

function client(handler: Handler): ApiClient {
  return {
    async request({ decode, ...operation }, context) {
      return decode(await handler({ ...operation, decode: (body) => body }, context?.access));
    },
  };
}

async function signedIn(handler: Handler) {
  const api = client((operation, access) => {
    if (operation.path === '/auth/login') {
      const owner = (operation.body as Credentials).email.split('@')[0];
      return { access: owner, refresh: `${owner}-refresh` };
    }
    if (operation.path === '/auth/logout') return undefined;
    if (operation.path === '/me') {
      return { id: access, email: `${access}@example.test`, timezone, planning_revision: 0 };
    }
    return handler(operation, access);
  });
  const session = new Session(api, createAccountApi(api), {
    hasPendingLogout: () => false,
    markLogoutPending: () => undefined,
    read: async () => null,
    write: async () => undefined,
    clear: async () => undefined,
  });
  await session.restore();
  await session.signIn(alice);
  const state = session.getSnapshot();
  if (state.status !== 'signedIn') throw new Error('Expected the signed-in fixture.');
  return { session, account: state.account };
}

async function pressButton(name: string) {
  await fireEvent.press(screen.getByRole('button', { name }));
}

async function enter(label: string, value: string) {
  await fireEvent.changeText(screen.getByLabelText(label), value);
}

it('validates task estimates and deadline times, retains input on API failure, and reopens or archives saved tasks', async () => {
  const changes = jest.fn();
  let task: StudyTask | undefined;
  let rejectCreate = true;
  const { session, account } = await signedIn(({ path, method, body }) => {
    if (path.startsWith('/tasks?')) return { count: task ? 1 : 0, next: null, previous: null, results: task ? [task] : [] };
    if (path === '/tasks') {
      changes(method, body);
      if (rejectCreate) {
        rejectCreate = false;
        throw new ApiError('http', 400, ['title']);
      }
      const fields = body as TaskFields;
      // The server may format a UTC timestamp differently from the one sent.
      task = { ...fields, id: 'a', status: 'pending', original_estimate_minutes: fields.estimate_minutes,
        deadline: fields.deadline?.replace('.000Z', '+00:00'), remaining_minutes: fields.estimate_minutes };
    } else if (path === '/tasks/a' && task) {
      changes(method, body);
      task = { ...task, ...body as TaskFields };
    } else if (path === '/tasks/a/complete' && task) {
      task = { ...task, status: 'completed', remaining_minutes: 0 };
    } else if (path === '/tasks/a/reopen' && task) {
      task = { ...task, status: 'pending', remaining_minutes: task.estimate_minutes };
    } else if (path === '/tasks/a/archive' && task) {
      task = { ...task, status: 'archived' };
    } else {
      throw new Error(`Unexpected operation ${method} ${path}`);
    }
    return task;
  });
  await render(<TasksScreen account={account} session={session} />);
  await screen.findByText(/No tasks in this list/);
  await pressButton('Add task');
  await enter('Title', 'Read chapter');
  await enter('Description', 'Take notes');
  await enter('Estimated minutes', '0');
  await pressButton('Create task');
  expect(screen.getByRole('alert')).toHaveTextContent(/Estimated minutes/);
  await enter('Estimated minutes', '45');
  await enter('Deadline date (YYYY-MM-DD, optional)', '2026-10-25');
  await enter('Deadline time (HH:mm, optional)', '24:00');
  await pressButton('Create task');
  expect(screen.getByRole('alert')).toHaveTextContent(/valid local time/);
  expect(changes).not.toHaveBeenCalled();

  await enter('Deadline time (HH:mm, optional)', '02:30');
  await pressButton('Create task');
  await screen.findByText(/DayFlow could not save/);
  expect(screen.getByLabelText('Title').props.value).toBe('Read chapter');
  await pressButton('Create task');
  await screen.findByRole('header', { name: 'Read chapter' });
  expect(changes.mock.calls[0][1]).toMatchObject({ estimate_minutes: 45, deadline: '2026-10-25T00:30:00.000Z' });
  expect(changes.mock.calls[0][1]).not.toHaveProperty('remaining_minutes');

  await pressButton('Edit');
  expect(screen.getByLabelText('Deadline time (HH:mm, optional)').props.value).toBe('02:30');
  await enter('Description', '');
  await enter('Activity type', '');
  await pressButton('Save changes');
  await screen.findByRole('header', { name: 'Read chapter' });
  expect(changes).toHaveBeenLastCalledWith('PATCH', expect.objectContaining({
    description: '', activity_type: '', deadline: '2026-10-25T00:30:00+00:00',
  }));

  await pressButton('Mark complete');
  await screen.findByText('Status: completed');
  await pressButton('Reopen task');
  await screen.findByText('Status: pending');
  await pressButton('Archive task');
  await screen.findByText('Status: archived');
  await pressButton('Restore task');
  await screen.findByText('Status: pending');
}, 20000);

it('does not append a delayed pagination reply after the task filter changes', async () => {
  const first: StudyTask = { id: 'a', title: 'First task', status: 'pending', estimate_minutes: 30, original_estimate_minutes: 30 };
  let deliverLaterPage!: (value: unknown) => void;
  const laterPage = new Promise((resolve) => { deliverLaterPage = resolve; });
  const { session, account } = await signedIn(({ path }) => {
    if (path === '/tasks?page=2') return laterPage;
    if (path === '/tasks?page=1&status=completed') return { count: 0, next: null, previous: null, results: [] };
    return { count: 31, next: 'https://unused.example.test/api/v1/tasks?page=2', previous: null, results: [first] };
  });
  await render(<TasksScreen account={account} session={session} />);
  await screen.findByRole('header', { name: 'First task' });
  await pressButton('Load more');
  await fireEvent.press(screen.getByRole('radio', { name: 'Completed' }));
  await screen.findByText(/No tasks in this list/);

  await act(async () => {
    deliverLaterPage({ count: 31, next: null, previous: null, results: [{ ...first, title: 'Stale second page' }] });
  });
  expect(screen.queryByText('Stale second page')).toBeNull();
});

it('isolates protected task screens when another account signs in', async () => {
  const loaded = jest.fn((access?: string) => ({
    count: 1, next: null, previous: null, results: [{
      id: `${access}-task`, title: `${access} task`, status: 'pending', estimate_minutes: 30, original_estimate_minutes: 30,
    }],
  }));
  const { session } = await signedIn((_operation, access) => loaded(access));
  await render(
    <ProtectedStudyRoute session={session}>
      {(account, activeSession) => <TasksScreen account={account} session={activeSession} />}
    </ProtectedStudyRoute>,
  );
  await screen.findByRole('header', { name: 'alice task' });
  await pressButton('Edit');
  await enter('Title', 'unsaved first account edit');

  await act(async () => {
    await session.signOut();
    await session.signIn(bob);
  });
  await screen.findByRole('header', { name: 'bob task' });
  expect(screen.queryByDisplayValue('unsaved first account edit')).toBeNull();
  expect(screen.queryByText('alice task')).toBeNull();
  expect(loaded.mock.calls).toEqual([['alice'], ['bob']]);
});

it('saves and reopens distinct availability and editable check-ins for two local dates', async () => {
  const availability = new Map<string, Required<AvailabilityInput>>();
  const checkIns = new Map<string, DailyCheckIn>();
  let rejectCheckIn = true;
  const { session, account } = await signedIn(({ path, method, body }) => {
    const [, resource, date] = path.split('/');
    if (resource === 'availability') {
      if (method === 'PUT') availability.set(date, body as Required<AvailabilityInput>);
      const saved = availability.get(date);
      return { date, timezone, confirmed: Boolean(saved), free: saved?.free ?? [], busy: saved?.busy ?? [], effective: saved?.free ?? [] };
    }
    if (resource === 'check-ins') {
      if (method === 'PUT') {
        if (rejectCheckIn) {
          rejectCheckIn = false;
          throw new ApiError('network');
        }
        checkIns.set(date, { ...body as Omit<DailyCheckIn, 'day'>, day: date });
      }
      const saved = checkIns.get(date);
      if (saved) return saved;
      throw new ApiError('http', 404);
    }
    throw new Error(`Unexpected date resource ${path}`);
  });
  const today = todayInTimeZone(timezone);
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  await render(<DaySetupScreen account={account} session={session} />);
  await screen.findByText('Availability is unknown for this date.');

  await pressButton('Add available window');
  await enter('Available window 1 start (HH:mm)', '09:00');
  await enter('Available window 1 end (HH:mm or 24:00)', '08:00');
  await pressButton('Save availability');
  expect(screen.getByRole('alert')).toHaveTextContent(/must end after it starts/);
  expect(availability.has(today)).toBe(false);
  await enter('Available window 1 end (HH:mm or 24:00)', '12:00');
  await pressButton('Add busy window');
  await enter('Busy window 1 start (HH:mm)', '10:00');
  await enter('Busy window 1 end (HH:mm or 24:00)', '10:30');
  await pressButton('Save availability');
  await screen.findByText('Availability saved.');
  expect(availability.get(today)).toEqual({ free: [{ start: toApiInstant(today, '09:00', timezone), end: toApiInstant(today, '12:00', timezone) }],
    busy: [{ start: toApiInstant(today, '10:00', timezone), end: toApiInstant(today, '10:30', timezone) }] });

  await fireEvent.press(screen.getByRole('radio', { name: 'Low' }));
  expect(screen.getByLabelText('High-focus minutes').props.value).toBe('60');
  await enter('High-focus minutes', '1441');
  await pressButton('Save check-in');
  expect(screen.getByRole('alert')).toHaveTextContent(/whole number from 0 to 1,440/);
  await enter('High-focus minutes', '45');
  await enter('Check-in note (optional)', 'Morning seminar');
  await pressButton('Save check-in');
  await screen.findByText(/Could not reach DayFlow/);
  expect(screen.getByLabelText('High-focus minutes').props.value).toBe('45');
  await pressButton('Save check-in');
  await screen.findByText('Check-in saved.');
  expect(checkIns.get(today)).toMatchObject({ energy: 'low', high_focus_minutes: 45, note: 'Morning seminar' });

  await fireEvent.press(screen.getByRole('radio', { name: 'Tomorrow' }));
  await screen.findByText('Availability is unknown for this date.');
  expect(screen.queryByLabelText('Available window 1 start (HH:mm)')).toBeNull();
  await pressButton('Save availability');
  await screen.findByText('Confirmed: no study time.');
  await fireEvent.press(screen.getByRole('radio', { name: 'High' }));
  await enter('High-focus minutes', '150');
  await pressButton('Save check-in');
  await screen.findByText('Check-in saved.');
  expect(checkIns.get(tomorrow)).toMatchObject({ energy: 'high', high_focus_minutes: 150 });

  await fireEvent.press(screen.getByRole('radio', { name: 'Today' }));
  await waitFor(() => expect(screen.getByLabelText('High-focus minutes').props.value).toBe('45'));
  expect(screen.getByLabelText('Available window 1 start (HH:mm)').props.value).toBe('09:00');
  expect(screen.getByLabelText('Busy window 1 end (HH:mm or 24:00)').props.value).toBe('10:30');
  await fireEvent.press(screen.getByRole('radio', { name: 'Tomorrow' }));
  await screen.findByText('Confirmed: no study time.');
  expect(screen.getByLabelText('High-focus minutes').props.value).toBe('150');
}, 20000);

it('rejects malformed deadlines or a date response that does not match the request', async () => {
  const api = createStudyApi(client(({ path }) => path.startsWith('/tasks') ? {
    count: 1, next: null, previous: null, results: [{
      id: 'a', title: 'Task', status: 'pending', estimate_minutes: 30, original_estimate_minutes: 30, deadline: 'invalid',
    }],
  } : { date: '2026-12-03', timezone, confirmed: false, free: [], busy: [], effective: [] }));
  await expect(api.listTasks()).rejects.toMatchObject({ kind: 'protocol' });
  await expect(api.getAvailability('2026-12-04')).rejects.toMatchObject({ kind: 'protocol' });
});
