import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

import { isToken } from '../api/account';
import { isRecord } from '../api/client';

const key = 'dayflow.auth.refresh.v1';

export interface RefreshStorage {
  hasPendingLogout(): boolean;
  markLogoutPending(): void;
  read(): Promise<string | null>;
  write(refresh: string): Promise<void>;
  clear(): Promise<void>;
}

export function createRefreshStorage(origin: string): RefreshStorage {
  const pendingLogout = new File(Paths.document, 'dayflow.logout-pending');
  return {
    hasPendingLogout: () => pendingLogout.exists,
    markLogoutPending() {
      if (!pendingLogout.exists) pendingLogout.create();
    },
    async read() {
      const saved = await SecureStore.getItemAsync(key);
      if (saved === null) return null;

      let record: unknown;
      try {
        record = JSON.parse(saved);
      } catch {
        // Clear corrupted storage in the same way as records for another origin.
      }
      if (isRecord(record) && record.origin === origin && isToken(record.refresh)) {
        return record.refresh;
      }
      await SecureStore.deleteItemAsync(key);
      return null;
    },
    write: (refresh) => SecureStore.setItemAsync(key, JSON.stringify({ origin, refresh })),
    async clear() {
      await SecureStore.deleteItemAsync(key);
      if (pendingLogout.exists) pendingLogout.delete();
    },
  };
}
