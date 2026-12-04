import { ApiError, isRecord, type ApiClient } from './client';

export type Preferences = {
  reminders_enabled: boolean;
  morning_reminder_time: string | null;
  use_history: boolean;
};

function decodePreferences(value: unknown): Preferences {
  if (!isRecord(value) || typeof value.reminders_enabled !== 'boolean' || typeof value.use_history !== 'boolean' ||
      (value.morning_reminder_time !== null && (
        typeof value.morning_reminder_time !== 'string' ||
        !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?$/.test(value.morning_reminder_time)
      ))) {
    throw new ApiError('protocol');
  }
  return {
    reminders_enabled: value.reminders_enabled, morning_reminder_time: value.morning_reminder_time,
    use_history: value.use_history,
  };
}

export function createPreferencesApi(client: ApiClient) {
  return {
    read: () => client.request({ path: '/me', decode: decodePreferences }),
    save: (body: Partial<Preferences>) => client.request({ path: '/me', method: 'PATCH', body, decode: decodePreferences }),
    clearHistory: () => client.request({ path: '/history/clear', method: 'POST', decode: (value): void => {
      if (value !== undefined) throw new ApiError('protocol');
    } }),
  };
}
