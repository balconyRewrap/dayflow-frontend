import { ApiError, isRecord, type ApiClient } from './client';

export type Credentials = { email: string; password: string };
export type Registration = Credentials & { timezone: string };
export type TokenPair = { access: string; refresh: string };

export type Account = {
  id: string;
  email: string;
  timezone?: string;
  planning_revision: number;
};

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function isToken(value: unknown): value is string {
  return typeof value === 'string' && /^[\w.-]{1,4096}$/.test(value);
}

function decodeTokens(value: unknown): TokenPair {
  if (!isRecord(value) || !isToken(value.access) || !isToken(value.refresh)) {
    throw new ApiError('protocol');
  }
  return { access: value.access, refresh: value.refresh };
}

function decodeAccount(value: unknown): Account {
  if (
    !isRecord(value) || typeof value.id !== 'string' || typeof value.email !== 'string' ||
    typeof value.planning_revision !== 'number' ||
    (value.timezone !== undefined && value.timezone !== '' && !isValidTimeZone(value.timezone))
  ) {
    throw new ApiError('protocol');
  }

  return {
    id: value.id,
    email: value.email,
    timezone: value.timezone,
    planning_revision: value.planning_revision,
  };
}

export function createAccountApi(client: ApiClient) {
  return {
    register: (body: Registration, signal: AbortSignal) => client.request({
      path: '/auth/register', method: 'POST', body, decode: (): void => undefined,
    }, { signal }),
    login: (body: Credentials, signal: AbortSignal) => client.request({
      path: '/auth/login', method: 'POST', body, decode: decodeTokens,
    }, { signal }),
    refresh: (refresh: string) => client.request({
      path: '/auth/refresh', method: 'POST', body: { refresh }, decode: decodeTokens,
    }),
    logout: ({ refresh, access }: TokenPair) => client.request({
      path: '/auth/logout', method: 'POST', body: { refresh }, decode: (body): void => {
        if (body !== undefined) throw new ApiError('protocol');
      },
    }, { access }),
    me: (access: string, signal: AbortSignal) => client.request({
      path: '/me', decode: decodeAccount,
    }, { access, signal }),
  };
}

export type AccountApi = ReturnType<typeof createAccountApi>;
