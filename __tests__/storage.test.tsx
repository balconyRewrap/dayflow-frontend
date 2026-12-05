import * as SecureStore from 'expo-secure-store';

import { createRefreshStorage } from '../src/auth/storage';
import { decodePendingStudyReport } from '../src/study/pendingStudyReport';

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(),
  setItemAsync: jest.fn(),
  deleteItemAsync: jest.fn(),
}));

jest.mock('expo-file-system', () => {
  const files = new Set<string>();
  return {
    Paths: { document: 'documents' },
    File: class {
      readonly path: string;
      constructor(parent: string, name: string) { this.path = `${parent}/${name}`; }
      get exists() { return files.has(this.path); }
      create() { files.add(this.path); }
      delete() { files.delete(this.path); }
    },
  };
});

beforeEach(() => jest.clearAllMocks());

it('writes only the refresh token and binds it to the configured backend origin', async () => {
  const origin = 'https://dayflow.example.test';
  const storage = createRefreshStorage(origin);
  await storage.write('current-refresh');

  const [key, record] = jest.mocked(SecureStore.setItemAsync).mock.calls[0];
  expect(JSON.parse(record)).toEqual({ origin, refresh: 'current-refresh' });
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(record);
  await expect(storage.read()).resolves.toBe('current-refresh');

  const changedOrigin = createRefreshStorage('https://other.example.test');
  await expect(changedOrigin.read()).resolves.toBeNull();
  expect(jest.mocked(SecureStore.deleteItemAsync)).toHaveBeenLastCalledWith(key);
});

it('restores a pending study report only for its backend origin and account, and erases it on logout', async () => {
  const origin = 'https://dayflow.example.test';
  const storage = createRefreshStorage(origin);
  await storage.pendingReport?.write('fixture-account', 'fixture opaque report');
  const [key, record] = jest.mocked(SecureStore.setItemAsync).mock.calls[0];
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(record);

  const restarted = createRefreshStorage(origin);
  await expect(restarted.pendingReport?.read('fixture-account')).resolves.toBe('fixture opaque report');
  await expect(restarted.pendingReport?.read('different-account')).resolves.toBeNull();
  await expect(createRefreshStorage('https://other.example.test').pendingReport?.read('fixture-account')).resolves.toBeNull();
  await restarted.clear();
  expect(SecureStore.deleteItemAsync).toHaveBeenCalledWith(key);
});

const reportOrigin = 'https://dayflow.example.test';
const reportOwner = 'fixture-account';
const innerReport = JSON.stringify({
  key: 'execution-fixture-key', target: { task_id: '406db858-a6fb-40ea-a5a3-4f61f8e0456a' },
  details: { outcome: 'session_finished', preserve_remaining: true, active_minutes: 17, work_date: '2026-12-05' },
});

it.each([
  ['malformed JSON', '{"origin":"https://dayflow.example.test"'],
  ['missing origin', JSON.stringify({ accountId: reportOwner, value: innerReport })],
  ['missing account', JSON.stringify({ origin: reportOrigin, value: innerReport })],
  ['missing report payload', JSON.stringify({ origin: reportOrigin, accountId: reportOwner })],
  ['the unscoped report payload alone', innerReport],
])('keeps %s pending for acknowledgement without replaying it', async (_label, damaged) => {
  const storage = createRefreshStorage(reportOrigin).pendingReport!;
  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(damaged);
  const pending = await storage.read(reportOwner);
  expect(typeof pending).toBe('string');
  expect(() => decodePendingStudyReport(pending!)).toThrow('Invalid stored study report.');
  await expect(storage.read(reportOwner)).resolves.toBe(pending);
  expect(SecureStore.deleteItemAsync).not.toHaveBeenCalled();

  jest.mocked(SecureStore.getItemAsync).mockResolvedValue(`${damaged} `);
  expect(await storage.read(reportOwner)).not.toBe(pending);
});

it('keeps the independent logout marker until SecureStore erase completes', async () => {
  const origin = 'https://dayflow.example.test';
  const storage = createRefreshStorage(origin);
  storage.markLogoutPending();
  const afterRestart = createRefreshStorage(origin);
  expect(afterRestart.hasPendingLogout()).toBe(true);

  jest.mocked(SecureStore.deleteItemAsync).mockRejectedValueOnce(new Error('Keystore unavailable'));
  await expect(afterRestart.clear()).rejects.toThrow('Keystore unavailable');
  expect(afterRestart.hasPendingLogout()).toBe(true);

  await afterRestart.clear();
  expect(storage.hasPendingLogout()).toBe(false);
});
