import type { AccountApi, Credentials, TokenPair } from '../src/api/account';
import { ApiError, type ApiClient, type ApiOperation } from '../src/api/client';
import { Session } from '../src/auth/session';
import type { RefreshStorage } from '../src/auth/storage';

const alice: Credentials = { email: 'alice@example.test', password: 'alice-password' };
const bob: Credentials = { email: 'bob@example.test', password: 'bob-password' };
const alicePair = { access: 'alice-access', refresh: 'alice-refresh' };
const bobPair = { access: 'bob-access', refresh: 'bob-refresh' };
const rotated = { access: 'alice-access-rotated', refresh: 'alice-refresh-rotated' };
const resource: ApiOperation<unknown> = { path: '/tasks', decode: (body) => body };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function secureStorage(initial: string | null = null) {
  let value = initial;
  let pendingLogout = false;
  return {
    hasPendingLogout: jest.fn(() => pendingLogout),
    markLogoutPending: jest.fn(() => { pendingLogout = true; }),
    read: jest.fn(async () => value),
    write: jest.fn(async (refresh: string) => { value = refresh; }),
    clear: jest.fn(async () => { value = null; pendingLogout = false; }),
  };
}

function harness(storage: RefreshStorage = secureStorage()) {
  const accountApi = {
    register: jest.fn(async () => undefined),
    login: jest.fn(async ({ email }: Credentials) => email === alice.email ? alicePair : bobPair),
    refresh: jest.fn(async (_value: string): Promise<TokenPair> => rotated),
    logout: jest.fn(async (_pair: TokenPair): Promise<void> => undefined),
    me: jest.fn(async (access: string) => {
      const owner = access === bobPair.access ? bob : alice;
      return { id: owner.email, email: owner.email, planning_revision: 0 };
    }),
  } satisfies AccountApi;
  const send = jest.fn(async (_access?: string, _signal?: AbortSignal): Promise<unknown> => []);
  const client: ApiClient = {
    async request({ decode }, context) {
      return decode(await send(context?.access, context?.signal));
    },
  };
  return { session: new Session(client, accountApi, storage), accountApi, send };
}

it('registers, signs in and recovers the account after a cold restart', async () => {
  const storage = secureStorage();
  const first = harness(storage);
  await first.session.restore();
  expect(first.session.getSnapshot().status).toBe('signedOut');

  const registration = { ...alice, timezone: 'Europe/Berlin' };
  await first.session.register(registration);
  expect(first.accountApi.register).toHaveBeenCalledWith(registration, expect.anything());
  await first.session.signIn(alice);
  expect(first.session.getSnapshot()).toMatchObject({ status: 'signedIn', account: { email: alice.email } });
  expect(storage.write.mock.calls).toEqual([[alicePair.refresh]]);

  const next = harness(storage);
  await next.session.restore();
  expect(next.accountApi.refresh.mock.calls).toEqual([[alicePair.refresh]]);
  expect(next.accountApi.me).toHaveBeenCalledWith(rotated.access, expect.anything());
  expect(next.session.getSnapshot()).toMatchObject({ status: 'signedIn', account: { email: alice.email } });
  expect(await storage.read()).toBe(rotated.refresh);
});

it('clears an invalid or expired saved refresh and asks the user to sign in', async () => {
  const storage = secureStorage(alicePair.refresh);
  const { session, accountApi } = harness(storage);
  accountApi.refresh.mockRejectedValueOnce(new ApiError('http', 401));

  await session.restore();

  expect(session.getSnapshot()).toEqual({ status: 'signedOut', expired: true });
  expect(await storage.read()).toBeNull();
  expect(accountApi.me).not.toHaveBeenCalled();
});

it('does not save a session after a rejected sign-in', async () => {
  const storage = secureStorage();
  const { session, accountApi } = harness(storage);
  accountApi.login.mockRejectedValueOnce(new ApiError('http', 401));
  await session.restore();

  await expect(session.signIn(alice)).rejects.toMatchObject({ status: 401 });

  expect(session.getSnapshot()).toEqual({ status: 'signedOut', expired: false });
  expect(storage.write).not.toHaveBeenCalled();
});

it('preserves a saved session through offline startup and retries when the network returns', async () => {
  const storage = secureStorage(alicePair.refresh);
  const { session, accountApi } = harness(storage);
  accountApi.refresh.mockRejectedValueOnce(new ApiError('network'));

  await session.restore();
  expect(session.getSnapshot()).toEqual({ status: 'restoreFailed', storageIssue: false });
  expect(await storage.read()).toBe(alicePair.refresh);

  await session.restore();
  expect(session.getSnapshot()).toMatchObject({ status: 'signedIn', account: { email: alice.email } });
  expect(await storage.read()).toBe(rotated.refresh);
});

it('does not consume another refresh when profile lookup alone is retried', async () => {
  const storage = secureStorage(alicePair.refresh);
  const { session, accountApi } = harness(storage);
  accountApi.me.mockRejectedValueOnce(new ApiError('network'));

  await session.restore();
  expect(session.getSnapshot().status).toBe('restoreFailed');
  expect(await storage.read()).toBe(rotated.refresh);
  await session.restore();

  expect(session.getSnapshot().status).toBe('signedIn');
  expect(accountApi.refresh).toHaveBeenCalledTimes(1);
});

it('shares a single rotation between overlapping unauthorized requests', async () => {
  const storage = secureStorage();
  const { session, accountApi, send } = harness(storage);
  await session.restore();
  await session.signIn(alice);
  const refreshStarted = deferred<void>();
  const rotation = deferred<TokenPair>();
  accountApi.refresh.mockImplementationOnce(() => {
    refreshStarted.resolve();
    return rotation.promise;
  });
  send.mockImplementation(async (access) => {
    if (access === alicePair.access) throw new ApiError('http', 401);
    return access;
  });

  const first = session.request(resource);
  const second = session.request(resource);
  await refreshStarted.promise;
  rotation.resolve(rotated);

  await expect(Promise.all([first, second])).resolves.toEqual([rotated.access, rotated.access]);
  expect(accountApi.refresh.mock.calls).toEqual([[alicePair.refresh]]);
  expect(await storage.read()).toBe(rotated.refresh);
});

it('clears the first account while offline and rejects its late response after account switch', async () => {
  const storage = secureStorage();
  const { session, accountApi, send } = harness(storage);
  await session.restore();
  await session.signIn(alice);
  const started = deferred<void>();
  const response = deferred<unknown>();
  send.mockImplementationOnce(() => {
    started.resolve();
    return response.promise;
  });
  accountApi.logout.mockRejectedValueOnce(new ApiError('network'));

  const old = session.request(resource);
  const expectCanceled = expect(old).rejects.toMatchObject({ kind: 'canceled' });
  await started.promise;
  await session.signOut();
  expect(session.getSnapshot().status).toBe('signedOut');
  expect(await storage.read()).toBeNull();
  expect(send.mock.calls[0][1]?.aborted).toBe(true);

  await session.signIn(bob);
  response.resolve(['old private task']);
  await expectCanceled;
  expect(session.getSnapshot()).toMatchObject({ status: 'signedIn', account: { email: bob.email } });
  expect(await storage.read()).toBe(bobPair.refresh);
});

it('revokes a refresh returned after logout without saving it over the new account', async () => {
  const storage = secureStorage();
  const { session, accountApi, send } = harness(storage);
  await session.restore();
  await session.signIn(alice);
  const refreshStarted = deferred<void>();
  const rotatedReply = deferred<TokenPair>();
  const logoutObserved = deferred<TokenPair>();
  accountApi.refresh.mockImplementationOnce(() => {
    refreshStarted.resolve();
    return rotatedReply.promise;
  });
  accountApi.logout.mockImplementationOnce(async (pair) => { logoutObserved.resolve(pair); });
  send.mockRejectedValueOnce(new ApiError('http', 401));

  const request = session.request(resource);
  const expectCanceled = expect(request).rejects.toMatchObject({ kind: 'canceled' });
  await refreshStarted.promise;
  await session.signOut();
  await session.signIn(bob);
  rotatedReply.resolve(rotated);

  await expectCanceled;
  await expect(logoutObserved.promise).resolves.toEqual(rotated);
  expect(storage.write).not.toHaveBeenCalledWith(rotated.refresh);
  expect(await storage.read()).toBe(bobPair.refresh);
});

it('erases a rotation write already in flight before allowing a different sign-in', async () => {
  const storage = secureStorage();
  const { session, send } = harness(storage);
  await session.restore();
  await session.signIn(alice);
  const writeStarted = deferred<void>();
  const releaseWrite = deferred<void>();
  const write = storage.write.getMockImplementation()!;
  storage.write.mockImplementationOnce(async (refresh) => {
    writeStarted.resolve();
    await releaseWrite.promise;
    await write(refresh);
  });
  send.mockRejectedValueOnce(new ApiError('http', 401));

  const request = session.request(resource);
  const expectCanceled = expect(request).rejects.toMatchObject({ kind: 'canceled' });
  await writeStarted.promise;
  const signOut = session.signOut();
  expect(session.getSnapshot().status).toBe('clearing');
  expect(storage.hasPendingLogout()).toBe(true);
  expect(storage.clear).not.toHaveBeenCalled();
  await expect(session.signIn(bob)).rejects.toMatchObject({ kind: 'canceled' });
  releaseWrite.resolve();
  await signOut;
  await expectCanceled;
  expect(await storage.read()).toBeNull();
  expect(send).toHaveBeenCalledTimes(1);
});

it('keeps private data hidden after restarting with an unfinished offline logout', async () => {
  const storage = secureStorage();
  const first = harness(storage);
  await first.session.restore();
  await first.session.signIn(alice);
  first.accountApi.logout.mockRejectedValueOnce(new ApiError('network'));
  storage.clear.mockRejectedValueOnce(new Error('Keystore unavailable'))
    .mockRejectedValueOnce(new Error('Keystore still unavailable'));

  await first.session.signOut();
  expect(first.session.getSnapshot()).toEqual({ status: 'cleanupFailed' });
  expect(await storage.read()).toBe(alicePair.refresh);
  expect(storage.hasPendingLogout()).toBe(true);
  expect(first.accountApi.logout).toHaveBeenCalledWith(alicePair);

  const afterRestart = harness(storage);
  storage.read.mockClear();
  await afterRestart.session.restore();
  expect(afterRestart.session.getSnapshot()).toEqual({ status: 'cleanupFailed' });
  expect(storage.read).not.toHaveBeenCalled();
  expect(afterRestart.accountApi.refresh).not.toHaveBeenCalled();
  expect(afterRestart.accountApi.me).not.toHaveBeenCalled();
  await expect(afterRestart.session.signIn(bob)).rejects.toMatchObject({ kind: 'canceled' });

  await afterRestart.session.retryCleanup();
  expect(afterRestart.session.getSnapshot().status).toBe('signedOut');
  expect(storage.hasPendingLogout()).toBe(false);
  expect(await storage.read()).toBeNull();
  await afterRestart.session.signIn(bob);
  expect(afterRestart.session.getSnapshot()).toMatchObject({ status: 'signedIn', account: { email: bob.email } });
});

it('attempts secure erase when the logout marker fails and reports unresolved cleanup', async () => {
  const storage = secureStorage();
  const { session } = harness(storage);
  await session.restore();
  await session.signIn(alice);
  storage.markLogoutPending.mockImplementation(() => { throw new Error('Documents unavailable'); });
  storage.clear.mockRejectedValueOnce(new Error('Keystore unavailable'));

  await session.signOut();
  expect(storage.clear).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().status).toBe('cleanupFailed');

  await session.retryCleanup();
  expect(storage.clear).toHaveBeenCalledTimes(2);
  expect(session.getSnapshot().status).toBe('signedOut');
  expect(await storage.read()).toBeNull();
});
