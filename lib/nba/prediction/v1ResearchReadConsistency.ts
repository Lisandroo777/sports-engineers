import { AsyncLocalStorage } from 'node:async_hooks';
import { isValidSlateDate } from '../../dateModel';
import { withCachedOddsOnly } from '../../odds/client';
import { getSharedAcquisitionLedgerStatus, kvEval, kvEvalAcquisitionMigration } from '../../storage/kv';
import { ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE,
  LEGACY_ACQUISITION_RETIRED_IDENTITY } from '../../storage/acquisitionNamespace';
import { assertV1AcquisitionConsistencyProven } from './v1AcquisitionConsistencyGate';
import { v1AcquisitionDateKey } from './v1AcquisitionRecovery';

type ReadScope = { date: string; active: boolean };
const readScope = new AsyncLocalStorage<ReadScope>();
const readFence = `-- nba-v1-research-read-fence
if redis.call('TYPE', KEYS[1]).ok ~= 'string' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('GET', KEYS[1]) ~= ARGV[1]
  or redis.call('TYPE', KEYS[2]).ok ~= 'hash' or redis.call('PTTL', KEYS[2]) ~= -1
  or redis.call('TYPE', KEYS[3]).ok ~= 'hash' or redis.call('PTTL', KEYS[3]) ~= -1
  or redis.call('HGET', KEYS[3], 'migrationVersion') ~= '1'
  or (redis.call('HGET', KEYS[2], 'pending') or '0') ~= '0' then return 'INVALID' end
local old = redis.call('HGET', KEYS[2], 'providerIdentity')
local current = redis.call('HGET', KEYS[3], 'providerIdentity')
if not old or #old ~= 64 or not string.match(old, '^[a-f0-9]+$')
  or not current or #current ~= 64 or not string.match(current, '^[a-f0-9]+$')
  or old == current or redis.call('HGET', KEYS[3], 'legacyProviderIdentity') ~= old then return 'INVALID' end
return 'VERIFIED'`;
const readIndex = `-- nba-v1-research-read-index
local kind = redis.call('TYPE', KEYS[1]).ok
if kind == 'none' then return {} end
if kind ~= 'set' or redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('SCARD', KEYS[1]) > 10000 then
  return redis.error_reply('V1_ACQUISITION_INDEX_INVALID')
end
return redis.call('SMEMBERS', KEYS[1])`;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function verifyFence() {
  if (process.env.VERCEL !== '1' || process.env.VERCEL_ENV !== 'preview'
    || process.env.DEEPSIDE2_ACQUISITION_LEDGER !== 'isolated-v1') {
    throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  }
  const ledger = getSharedAcquisitionLedgerStatus();
  if (!ledger.configured || ledger.namespace !== ISOLATED_ACQUISITION_NAMESPACE
    || !/^[a-f0-9]{64}$/.test(process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256 ?? '')
    || ledger.identity?.endpointSHA256 !== process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256
    || process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE !== ISOLATED_ACQUISITION_NAMESPACE) {
    throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  }
  const result = await kvEvalAcquisitionMigration(readFence, [
    `${LEGACY_ACQUISITION_NAMESPACE}account`, `${LEGACY_ACQUISITION_NAMESPACE}account:retired:v1`,
    `${ISOLATED_ACQUISITION_NAMESPACE}account`,
  ], [LEGACY_ACQUISITION_RETIRED_IDENTITY]);
  if (result !== 'VERIFIED') throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
}

async function indexSnapshot(date: string): Promise<string> {
  const rows = await kvEval<unknown>(readIndex, [v1AcquisitionDateKey(date)], []);
  if (!Array.isArray(rows) || rows.some(row => typeof row !== 'string' || !uuid.test(row))
    || new Set(rows).size !== rows.length || rows.length > 10000) {
    throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  }
  return JSON.stringify(rows.sort());
}

export async function withV1ResearchReadConsistency<T>(date: string, operation: () => Promise<T>): Promise<T> {
  if (!isValidSlateDate(date)) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  const enclosing = readScope.getStore();
  if (enclosing) {
    if (!enclosing.active || enclosing.date !== date) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
    return withCachedOddsOnly(operation);
  }
  let coordinator = false;
  try {
    assertV1AcquisitionConsistencyProven();
    coordinator = true;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_ACQUISITION_CONSISTENCY_UNPROVEN') throw error;
  }
  if (coordinator) return withCachedOddsOnly(operation);
  await verifyFence();
  const before = await indexSnapshot(date);
  const scope: ReadScope = { date, active: true };
  return readScope.run(scope, () => withCachedOddsOnly(async () => {
    try {
      const result = await operation();
      await verifyFence();
      if (await indexSnapshot(date) !== before) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
      return result;
    } finally {
      scope.active = false;
    }
  }));
}
