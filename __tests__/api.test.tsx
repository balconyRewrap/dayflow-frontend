import { fetch as expoFetch, type FetchRequestInit } from 'expo/fetch';

import { createAccountApi } from '../src/api/account';
import { apiOrigin, createApiClient } from '../src/api/client';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

function response(status: number, body?: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  };
}

it('accepts a configured HTTPS origin and allows local HTTP in development only', () => {
  expect(apiOrigin('https://dayflow.example.test/', false)).toBe('https://dayflow.example.test');
  expect(apiOrigin('http://127.0.0.1:8000', true)).toBe('http://127.0.0.1:8000');
  expect(apiOrigin('http://127.0.0.1:8000', false)).toBeNull();
  expect(apiOrigin('http://dayflow.example.test', true)).toBeNull();
  expect(apiOrigin('https://someone@dayflow.example.test', false)).toBeNull();
  expect(apiOrigin('https://dayflow.example.test/api/v1', false)).toBeNull();
  expect(apiOrigin(undefined, false)).toBeNull();
});

it('sends refresh without a bearer header and accepts the empty authenticated logout response', async () => {
  const fetcher = jest.fn(async (_url: string, _init: FetchRequestInit) => response(204));
  fetcher.mockResolvedValueOnce(response(200, { access: 'current-access', refresh: 'current-refresh' }));
  const account = createAccountApi(createApiClient('https://dayflow.example.test', fetcher));

  const pair = await account.refresh('prior-refresh');
  await account.logout(pair);

  expect(fetcher.mock.calls[0]).toEqual([
    'https://dayflow.example.test/api/v1/auth/refresh',
    expect.objectContaining({ method: 'POST', body: '{"refresh":"prior-refresh"}' }),
  ]);
  expect(fetcher.mock.calls[0][1]?.headers).not.toHaveProperty('Authorization');
  expect(fetcher.mock.calls[1]).toEqual([
    'https://dayflow.example.test/api/v1/auth/logout',
    expect.objectContaining({
      body: '{"refresh":"current-refresh"}',
      headers: expect.objectContaining({ Authorization: 'Bearer current-access' }),
      redirect: 'error',
    }),
  ]);
});

it('uses native Expo fetch with redirects disabled for a credential-bearing login', async () => {
  jest.mocked(expoFetch).mockRejectedValueOnce(new Error('Redirect is not allowed'));
  const account = createAccountApi(createApiClient('https://dayflow.example.test'));

  await expect(account.login({ email: 'person@example.test', password: 'a-password' },
    new AbortController().signal)).rejects.toMatchObject({ kind: 'network' });

  expect(expoFetch).toHaveBeenCalledTimes(1);
  expect(expoFetch).toHaveBeenCalledWith(
    'https://dayflow.example.test/api/v1/auth/login',
    expect.objectContaining({ method: 'POST', redirect: 'error', credentials: 'omit' }),
  );
});

it('identifies validation fields without copying raw server messages into the error', async () => {
  const fetcher = jest.fn(async (_url: string, _init: FetchRequestInit) => response(400, {
    code: 'invalid_input',
    message: 'secret from server',
    field_errors: { password: ['secret from server'] },
  }));
  const account = createAccountApi(createApiClient('https://dayflow.example.test', fetcher));

  await expect(account.register({
    email: 'person@example.test', password: 'a-password', timezone: 'UTC',
  }, new AbortController().signal)).rejects.toMatchObject({
    status: 400,
    fieldErrors: ['password'],
    message: 'DayFlow request failed (400).',
  });
});

it('rejects an invalid account timezone before it can reach local date rendering', async () => {
  const fetcher = jest.fn(async (_url: string, _init: FetchRequestInit) => response(200, {
    id: 'fixture', email: 'person@example.test', timezone: 'Etc/Unreal', planning_revision: 0,
  }));
  const account = createAccountApi(createApiClient('https://dayflow.example.test', fetcher));

  await expect(account.me('fixture-access', new AbortController().signal))
    .rejects.toMatchObject({ kind: 'protocol' });
});

it('preserves authenticated multipart transport and its explicit boundary', async () => {
  const fetcher = jest.fn(async (_url: string, _init: FetchRequestInit) => response(200, {
    transcript: 'short fixture',
  }));
  const client = createApiClient('https://dayflow.example.test', fetcher);
  const multipart = { data: new ArrayBuffer(4), contentType: 'multipart/form-data; boundary=fixture' };
  await client.request({ path: '/assistant/transcribe', method: 'POST', multipart, decode: (body) => body },
    { access: 'fixture-access' });
  expect(fetcher.mock.calls[0]).toEqual([
    'https://dayflow.example.test/api/v1/assistant/transcribe',
    expect.objectContaining({ method: 'POST', body: multipart.data, credentials: 'omit', redirect: 'error' }),
  ]);
  expect(fetcher.mock.calls[0][1].headers).toHaveProperty('Authorization', 'Bearer fixture-access');
  expect(fetcher.mock.calls[0][1].headers).toHaveProperty('Content-Type', multipart.contentType);
  await expect(client.request({
    path: '/assistant/transcribe', method: 'POST', body: {}, multipart, decode: (body) => body,
  })).rejects.toMatchObject({ kind: 'protocol' });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each(['account', 'recording'] as const)('aborts native upload when the %s scope closes', async (scope) => {
  const account = new AbortController();
  const recording = new AbortController();
  let resolve!: (value: ReturnType<typeof response>) => void;
  const fetcher = jest.fn((_url: string, _init: FetchRequestInit) =>
    new Promise<ReturnType<typeof response>>((finish) => { resolve = finish; }));
  const request = createApiClient('https://dayflow.example.test', fetcher).request({
    path: '/assistant/transcribe', method: 'POST',
    multipart: { data: new ArrayBuffer(4), contentType: 'multipart/form-data; boundary=fixture' },
    signal: recording.signal, decode: (body) => body,
  }, { access: 'fixture-access', signal: account.signal });
  (scope === 'account' ? account : recording).abort();
  expect(fetcher.mock.calls[0][1].signal?.aborted).toBe(true);
  resolve(response(200, { transcript: 'late result' }));
  await expect(request).rejects.toMatchObject({ kind: 'canceled' });
});
