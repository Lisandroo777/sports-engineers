import { fetchWithReadRetry } from '../reliability/retry';
import { storageEndpointIdentity } from './identity';
import { isolatedRedisCommand, logicalScanResult, previewStoragePrefix } from './previewNamespace';
import { acquisitionNamespace, ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE } from './acquisitionNamespace';

type RedisCommand = Array<string | number>;

function redisConfig() {
  previewStoragePrefix();
  const source = process.env.KV_REST_API_URL?.trim() || process.env.KV_REST_API_TOKEN?.trim()
    ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
  const url = process.env[`${source}_URL`]?.trim();
  const token = process.env[`${source}_TOKEN`]?.trim();
  if (!url && !token) return null;
  if (!url || !token) throw new Error(`Durable KV configuration invalid: ${source}_URL and ${source}_TOKEN must be configured together.`);
  let endpoint: URL;
  try { endpoint = new URL(url); } catch {
    throw new Error(`Durable KV configuration invalid: ${source}_URL must be an HTTPS REST endpoint.`);
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !/^\/?$/.test(endpoint.pathname)) {
    throw new Error(`Durable KV configuration invalid: ${source}_URL must be an HTTPS REST endpoint without credentials, query, or path.`);
  }
  if (/^Bearer\s/i.test(token) || /[\s"']/.test(token) || token === '[SENSITIVE]') {
    throw new Error(`Durable KV configuration invalid: ${source}_TOKEN must be the raw REST token without quotes or a Bearer prefix.`);
  }
  return { url: endpoint.origin, token, source };
}

const ACQUISITION_PREFIXES = [LEGACY_ACQUISITION_NAMESPACE, ISOLATED_ACQUISITION_NAMESPACE] as const;

function acquisitionKeyPrefix(key: string): string | undefined {
  return ACQUISITION_PREFIXES.find(prefix => key.startsWith(prefix));
}

function sharedAcquisitionRedisConfig() {
  if (process.env.VERCEL_ENV === 'preview' || process.env.VERCEL_ENV === 'production') return redisConfig();
  const url = process.env.DEEPSIDE_SHARED_ACQUISITION_REDIS_URL?.trim();
  const token = process.env.DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN?.trim();
  if (!url && !token) return redisConfig();
  if (!url || !token) throw new Error('Shared acquisition Redis configuration is incomplete.');
  let endpoint: URL;
  try { endpoint = new URL(url); } catch { throw new Error('Shared acquisition Redis endpoint is invalid.'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^\/?$/.test(endpoint.pathname) || /^Bearer\s/i.test(token) || /[\s"']/.test(token)
    || token === '[SENSITIVE]' || token === '[REDACTED]') {
    throw new Error('Shared acquisition Redis configuration is invalid.');
  }
  return { url: endpoint.origin, token, source: 'SHARED_ACQUISITION_REDIS' };
}

function isSharedAcquisitionCommand(command: RedisCommand): boolean {
  if (String(command[0]).toUpperCase() !== 'EVAL') return false;
  const count = Number(command[2]);
  if (!Number.isSafeInteger(count) || count < 1 || command.length < 3 + count) return false;
  const keys = command.slice(3, 3 + count);
  const prefix = typeof keys[0] === 'string' ? acquisitionKeyPrefix(keys[0]) : undefined;
  return Boolean(prefix) && keys.every(key => typeof key === 'string' && key.startsWith(prefix!));
}

export function getSharedAcquisitionLedgerStatus() {
  const config = sharedAcquisitionRedisConfig();
  return { configured: config != null, source: config?.source ?? null,
    identity: config ? storageEndpointIdentity(config.url) : null, namespace: acquisitionNamespace() };
}

export function hasDurableKV() {
  return redisConfig() != null;
}

export function getDurableKVStatus() {
  const config = redisConfig();
  return {
    configured: config != null,
    source: config?.source ?? null,
    identity: config ? storageEndpointIdentity(config.url) : null,
    namespace: previewStoragePrefix(),
    bothFamiliesPresent: Boolean(
      (process.env.KV_REST_API_URL?.trim() || process.env.KV_REST_API_TOKEN?.trim())
      && (process.env.UPSTASH_REDIS_REST_URL?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim()),
    ),
  };
}

export function allowLocalPersistenceFallback() {
  return !hasDurableKV() && process.env.NODE_ENV !== 'production';
}

async function redisCommand<T = unknown>(command: RedisCommand, sharedAcquisitionLedger = false): Promise<T> {
  const config = sharedAcquisitionLedger ? sharedAcquisitionRedisConfig() : redisConfig();
  if (!config) throw new Error('Durable KV is not configured.');
  const prefix = sharedAcquisitionLedger ? '' : previewStoragePrefix();
  const init: RequestInit = {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(isolatedRedisCommand(command, prefix)),
  };
  const isRead = ['GET', 'SCAN', 'PING', 'HGET', 'HGETALL', 'EVAL_RO'].includes(String(command[0]).toUpperCase());
  const response = isRead
    ? await fetchWithReadRetry(config.url, init)
    : await fetch(config.url, { ...init, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Durable KV request failed (${response.status})`);
  const payload = await response.json() as { result?: T; error?: string };
  if (payload.error) throw new Error('Durable KV command failed.');
  return (String(command[0]).toUpperCase() === 'SCAN'
    ? logicalScanResult(payload.result, prefix) : payload.result) as T;
}

/** Runs a Lua script atomically on the shared store; throws when durable KV is not configured. */
export async function kvEval<T = unknown>(script: string, keys: string[], args: Array<string | number>): Promise<T> {
  const command: RedisCommand = ['EVAL', script, keys.length, ...keys, ...args];
  if (keys.some(key => acquisitionKeyPrefix(key)) && !isSharedAcquisitionCommand(command)) {
    throw new Error('Shared acquisition Lua keys must use the dedicated ledger namespace exclusively.');
  }
  return redisCommand<T>(command, isSharedAcquisitionCommand(command));
}

export async function kvEvalAcquisitionMigration<T = unknown>(
  script: string, keys: string[], args: Array<string | number>,
): Promise<T> {
  if (!keys.some(key => key.startsWith(LEGACY_ACQUISITION_NAMESPACE))
    || !keys.some(key => key.startsWith(ISOLATED_ACQUISITION_NAMESPACE))
    || keys.some(key => !acquisitionKeyPrefix(key))) {
    throw new Error('Acquisition migration requires only legacy and isolated ledger keys.');
  }
  return redisCommand<T>(['EVAL', script, keys.length, ...keys, ...args], true);
}

export async function kvEvalReadOnly<T = unknown>(script: string, keys: string[], args: Array<string | number>): Promise<T> {
  if (keys.some(key => acquisitionKeyPrefix(key))) {
    throw new Error('Shared acquisition Lua keys require the dedicated ledger transport.');
  }
  return redisCommand<T>(['EVAL_RO', script, keys.length, ...keys, ...args]);
}

export async function kvSetNx(key: string, value: string, ttlMs: number): Promise<boolean> {
  return (await redisCommand<string | null>(['SET', key, value, 'NX', 'PX', Math.ceil(ttlMs)])) === 'OK';
}

export async function kvGetJson<T>(key: string): Promise<T | null> {
  if (!hasDurableKV()) return null;
  const value = await redisCommand<string | null>(['GET', key]);
  if (value == null) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export async function kvSetJson(key: string, value: unknown, ttlMs?: number): Promise<void> {
  if (!hasDurableKV()) return;
  const serialized = JSON.stringify(value);
  if (ttlMs != null && ttlMs > 0) await redisCommand(['SET', key, serialized, 'PX', Math.ceil(ttlMs)]);
  else await redisCommand(['SET', key, serialized]);
}

export async function kvDel(key: string): Promise<void> {
  if (!hasDurableKV()) return;
  await redisCommand(['DEL', key]);
}

export async function kvDeleteByPrefix(prefix: string): Promise<void> {
  if (!hasDurableKV()) return;
  let cursor = '0';
  do {
    const result = await redisCommand<[string, string[]]>(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 100]);
    cursor = result?.[0] ?? '0';
    const keys = result?.[1] ?? [];
    if (keys.length > 0) await redisCommand(['DEL', ...keys]);
  } while (cursor !== '0');
}

/** Reads a bounded logical key prefix without mutating storage. */
export async function kvScanPrefix(prefix: string, maxKeys = 10_000): Promise<string[]> {
  if (typeof prefix !== 'string' || !/^[a-zA-Z0-9:_{}-]{1,200}$/.test(prefix)) {
    throw new Error('Invalid durable KV scan prefix.');
  }
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1 || maxKeys > 50_000) {
    throw new Error('Invalid durable KV scan limit.');
  }
  if (!hasDurableKV()) throw new Error('Durable KV is not configured.');

  const keys = new Set<string>();
  let cursor = '0';
  do {
    const result = await redisCommand<unknown>(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 100]);
    if (!Array.isArray(result) || result.length !== 2 || typeof result[0] !== 'string'
      || !/^\d+$/.test(result[0]) || !Array.isArray(result[1])
      || !result[1].every(key => typeof key === 'string' && key.startsWith(prefix))) {
      throw new Error('Durable KV scan returned an invalid result.');
    }
    cursor = result[0];
    for (const key of result[1] as string[]) {
      keys.add(key);
      if (keys.size > maxKeys) throw new Error('Durable KV scan limit exceeded.');
    }
  } while (cursor !== '0');
  return [...keys].sort();
}
