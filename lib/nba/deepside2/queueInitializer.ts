import { randomUUID, timingSafeEqual } from 'node:crypto';
import { kvEval, kvScanPrefix, kvSetNx } from '../../storage/kv';
import {
  DEEPSIDE2_EXECUTION_NAMESPACE,
  DEEPSIDE2_WORK_QUEUE_ANCHOR_KEY,
  DEEPSIDE2_WORK_QUEUE_KEY,
  DEEPSIDE2_WORK_QUEUE_METADATA_KEY,
} from './executionStateCore';

const BOOTSTRAP_LOCK_KEY = `${DEEPSIDE2_EXECUTION_NAMESPACE}{deepside2}:work-queue-bootstrap-lock`;
const BOOTSTRAP_LOCK_TTL_MS = 60_000;
const MAX_NAMESPACE_KEYS = 10_000;

const initializeScript = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 'BOOTSTRAP_LOCK_LOST' end
for index = 2, 4 do
  if redis.call('TYPE', KEYS[index]).ok ~= 'none' then return 'QUEUE_NAMESPACE_NOT_EMPTY' end
end
redis.call('SET', KEYS[4], '1')
redis.call('HSET', KEYS[3], 'schemaVersion', '1', 'activeCount', '0')
redis.call('DEL', KEYS[1])
return 'INITIALIZED'
`;

const releaseLockScript = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

export type Deepside2QueueInitializerDependencies = Readonly<{
  setNx: (key: string, value: string, ttlMs: number) => Promise<boolean>;
  scanPrefix: (prefix: string, maxKeys: number) => Promise<string[]>;
  eval: (script: string, keys: string[], args: Array<string | number>) => Promise<unknown>;
}>;

const productionDependencies: Deepside2QueueInitializerDependencies = {
  setNx: kvSetNx,
  scanPrefix: kvScanPrefix,
  eval: kvEval,
};

function assertAuthorized(provided: string | undefined): void {
  const expected = process.env.DEEPSIDE2_QUEUE_INITIALIZATION_TOKEN;
  if (typeof expected !== 'string' || Buffer.byteLength(expected) < 32
    || typeof provided !== 'string' || Buffer.byteLength(provided) !== Buffer.byteLength(expected)
    || !timingSafeEqual(Buffer.from(provided), Buffer.from(expected))) {
    throw new Error('DEEPSIDE2_QUEUE_INITIALIZATION_DENIED');
  }
}

/**
 * One-time operator bootstrap for a proven-empty v2 namespace. Work creation
 * and discovery remain closed until this succeeds; it never resets existing keys.
 */
export async function initializeFreshDeepside2Queue(
  confirmationToken: string | undefined,
  dependencies: Deepside2QueueInitializerDependencies = productionDependencies,
): Promise<void> {
  assertAuthorized(confirmationToken);
  const lockToken = randomUUID();
  if (!await dependencies.setNx(BOOTSTRAP_LOCK_KEY, lockToken, BOOTSTRAP_LOCK_TTL_MS)) {
    throw new Error('DEEPSIDE2_QUEUE_INITIALIZATION_IN_PROGRESS');
  }

  try {
    const keys = await dependencies.scanPrefix(DEEPSIDE2_EXECUTION_NAMESPACE, MAX_NAMESPACE_KEYS);
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string')
      || keys.some(key => key !== BOOTSTRAP_LOCK_KEY)) {
      throw new Error('DEEPSIDE2_QUEUE_NAMESPACE_NOT_EMPTY');
    }

    const result = await dependencies.eval(initializeScript, [
      BOOTSTRAP_LOCK_KEY,
      DEEPSIDE2_WORK_QUEUE_KEY,
      DEEPSIDE2_WORK_QUEUE_METADATA_KEY,
      DEEPSIDE2_WORK_QUEUE_ANCHOR_KEY,
    ], [lockToken]);
    if (result !== 'INITIALIZED') {
      throw new Error(typeof result === 'string' ? result : 'DEEPSIDE2_QUEUE_INITIALIZATION_FAILED');
    }
  } catch (error) {
    try {
      await dependencies.eval(releaseLockScript, [BOOTSTRAP_LOCK_KEY], [lockToken]);
    } catch (releaseError) {
      throw new AggregateError([error, releaseError], 'DEEPSIDE2_QUEUE_INITIALIZATION_CLEANUP_FAILED');
    }
    throw error;
  }
}

export const deepside2QueueBootstrapKeys = Object.freeze({
  lock: BOOTSTRAP_LOCK_KEY,
  queue: DEEPSIDE2_WORK_QUEUE_KEY,
  metadata: DEEPSIDE2_WORK_QUEUE_METADATA_KEY,
  anchor: DEEPSIDE2_WORK_QUEUE_ANCHOR_KEY,
});
