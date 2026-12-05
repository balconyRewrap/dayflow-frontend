import type { Account, AccountApi, Credentials, Registration, TokenPair } from '../api/account';
import { ApiError, type ApiClient, type ApiOperation } from '../api/client';
import type { RefreshStorage } from './storage';

export type SessionSnapshot =
  | { status: 'restoring' }
  | { status: 'restoreFailed'; storageIssue: boolean }
  | { status: 'signedOut'; expired: boolean }
  | { status: 'signedIn'; account: Account }
  | { status: 'clearing' }
  | { status: 'cleanupFailed' };

class SessionStorageError extends Error {
  constructor() {
    super('Could not access secure session storage.');
    this.name = 'SessionStorageError';
  }
}

function unauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

type Rotation = {
  scope: AbortController;
  network: Promise<TokenPair>;
  applied: Promise<TokenPair>;
};

export class Session {
  private scope = new AbortController();
  private snapshot: SessionSnapshot = { status: 'restoring' };
  private readonly listeners = new Set<() => void>();
  private pair: TokenPair | null = null;
  private savedRefresh: string | null = null;
  private rotation?: Rotation;
  private restoring?: Promise<void>;
  private authenticating = false;
  private cleanupExpired = false;
  private storageQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly api: ApiClient,
    private readonly accountApi: AccountApi,
    private readonly storage: RefreshStorage,
  ) {}

  getSnapshot = (): SessionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  restore(): Promise<void> {
    if (this.restoring) return this.restoring;
    if (this.snapshot.status !== 'restoring' && this.snapshot.status !== 'restoreFailed') {
      return Promise.resolve();
    }

    const scope = this.scope;
    this.publish({ status: 'restoring' });
    const run = this.restoreScoped(scope);
    this.restoring = run;
    void run.then(() => {
      if (this.restoring === run) this.restoring = undefined;
    });
    return run;
  }

  async register(input: Registration): Promise<void> {
    const scope = this.startAuthentication();
    try {
      await this.accountApi.register(input, scope.signal);
      this.assertCurrent(scope);
    } finally {
      if (scope === this.scope) this.authenticating = false;
    }
  }

  async signIn(input: Credentials): Promise<void> {
    const scope = this.startAuthentication();
    try {
      const pair = await this.accountApi.login(input, scope.signal);
      this.assertCurrent(scope);
      this.pair = pair;
      await this.finishAuthentication(scope);
    } finally {
      if (scope === this.scope) this.authenticating = false;
    }
  }

  async signOut(): Promise<void> {
    if (this.snapshot.status === 'clearing' || this.snapshot.status === 'cleanupFailed') return;

    const pair = this.pair;
    const savedRefresh = this.savedRefresh;
    const rotating = this.rotation?.network;
    const cleared = this.forgetSession(false);
    void this.revoke(pair, savedRefresh, rotating);
    await cleared;
  }

  async retryCleanup(): Promise<void> {
    if (this.snapshot.status === 'cleanupFailed') await this.clearStorage();
  }

  readPendingStudyReport(accountId: string): Promise<string | null> {
    return this.withAccountStorage(accountId, async () => this.storage.pendingReport?.read(accountId) ?? null);
  }

  reservePendingStudyReport(accountId: string, report: string): Promise<boolean> {
    return this.withAccountStorage(accountId, async () => {
      const storage = this.storage.pendingReport;
      if (!storage) throw new SessionStorageError();
      const existing = await storage.read(accountId);
      if (existing !== null) return existing === report;
      await storage.write(accountId, report);
      return true;
    });
  }

  clearPendingStudyReport(accountId: string, report: string): Promise<void> {
    return this.withAccountStorage(accountId, async () => {
      const storage = this.storage.pendingReport;
      if (storage && await storage.read(accountId) === report) await storage.clear();
    });
  }

  async request<T>(operation: ApiOperation<T>): Promise<T> {
    const scope = this.scope;
    if (this.snapshot.status !== 'signedIn') throw new ApiError('canceled');
    try {
      return await this.withAccess(scope, (access) => this.api.request(operation, {
        access, signal: scope.signal,
      }));
    } catch (error) {
      this.assertCurrent(scope);
      if (unauthorized(error)) await this.forgetSession(true);
      throw error;
    }
  }

  private async restoreScoped(scope: AbortController): Promise<void> {
    try {
      const pendingLogout = await this.runStorage(async () => this.storage.hasPendingLogout());
      this.assertCurrent(scope);
      if (pendingLogout) {
        await this.forgetSession(false);
        return;
      }
      if (!this.pair) {
        const refresh = await this.runStorage(() => this.storage.read());
        this.assertCurrent(scope);
        if (!refresh) {
          this.publish({ status: 'signedOut', expired: false });
          return;
        }
        this.savedRefresh = refresh;
        await this.rotate(scope, refresh);
      }
      await this.finishAuthentication(scope);
    } catch (error) {
      await this.handleRestoreFailure(scope, error);
    }
  }

  private async finishAuthentication(scope: AbortController): Promise<void> {
    try {
      const account = await this.withAccess(scope, (access) => this.accountApi.me(access, scope.signal));
      this.assertCurrent(scope);
      this.publish({ status: 'signedIn', account });
    } catch (error) {
      await this.handleRestoreFailure(scope, error);
    }
  }

  private async handleRestoreFailure(scope: AbortController, error: unknown): Promise<void> {
    if (scope !== this.scope) return;
    if (unauthorized(error)) {
      await this.forgetSession(true);
    } else {
      this.publish({ status: 'restoreFailed', storageIssue: error instanceof SessionStorageError });
    }
  }

  private async withAccess<T>(scope: AbortController, send: (access: string) => Promise<T>): Promise<T> {
    const initial = this.currentPair(scope);
    await this.persist(scope, initial.refresh);
    this.assertCurrent(scope);
    try {
      const result = await send(initial.access);
      this.assertCurrent(scope);
      return result;
    } catch (error) {
      this.assertCurrent(scope);
      if (!unauthorized(error)) throw error;
    }

    const current = this.currentPair(scope);
    const pair = current.access === initial.access
      ? await this.rotate(scope, current.refresh)
      : current;
    await this.persist(scope, pair.refresh);
    this.assertCurrent(scope);
    const result = await send(pair.access);
    this.assertCurrent(scope);
    return result;
  }

  private rotate(scope: AbortController, refresh: string): Promise<TokenPair> {
    this.assertCurrent(scope);
    if (this.rotation?.scope === scope) return this.rotation.applied;

    // Let logout revoke a newly rotated token even if the request completes after local logout.
    const network = this.accountApi.refresh(refresh);
    const applied = network.then(async (pair) => {
      this.assertCurrent(scope);
      this.pair = pair;
      await this.persist(scope, pair.refresh);
      this.assertCurrent(scope);
      return pair;
    });
    const attempt = { scope, network, applied };
    this.rotation = attempt;
    const clear = () => {
      if (this.rotation === attempt) this.rotation = undefined;
    };
    void applied.then(clear, clear);
    return applied;
  }

  private persist(scope: AbortController, refresh: string): Promise<void> {
    this.assertCurrent(scope);
    if (this.savedRefresh === refresh) return Promise.resolve();

    return this.runStorage(async () => {
      this.assertCurrent(scope);
      // Another request may have persisted a newer rotation while this write was queued.
      if (this.pair?.refresh !== refresh || this.savedRefresh === refresh) return;
      await this.storage.write(refresh);
      if (scope === this.scope) this.savedRefresh = refresh;
    });
  }

  private forgetSession(expired: boolean): Promise<void> {
    const previousScope = this.scope;
    this.scope = new AbortController();
    this.pair = null;
    this.savedRefresh = null;
    this.rotation = undefined;
    this.restoring = undefined;
    this.authenticating = false;
    this.cleanupExpired = expired;
    previousScope.abort();
    return this.clearStorage();
  }

  private async clearStorage(): Promise<void> {
    // Record logout before waiting for any secure write already in progress.
    try {
      this.storage.markLogoutPending();
    } catch {
      // Secure erase can still complete when the independent marker cannot be written.
    }
    this.publish({ status: 'clearing' });
    try {
      await this.runStorage(() => this.storage.clear());
      this.publish({ status: 'signedOut', expired: this.cleanupExpired });
    } catch {
      this.publish({ status: 'cleanupFailed' });
    }
  }

  private async revoke(pair: TokenPair | null, refresh: string | null, rotating?: Promise<TokenPair>) {
    try {
      if (rotating) pair = await rotating.catch(() => pair);
      if (pair) {
        try {
          await this.accountApi.logout(pair);
          return;
        } catch (error) {
          if (!unauthorized(error)) return;
        }
      }
      const available = pair?.refresh ?? refresh;
      if (available) await this.accountApi.logout(await this.accountApi.refresh(available));
    } catch {
      // Local logout succeeds without a server response.
    }
  }

  private startAuthentication(): AbortController {
    if (this.snapshot.status !== 'signedOut' || this.authenticating) {
      throw new ApiError('canceled');
    }
    this.authenticating = true;
    return this.scope;
  }

  private assertCurrent(scope: AbortController): void {
    if (scope !== this.scope) throw new ApiError('canceled');
  }

  private currentPair(scope: AbortController): TokenPair {
    this.assertCurrent(scope);
    if (!this.pair) throw new ApiError('canceled');
    return this.pair;
  }

  private runStorage<T>(action: () => Promise<T>): Promise<T> {
    const result = this.storageQueue.then(action).catch((error: unknown) => {
      if (error instanceof ApiError) throw error;
      throw new SessionStorageError();
    });
    this.storageQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async withAccountStorage<T>(accountId: string, action: () => Promise<T>): Promise<T> {
    const scope = this.scope;
    if (this.snapshot.status !== 'signedIn' || this.snapshot.account.id !== accountId) {
      throw new ApiError('canceled');
    }
    const result = await this.runStorage(() => {
      this.assertCurrent(scope);
      return action();
    });
    this.assertCurrent(scope);
    return result;
  }

  private publish(snapshot: SessionSnapshot): void {
    this.snapshot = snapshot;
    for (const listener of this.listeners) listener();
  }
}
