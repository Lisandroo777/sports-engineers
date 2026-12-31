import {
  Dispatcher,
  getGlobalDispatcher,
  setGlobalDispatcher,
} from 'undici';

const HASH = /^[a-f0-9]{64}$/;

function isAllowedNBARead(url: URL): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  const params = [...url.searchParams];
  if (url.hostname === 'www.nba.com' || url.hostname === 'cdn-uat.nba.com') {
    return url.pathname === '/players/injury-report' && params.length === 0;
  }
  if (url.hostname === 'ak-static.cms.nba.com') return params.length === 0
    && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf$/.test(url.pathname);
  if (url.hostname === 'site.api.espn.com') {
    const base = '/apis/site/v2/sports/basketball/nba/';
    const path = url.pathname.slice(base.length);
    if (path === 'scoreboard') return params.length === 1 && /^\d{8}$/.test(url.searchParams.get('dates') ?? '');
    if (/^teams\/\d+\/roster$/.test(path) || path === 'injuries') return params.length === 0;
    if (path === 'summary') return params.length === 1 && /^\d+$/.test(url.searchParams.get('event') ?? '');
    if (/^teams\/\d+\/schedule$/.test(path)) return params.length === 2
      && /^\d{4}$/.test(url.searchParams.get('season') ?? '')
      && /^[123]$/.test(url.searchParams.get('seasontype') ?? '');
    return false;
  }
  if (url.hostname === 'site.web.api.espn.com') {
    const base = '/apis/common/v3/sports/basketball/nba/athletes/';
    if (!url.pathname.startsWith(base)) return false;
    const path = url.pathname.slice(base.length);
    return /^\d+$/.test(path) && params.length === 0
      || /^\d+\/gamelog$/.test(path) && (params.length === 0
        || params.length === 1 && /^\d{4}$/.test(url.searchParams.get('season') ?? ''));
  }
  return false;
}

function previewArtifactPath(pathname: string): boolean {
  const namespace = process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE;
  if (!namespace || !/^[a-z][a-z0-9-]{7,63}$/.test(namespace)) return false;
  const prefix = `/deepside2/previews/${namespace}/private/artifacts/sha256/`;
  return pathname.startsWith(prefix) && HASH.test(pathname.slice(prefix.length));
}

function previewRetainedReceiptPath(pathname: string): boolean {
  const namespace = process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE;
  const prefix = '/nba-v1-preview/objects/';
  return process.env.VERCEL_ENV === 'preview' && !!namespace
    && /^[a-z][a-z0-9-]{7,63}$/.test(namespace)
    && pathname.startsWith(prefix) && HASH.test(pathname.slice(prefix.length));
}

function isPreviewRedisRequest(url: URL, method: string): boolean {
  const kvUrl = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  if (kvUrl) {
    try {
      const endpoint = new URL(kvUrl);
      return url.origin === endpoint.origin && url.pathname === '/' && !url.search && method === 'POST';
    } catch {
      return false;
    }
  }
  return false;
}

function isAllowedStorageRequest(url: URL, method: string, allowV1Artifacts: boolean): boolean {
  if (isPreviewRedisRequest(url, method)) return true;

  if (url.origin === 'https://vercel.com' && url.pathname === '/api/blob/'
    && method === 'PUT' && url.searchParams.size === 1
    && (previewArtifactPath(`/${url.searchParams.get('pathname') ?? ''}`)
      || allowV1Artifacts && previewRetainedReceiptPath(`/${url.searchParams.get('pathname') ?? ''}`))) {
    return true;
  }

  const token = process.env.BLOB_READ_WRITE_TOKEN;
  const storeId = token?.split('_')[3]?.toLowerCase();
  if (storeId && /^[a-z0-9-]+$/.test(storeId)
    && url.hostname === `${storeId}.private.blob.vercel-storage.com`
    && url.protocol === 'https:' && method === 'GET'
    && (previewArtifactPath(url.pathname) || previewRetainedReceiptPath(url.pathname))
    && (url.search === '' || url.search === '?cache=0') && !url.hash && !url.username && !url.password) {
    return true;
  }

  return false;
}

function isAllowedRequest(url: URL, method: string, allowV1Artifacts: boolean): boolean {
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return false;
  return method === 'GET' && isAllowedNBARead(url) || isAllowedStorageRequest(url, method, allowV1Artifacts);
}

function safeNetworkFailure(error: unknown): string {
  const allowed = new Set(['ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND',
    'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT']);
  let current = error;
  for (let depth = 0; current instanceof Error && depth < 5; depth++, current = current.cause) {
    if ('code' in current && typeof current.code === 'string' && allowed.has(current.code)) return current.code;
    if (current.name === 'TimeoutError' || current.name === 'AbortError') return current.name;
  }
  return 'UNKNOWN';
}

class Deepside2PolicyDispatcher extends Dispatcher {
  constructor(private readonly delegate: Dispatcher, private readonly redisDispatcher: Dispatcher | undefined,
    private readonly allowV1Artifacts: boolean) {
    super();
  }

  dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandlers): boolean {
    try {
      if (!options.origin || !isAllowedRequest(new URL(options.path, options.origin), options.method, this.allowV1Artifacts)) {
        throw new Error('DEEPSIDE2_WORKER_NETWORK_POLICY_BLOCKED');
      }
    } catch (error) {
      const failure = error instanceof Error && error.message === 'DEEPSIDE2_WORKER_NETWORK_POLICY_BLOCKED'
        ? error : new Error('DEEPSIDE2_WORKER_NETWORK_POLICY_BLOCKED');
      if (!handler.onError) throw failure;
      handler.onError(failure);
      return false;
    }
    const url = new URL(options.path, options.origin);
    const dispatcher = this.redisDispatcher && isPreviewRedisRequest(url, options.method)
      ? this.redisDispatcher : this.delegate;
    return dispatcher.dispatch(options, handler);
  }

  close(): Promise<void>;
  close(callback: () => void): void;
  close(callback?: () => void): Promise<void> | void {
    return callback ? this.delegate.close(callback) : this.delegate.close();
  }

  destroy(): Promise<void>;
  destroy(error: Error | null): Promise<void>;
  destroy(callback: () => void): void;
  destroy(error: Error | null, callback: () => void): void;
  destroy(errorOrCallback?: Error | null | (() => void), callback?: () => void): Promise<void> | void {
    if (typeof errorOrCallback === 'function') return this.delegate.destroy(errorOrCallback);
    if (callback) return this.delegate.destroy(errorOrCallback ?? null, callback);
    return errorOrCallback === undefined ? this.delegate.destroy() : this.delegate.destroy(errorOrCallback);
  }
}

export function installDeepside2WorkerNetworkPolicy(redisDispatcher?: Dispatcher,
  options?: { allowV1Artifacts?: boolean }): () => void {
  const networkFetch = globalThis.fetch.bind(globalThis);
  const previousDispatcher = getGlobalDispatcher();
  const allowV1Artifacts = options?.allowV1Artifacts === true;
  const policyDispatcher = new Deepside2PolicyDispatcher(previousDispatcher, redisDispatcher, allowV1Artifacts);
  setGlobalDispatcher(policyDispatcher);
  globalThis.fetch = (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init.method ?? (input instanceof Request ? input.method : 'GET');
    if (!isAllowedRequest(url, method, allowV1Artifacts)) {
      return Promise.reject(new Error('DEEPSIDE2_WORKER_NETWORK_POLICY_BLOCKED'));
    }
    return networkFetch(input, init).catch(error => {
      const target = isAllowedNBARead(url) ? 'NBA_PUBLIC_SOURCE'
        : url.hostname === 'vercel.com' || url.hostname.endsWith('.private.blob.vercel-storage.com')
          ? 'PRIVATE_BLOB' : 'PREVIEW_REDIS';
      console.error('[deepside2-worker-network]', new Date().toISOString(), target, safeNetworkFailure(error));
      throw error;
    });
  };
  return () => {
    globalThis.fetch = networkFetch;
    setGlobalDispatcher(previousDispatcher);
  };
}
