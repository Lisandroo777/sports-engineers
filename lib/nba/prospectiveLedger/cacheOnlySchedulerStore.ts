import { kvEval, kvGetJson } from '../../storage/kv';
import type { CacheOnlySchedulerOutcome, CacheOnlySchedulerStore } from './cacheOnlyScheduler';

const prefix = 'nba-cache-only-scheduler:v1:';
const keyFor = (key: string) => {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid cache-only reservation key.');
  return `${prefix}${key}`;
};
const reserveScript = "return redis.call('SET', KEYS[1], ARGV[1], 'NX') or ''";
const outcomeScript = "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2]) return 1";

function validOutcome(value: unknown): value is CacheOnlySchedulerOutcome {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as CacheOnlySchedulerOutcome;
  return ['SCHEDULE_CHANGED', 'WINDOW_CLOSED', 'CAPTURE_FAILED', 'COMPLETED', 'FORWARD_REVIEW_REQUIRED'].includes(row.status)
    && !!row.counts && ['evaluated', 'captured', 'duplicates', 'rejected'].every(key => {
      const number = row.counts[key as keyof typeof row.counts];
      return Number.isSafeInteger(number) && number >= 0;
    });
}

export const cacheOnlySchedulerStore: CacheOnlySchedulerStore = {
  async read(key) {
    const value = await kvGetJson<unknown>(keyFor(key));
    if (value === null || value === 'RESERVED' || validOutcome(value)) return value;
    throw new Error('Invalid cache-only reservation state.');
  },
  async reserveOnce(key) {
    return await kvEval<string>(reserveScript, [keyFor(key)], [JSON.stringify('RESERVED')]) === 'OK';
  },
  async saveOutcome(key, outcome) {
    if (!validOutcome(outcome)) throw new Error('Invalid cache-only outcome.');
    const saved = await kvEval<number>(outcomeScript, [keyFor(key)], [JSON.stringify('RESERVED'), JSON.stringify(outcome)]);
    if (saved !== 1) throw new Error('Cache-only reservation not active.');
  },
};