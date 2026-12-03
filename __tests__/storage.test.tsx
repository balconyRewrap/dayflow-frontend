import * as SecureStore from 'expo-secure-store';

import { createRefreshStorage } from '../src/auth/storage';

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
  expect(jest.mocked(SecureStore.deleteItemAsync).mock.calls).toEqual([[key]]);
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
