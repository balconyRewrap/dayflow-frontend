import { fetch as expoFetch, type FetchRequestInit } from 'expo/fetch';

export class ApiError extends Error {
  constructor(
    readonly kind: 'network' | 'http' | 'protocol' | 'canceled',
    readonly status?: number,
    readonly fieldErrors: readonly string[] = [],
  ) {
    super(kind === 'http' ? `DayFlow request failed (${status}).` : `DayFlow ${kind} error.`);
    this.name = 'ApiError';
  }
}

export type ApiOperation<T> = {
  path: `/${string}`;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  multipart?: { data: ArrayBuffer; contentType: string };
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  decode: (body: unknown) => T;
};

type RequestContext = { access?: string; signal?: AbortSignal };
type Transport = (url: string, init: FetchRequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export interface ApiClient {
  request<T>(operation: ApiOperation<T>, context?: RequestContext): Promise<T>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

const localHosts = new Set(['localhost', '127.0.0.1', '10.0.2.2', '[::1]']);

export function apiOrigin(value: string | undefined, debug: boolean): string | null {
  // Accept an origin only, independently of platform URL parser differences.
  const parts = value?.trim().toLowerCase().match(
    /^(https?):\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::([1-9]\d{0,4}))?\/?$/,
  );
  if (!parts) return null;

  const [, scheme, hostname, port] = parts;
  if (Number(port) > 65535) return null;
  if (scheme === 'http' && (!debug || !localHosts.has(hostname))) return null;
  const defaultPort = scheme === 'https' ? '443' : '80';
  return `${scheme}://${hostname}${port && port !== defaultPort ? `:${port}` : ''}`;
}

export function createApiClient(
  origin: string,
  fetcher: Transport = expoFetch,
): ApiClient {
  return {
    async request(
      { path, method = 'GET', body, multipart, idempotencyKey, signal, timeoutMs = 15000, decode },
      { access, signal: accountSignal } = {},
    ) {
      const pathname = path.split('?')[0];
      if (
        !path.startsWith('/') || path.startsWith('//') || /[\\#\s]/.test(path) ||
        /\/(?:\.|%2e){1,2}(?=\/|$)/i.test(pathname) ||
        (idempotencyKey !== undefined && !/^[a-zA-Z0-9._:-]{1,128}$/.test(idempotencyKey)) ||
        (multipart !== undefined && (method !== 'POST' || body !== undefined ||
          !/^multipart\/form-data; boundary=[A-Za-z0-9-]{1,70}$/.test(multipart.contentType)))
      ) {
        throw new ApiError('protocol');
      }
      const canceled = () => signal?.aborted || accountSignal?.aborted;
      if (canceled()) throw new ApiError('canceled');

      const controller = new AbortController();
      const abort = () => controller.abort();
      signal?.addEventListener('abort', abort);
      accountSignal?.addEventListener('abort', abort);
      const timeout = setTimeout(abort, timeoutMs);
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (access) headers.Authorization = `Bearer ${access}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        if (multipart) headers['Content-Type'] = multipart.contentType;
        if (idempotencyKey !== undefined) headers['Idempotency-Key'] = idempotencyKey;

        const response = await fetcher(`${origin}/api/v1${path}`, {
          method,
          headers,
          body: multipart?.data ?? (body === undefined ? undefined : JSON.stringify(body)),
          signal: controller.signal,
          credentials: 'omit',
          redirect: 'error',
        });
        if (controller.signal.aborted) throw new ApiError('network');
        if (response.status === 204) return decode(undefined);

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          if (controller.signal.aborted) throw new ApiError('network');
          if (response.ok) throw new ApiError('protocol');
        }
        if (controller.signal.aborted) throw new ApiError('network');

        if (!response.ok) {
          const fieldErrors = isRecord(payload) && isRecord(payload.field_errors)
            ? Object.keys(payload.field_errors).filter((key) => /^[a-z_]{1,48}$/.test(key))
            : [];
          throw new ApiError('http', response.status, fieldErrors);
        }
        return decode(payload);
      } catch (error) {
        if (canceled()) throw new ApiError('canceled');
        if (error instanceof ApiError) throw error;
        throw new ApiError('network');
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abort);
        accountSignal?.removeEventListener('abort', abort);
      }
    },
  };
}
