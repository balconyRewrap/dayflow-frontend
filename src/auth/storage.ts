import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';

import { isToken } from '../api/account';
import { apiOrigin, isRecord } from '../api/client';
import { cancelAllDayFlowNotifications } from '../notifications/scheduler';

const key = 'dayflow.auth.refresh.v1';
const pendingReportKey = 'dayflow.study.pending-report.v1';

function unreadableReportHandle(raw: string): string {
  // An array cannot be replayed as a report. Its exact bytes identify the record for explicit cleanup.
  return JSON.stringify([raw]);
}

type PendingReportStorage = {
  read(accountId: string): Promise<string | null>;
  write(accountId: string, value: string): Promise<void>;
  clear(): Promise<void>;
};

export interface RefreshStorage {
  hasPendingLogout(): boolean;
  markLogoutPending(): void;
  read(): Promise<string | null>;
  write(refresh: string): Promise<void>;
  clear(): Promise<void>;
  pendingReport?: PendingReportStorage;
}

export function createRefreshStorage(origin: string): RefreshStorage {
  const pendingLogout = new File(Paths.document, 'dayflow.logout-pending');
  const pendingReport: PendingReportStorage = {
    async read(accountId) {
      const saved = await SecureStore.getItemAsync(pendingReportKey);
      if (saved === null) return null;

      let record: unknown;
      try {
        record = JSON.parse(saved);
      } catch {
        return unreadableReportHandle(saved);
      }
      if (!isRecord(record) || typeof record.origin !== 'string' || apiOrigin(record.origin, true) !== record.origin ||
          typeof record.accountId !== 'string' || !record.accountId.trim() || typeof record.value !== 'string') {
        return unreadableReportHandle(saved);
      }
      if (record.origin !== origin || record.accountId !== accountId) return null;
      return record.value;
    },
    write: (accountId, value) => SecureStore.setItemAsync(pendingReportKey, JSON.stringify({ origin, accountId, value })),
    clear: () => SecureStore.deleteItemAsync(pendingReportKey),
  };
  return {
    pendingReport,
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
      await pendingReport.clear();
      await SecureStore.deleteItemAsync(key);
      return null;
    },
    write: (refresh) => SecureStore.setItemAsync(key, JSON.stringify({ origin, refresh })),
    async clear() {
      await cancelAllDayFlowNotifications();
      await pendingReport.clear();
      await SecureStore.deleteItemAsync(key);
      if (pendingLogout.exists) pendingLogout.delete();
    },
  };
}
