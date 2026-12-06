import { act, fireEvent, screen } from '@testing-library/react-native';
import { PermissionStatus } from 'expo';
import { AudioModule, requestRecordingPermissionsAsync, type AudioRecorder, type RecordingStatus } from 'expo-audio';
import type { File } from 'expo-file-system';
import { Stack } from 'expo-router';
import { renderRouter } from 'expo-router/testing-library';
import { AppState, type AppStateStatus } from 'react-native';

import type { Account, AccountApi } from '../src/api/account';
import { createAssistantApi } from '../src/api/assistant';
import { ApiError, type ApiClient, type ApiOperation } from '../src/api/client';
import { Session } from '../src/auth/session';
import { AssistantScreen } from '../src/study/AssistantScreen';
import { discardVoiceFile, newVoiceFile } from '../src/study/voiceFiles';

jest.mock('expo-audio', () => ({
  AudioModule: { AudioRecorder: jest.fn() },
  RecordingPresets: { HIGH_QUALITY: { extension: '.m4a' } },
  requestRecordingPermissionsAsync: jest.fn(),
}));
jest.mock('../src/study/voiceFiles', () => ({ discardVoiceFile: jest.fn(), newVoiceFile: jest.fn() }));

const account: Account = {
  id: '36a02e24-985f-4dcf-95bd-99b90774d58c', email: 'person@example.test', timezone: 'UTC', planning_revision: 0,
};
const conversationId = '406db858-a6fb-40ea-a5a3-4f61f8e0456a';
const proposalId = '7f0ab3e3-e6dd-4004-8eb6-051593ebde0e';
const candidateId = '3ec6b756-6b69-4165-9ee7-5e97b9711570';
const taskId = 'a56a9dce-132d-49e1-9cab-a658200c387b';
const nativeAudio: { AudioRecorder: typeof AudioRecorder } = AudioModule;
const recording = Object.assign(new Blob(['synthetic fixture'], { type: 'application/octet-stream' }), {
  uri: 'file:///cache/Audio/fixture.m4a', name: 'fixture.m4a', exists: true,
}) as unknown as File;
const allowed = { granted: true, canAskAgain: true, status: PermissionStatus.GRANTED, expires: 'never' } as const;
let nativeStatus: ((status: RecordingStatus) => void) | undefined;
const recorder = {
  currentTime: 0,
  addListener: jest.fn((_: string, listener: (status: RecordingStatus) => void) => {
    nativeStatus = listener;
    return { remove: jest.fn(() => { nativeStatus = undefined; }) };
  }),
  prepareToRecordAsync: jest.fn(async () => undefined),
  record: jest.fn(),
  release: jest.fn(),
  stop: jest.fn(async () => {
    nativeStatus?.({ id: 'fixture', hasError: false, isFinished: true, error: null, url: recording.uri });
  }),
};

beforeEach(() => {
  jest.clearAllMocks();
  nativeStatus = undefined;
  jest.mocked(nativeAudio.AudioRecorder).mockImplementation(() => recorder as unknown as AudioRecorder);
  jest.mocked(newVoiceFile).mockReturnValue({ name: 'fixture', file: recording });
  jest.mocked(requestRecordingPermissionsAsync).mockResolvedValue(allowed);
});

afterEach(() => jest.restoreAllMocks());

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

function draft(date: string, revision: number) {
  return {
    id: proposalId, status: 'pending', date, timezone: 'UTC', base_revision: revision,
    expires_at: new Date(Date.now() + 1_800_000).toISOString(),
    candidates: [{ id: candidateId, strategy: 'assistant', blocks: [] }],
    proposed_changes: [{ kind: 'create_task', id: taskId, payload: { title: 'Review calculus', estimate_minutes: 25 } }],
  };
}

function layout() {
  return <Stack screenOptions={{ headerShown: false, animation: 'none' }} />;
}

async function open(session: Session) {
  return renderRouter({ _layout: layout, index: () => <AssistantScreen account={account} session={session} /> });
}

async function press(name: string) {
  await fireEvent.press(await screen.findByRole('button', { name }));
}

it('consents, retries failed transcription, and sends only the edited transcript before explicit confirmation', async () => {
  const sent = jest.fn();
  const confirmed = jest.fn();
  const uploads = jest.fn();
  let date = '';
  let consent = false;
  const session = await login(({ path, method, body, multipart, signal, idempotencyKey }) => {
    if (path === '/me') {
      if (method === 'PATCH') {
        expect(body).toEqual({ provider_processing_acknowledged: true });
        consent = true;
      }
      return { provider_processing_acknowledged: consent, planning_revision: 2 };
    }
    if (path === '/assistant/transcribe') {
      uploads(multipart, signal);
      if (uploads.mock.calls.length === 1) throw new ApiError('http', 503);
      return { transcript: 'Review calc' };
    }
    if (path === '/assistant/messages') {
      sent(body);
      date = (body as { date: string }).date;
      return { kind: 'proposal', message: 'Review the draft.', conversation_id: conversationId, proposal: draft(date, 2) };
    }
    if (path === `/proposals/${proposalId}/confirm`) {
      confirmed(body, idempotencyKey);
      if (confirmed.mock.calls.length === 1) throw new ApiError('network');
      return { id: null, revision: null, base_revision: 3, blocks: [], date, timezone: 'UTC' };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  expect(screen.queryByRole('button', { name: 'Record voice' })).toBeNull();
  await press('Allow external AI processing');
  await press('Record voice');
  await screen.findByText(/Recording ·/);
  expect(recorder.record).toHaveBeenCalledWith({ forDuration: 300 });
  await press('Stop recording');
  expect(uploads).not.toHaveBeenCalled();
  await press('Transcribe recording');
  await screen.findByText(/Could not transcribe the recording/);
  expect(discardVoiceFile).not.toHaveBeenCalled();
  await press('Retry transcription');
  await screen.findByText('Review and edit the transcript before sending.');
  expect(uploads).toHaveBeenCalledTimes(2);
  const envelope = uploads.mock.calls[0][0];
  const boundary = envelope.contentType.split('boundary=')[1];
  expect(new TextDecoder().decode(envelope.data)).toBe(
    `--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="recording.m4a"\r\n` +
    `Content-Type: audio/mp4\r\n\r\nsynthetic fixture\r\n--${boundary}--\r\n`,
  );
  expect(uploads.mock.calls[0][1].aborted).toBe(false);
  expect(discardVoiceFile).toHaveBeenCalledWith(recording);
  expect(screen.getByLabelText('Message')).toHaveProp('value', 'Review calc');
  expect(sent).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText('Message'), 'Review calculus for 25 minutes.');
  await press('Send message');
  await screen.findByRole('header', { name: 'Review assistant proposal' });
  expect(screen.getByText('Title · Review calculus')).toBeTruthy();
  expect(sent).toHaveBeenCalledWith(expect.objectContaining({ base_revision: 2, message: 'Review calculus for 25 minutes.' }));
  expect(confirmed).not.toHaveBeenCalled();
  await press('Confirm proposed changes');
  await screen.findByText(/Could not verify the confirmation/);
  expect(screen.getByRole('button', { name: 'Reject proposal' })).toBeDisabled();
  await press('Retry confirmation');
  await screen.findByText('Changes confirmed.');
  expect(confirmed.mock.calls[1]).toEqual(confirmed.mock.calls[0]);
  expect(confirmed.mock.calls[0]).toEqual([
    { accept_changes: true, candidate_id: candidateId, late_task_ids: [] },
    `confirm-${proposalId}-${candidateId}`,
  ]);
}, 20000);

it('discards retained audio when a typed fallback receives a text-only reply', async () => {
  const session = await login(({ path }) => {
    if (path === '/me') return { provider_processing_acknowledged: true, planning_revision: 2 };
    if (path === '/assistant/transcribe') throw new ApiError('network');
    if (path === '/assistant/messages') {
      return { kind: 'clarification', message: 'What subject?', conversation_id: conversationId, proposal: null };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  await press('Record voice');
  await press('Stop recording');
  await press('Transcribe recording');
  await screen.findByText(/Could not transcribe the recording/);
  expect(discardVoiceFile).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Message'), 'Plan my studying.');
  await press('Send message');
  await screen.findByText('What subject?');
  expect(discardVoiceFile).toHaveBeenCalledWith(recording);
  expect(screen.queryByRole('button', { name: 'Retry transcription' })).toBeNull();
}, 20000);

it('labels confirmation of a combined proposal as changing both plan and tasks', async () => {
  const session = await login(({ path, body }) => {
    if (path === '/me') return { provider_processing_acknowledged: true, planning_revision: 2 };
    if (path === '/assistant/messages') {
      const { date } = body as { date: string };
      return {
        kind: 'proposal', message: 'Review both changes.', conversation_id: conversationId,
        proposal: { ...draft(date, 2), candidates: [{
          id: candidateId, strategy: 'assistant', blocks: [], study_minutes: 0,
          diff: { added: [], moved: [], removed: [taskId] },
        }] },
      };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  await fireEvent.changeText(await screen.findByLabelText('Message'), 'Add calculus to the plan.');
  await press('Send message');
  expect(await screen.findByRole('button', { name: 'Confirm plan and changes' })).toBeEnabled();
  expect(screen.getByText('Confirming removes 1 block from the confirmed plan.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Confirm proposed changes' })).toBeNull();
}, 20000);

it('supports typed follow-ups and proposal rejection when microphone permission is denied', async () => {
  jest.mocked(requestRecordingPermissionsAsync).mockResolvedValue({
    ...allowed, granted: false, status: PermissionStatus.DENIED,
  });
  const send = jest.fn();
  const reject = jest.fn();
  let day = '';
  const session = await login(({ path, body }) => {
    if (path === '/me') return { provider_processing_acknowledged: true, planning_revision: 2 };
    if (path === '/assistant/messages') {
      send(body);
      day = (body as { date: string }).date;
      if (send.mock.calls.length === 1) {
        return { kind: 'clarification', message: 'How long do you need?', conversation_id: conversationId, proposal: null };
      }
      return { kind: 'proposal', message: 'Review the draft.', conversation_id: conversationId, proposal: draft(day, 2) };
    }
    if (path === `/proposals/${proposalId}/reject`) {
      reject(path);
      return { ...draft(day, 2), status: 'rejected' };
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  await press('Record voice');
  await screen.findByText(/Microphone permission was denied/);
  expect(nativeAudio.AudioRecorder).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('Message'), 'Review calculus.');
  await press('Send message');
  await screen.findByText('How long do you need?');
  await fireEvent.changeText(screen.getByLabelText('Message'), '25 minutes.');
  await press('Send message');
  await press('Reject proposal');
  await screen.findByText(/Proposal rejected/);
  expect(send.mock.calls[1][0]).toMatchObject({ message: '25 minutes.', conversation_id: conversationId });
  expect(reject).toHaveBeenCalledTimes(1);
}, 20000);

it('cancels a backgrounded upload and drops its late response and temporary recording', async () => {
  let onState: ((status: AppStateStatus) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') onState = listener;
    return { remove: jest.fn() };
  });
  let releaseUpload: ((value: { transcript: string }) => void) | undefined;
  let uploadSignal: AbortSignal | undefined;
  const session = await login(({ path, signal }) => {
    if (path === '/me') return { provider_processing_acknowledged: true, planning_revision: 2 };
    if (path === '/assistant/transcribe') {
      uploadSignal = signal;
      return new Promise((resolve) => { releaseUpload = resolve; });
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  await press('Record voice');
  await press('Stop recording');
  await press('Transcribe recording');
  await screen.findByText('Transcribing…');
  await act(async () => { onState?.('background'); });
  expect(uploadSignal?.aborted).toBe(true);
  expect(discardVoiceFile).toHaveBeenCalledWith(recording);
  await act(async () => { releaseUpload?.({ transcript: 'Should not be shown' }); });
  expect(screen.getByLabelText('Message')).toHaveProp('value', '');
  expect(screen.queryByText(/Review and edit the transcript/)).toBeNull();
});

it('normalizes server-verified deadline and availability spelling in assistant proposals', async () => {
  const date = '2026-12-05';
  const session = await login(() => ({
    kind: 'proposal', message: 'Review the proposed timings.', conversation_id: conversationId,
    proposal: { ...draft(date, 2), proposed_changes: [
      { kind: 'update_task', id: taskId, payload: { deadline: '2026-12-05 13:00:00+00:00' } },
      { kind: 'availability', id: null, payload: { free: [{
        start: '2026-12-05T11:00:00+0000', end: '2026-12-05 12:00:00+0000',
      }], busy: [] } },
    ] },
  }));
  const result = await createAssistantApi(session).message({ date, base_revision: 2, message: 'Adjust the timings.' });
  expect(result.proposal?.proposed_changes.map(({ payload }) => payload)).toEqual([
    { deadline: '2026-12-05T13:00:00+00:00' },
    { free: [{ start: '2026-12-05T11:00:00+00:00', end: '2026-12-05T12:00:00+00:00' }], busy: [] },
  ]);
});

it('rejects a draft with an unknown proposed change field', async () => {
  const date = '2026-12-04';
  const session = await login(() => ({
    kind: 'proposal', message: 'Review the draft.', conversation_id: conversationId,
    proposal: { ...draft(date, 2), proposed_changes: [{ kind: 'create_task', id: taskId, payload: { owner: taskId } }] },
  }));
  await expect(createAssistantApi(session).message({
    date, base_revision: 2, message: 'Create a task.',
  })).rejects.toMatchObject({ kind: 'protocol' });
});

it('drops a recording when leaving during native preparation and ignores duplicate record actions', async () => {
  let prepared!: () => void;
  recorder.prepareToRecordAsync.mockImplementationOnce(() => new Promise((resolve) => {
    prepared = () => resolve(undefined);
  }));
  const session = await login(({ path }) => {
    expect(path).toBe('/me');
    return { provider_processing_acknowledged: true, planning_revision: 2 };
  });
  const mounted = await open(session);
  const button = await screen.findByRole('button', { name: 'Record voice' });
  await act(async () => {
    await Promise.all([fireEvent.press(button), fireEvent.press(button)]);
  });
  expect(requestRecordingPermissionsAsync).toHaveBeenCalledTimes(1);
  await mounted.unmount();
  await act(async () => prepared());
  expect(recorder.record).not.toHaveBeenCalled();
  expect(recorder.release).toHaveBeenCalledTimes(1);
  expect(discardVoiceFile).toHaveBeenCalledWith(recording);
});

it('keeps unsent text offline and does not retry or apply a stale assistant proposal', async () => {
  let day = '';
  let revision = 2;
  const send = jest.fn();
  const confirm = jest.fn();
  const session = await login(({ path, body }) => {
    if (path === '/me') return { provider_processing_acknowledged: true, planning_revision: revision };
    if (path === '/assistant/messages') {
      send(body);
      if (send.mock.calls.length === 1) throw new ApiError('network');
      day = (body as { date: string }).date;
      return { kind: 'proposal', message: 'Review the draft.', conversation_id: conversationId, proposal: draft(day, revision) };
    }
    if (path === `/proposals/${proposalId}/confirm`) {
      confirm(body);
      revision++;
      throw new ApiError('http', 409);
    }
    throw new Error(`Unexpected ${path}`);
  });
  await open(session);
  await screen.findByRole('button', { name: 'Record voice' });
  await fireEvent.changeText(screen.getByLabelText('Message'), 'Review calculus for 25 minutes.');
  await press('Send message');
  await screen.findByText(/Your message is still available to edit or retry/);
  expect(send).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Message')).toHaveProp('value', 'Review calculus for 25 minutes.');
  await press('Send message');
  await press('Confirm proposed changes');
  await screen.findByText(/This proposal is no longer current/);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Confirm proposed changes' })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Message'), 'Review the new inputs.');
  await press('Send message');
  await screen.findByRole('header', { name: 'Review assistant proposal' });
  expect(send.mock.calls[2][0]).toMatchObject({ base_revision: 3, message: 'Review the new inputs.' });
}, 20000);
