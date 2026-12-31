import { createHash } from 'node:crypto';
import { acquisitionNamespace, ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE } from '../../storage/acquisitionNamespace';
import { getSharedAcquisitionLedgerStatus, kvEvalAcquisitionMigration } from '../../storage/kv';

export const INITIALIZE_ISOLATED_LEDGER_SCRIPT = `
local function number(key, field, fallback)
  local value = redis.call('HGET', key, field)
  if not value then return fallback end
  if not string.match(value, '^%d+$') or #value > 15 then return nil end
  return tonumber(value)
end
local now = tonumber(redis.call('TIME')[1])
local observed = tonumber(ARGV[2])
if not observed or observed > now or now - observed > 300 then return 'BALANCE_STALE' end
if now < tonumber(ARGV[4]) or now >= tonumber(ARGV[4]) + 86400 then return 'DAY_CHANGED' end
if redis.call('HGET', KEYS[2], 'initialized') ~= '1' then return 'LEGACY_MONTH_UNINITIALIZED' end
local accountPending = number(KEYS[1], 'pending', 0)
local monthPending = number(KEYS[2], 'pending', 0)
local monthSpent = number(KEYS[2], 'spent', nil)
local daySpent = number(KEYS[3], 'spent', 0)
local dayActual = number(KEYS[3], 'actual', 0)
if not accountPending or not monthPending or not monthSpent or not daySpent or not dayActual then return 'LEGACY_INVALID' end
if accountPending ~= 0 or monthPending ~= 0 then return 'LEGACY_PENDING' end
for i = 7, #KEYS do
  local pending = number(KEYS[i], 'pending', 0)
  local unknown = number(KEYS[i], 'unknown', 0)
  if not pending or not unknown then return 'LEGACY_INVALID' end
  if pending ~= 0 or unknown ~= 0 then return 'LEGACY_PENDING' end
end
local oldIdentity = redis.call('HGET', KEYS[1], 'providerIdentity')
if not oldIdentity or oldIdentity == ARGV[3] or not string.match(oldIdentity, '^%x+$') or #oldIdentity ~= 64 then
  return 'LEGACY_IDENTITY_INVALID'
end
if redis.call('EXISTS', KEYS[4]) ~= 0 then return 'ALREADY_INITIALIZED' end
local cursor = '0'
local iterations = 0
repeat
  local page = redis.call('SCAN', cursor, 'MATCH', ARGV[5] .. '*', 'COUNT', 1000)
  if #page[2] ~= 0 then return 'ISOLATED_NOT_EMPTY' end
  cursor = page[1]
  iterations = iterations + 1
  if iterations > 10000 then return 'SCAN_LIMIT' end
until cursor == '0'
redis.call('HSET', KEYS[4], 'remaining', ARGV[1], 'observed', ARGV[2], 'pending', '0',
  'providerIdentity', ARGV[3], 'migrationVersion', '1', 'legacyMonthSpent', monthSpent,
  'legacyDaySpent', daySpent, 'legacyDayActual', dayActual, 'legacyProviderIdentity', oldIdentity,
  'migrationAt', now)
redis.call('HSET', KEYS[5], 'spent', monthSpent, 'pending', '0', 'initialized', '1')
redis.call('HSET', KEYS[6], 'spent', daySpent, 'actual', dayActual, 'pending', '0', 'unknown', '0')
return 'INITIALIZED'`;

export async function observeIsolatedProviderBalance(): Promise<{ balance: number; observedAt: string }> {
  const key = process.env.THE_ODDS_API_KEY?.trim();
  if (!key || !/^[a-zA-Z0-9_-]{16,256}$/.test(key)) throw new Error('ISOLATED_CREDENTIAL_UNAVAILABLE');
  const url = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
  url.searchParams.set('apiKey', key);
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  const remaining = response.headers.get('x-requests-remaining');
  if (!response.ok || response.redirected || response.headers.get('x-requests-last') !== '0'
    || !remaining || !/^\d+$/.test(remaining) || !Number.isSafeInteger(Number(remaining))) {
    throw new Error('ISOLATED_BALANCE_UNVERIFIED');
  }
  const events: unknown = await response.json();
  if (!Array.isArray(events)) throw new Error('ISOLATED_BALANCE_UNVERIFIED');
  return { balance: Number(remaining), observedAt: new Date().toISOString() };
}

export async function initializeIsolatedAcquisitionLedger(): Promise<{ balance: number; observedAt: string }> {
  if (acquisitionNamespace() !== ISOLATED_ACQUISITION_NAMESPACE) throw new Error('ISOLATED_LEDGER_NOT_SELECTED');
  const key = process.env.THE_ODDS_API_KEY?.trim();
  if (!key || !/^[a-zA-Z0-9_-]{16,256}$/.test(key)) throw new Error('ISOLATED_CREDENTIAL_UNAVAILABLE');
  const storage = getSharedAcquisitionLedgerStatus();
  const expectedEndpoint = process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256;
  if (!storage.configured || !/^[a-f0-9]{64}$/.test(expectedEndpoint ?? '')
    || storage.identity?.endpointSHA256 !== expectedEndpoint
    || process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE !== ISOLATED_ACQUISITION_NAMESPACE) {
    throw new Error('ISOLATED_LEDGER_STORAGE_UNVERIFIED');
  }
  const observation = await observeIsolatedProviderBalance();
  const observed = Math.floor(Date.parse(observation.observedAt) / 1000);
  const date = new Date(observed * 1000);
  const day = date.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000;
  const identity = createHash('sha256').update(`deepside-odds-provider-credential-v1:${key}`).digest('hex');
  const days = Array.from({ length: date.getUTCDate() }, (_, index) =>
    `${LEGACY_ACQUISITION_NAMESPACE}day:${month}-${String(index + 1).padStart(2, '0')}`);
  const result = await kvEvalAcquisitionMigration<string>(INITIALIZE_ISOLATED_LEDGER_SCRIPT, [
    `${LEGACY_ACQUISITION_NAMESPACE}account`, `${LEGACY_ACQUISITION_NAMESPACE}month:${month}`,
    `${LEGACY_ACQUISITION_NAMESPACE}day:${day}`, `${ISOLATED_ACQUISITION_NAMESPACE}account`,
    `${ISOLATED_ACQUISITION_NAMESPACE}month:${month}`, `${ISOLATED_ACQUISITION_NAMESPACE}day:${day}`, ...days,
  ], [observation.balance, observed, identity, start, ISOLATED_ACQUISITION_NAMESPACE]);
  if (result !== 'INITIALIZED') throw new Error(`ISOLATED_LEDGER_${result}`);
  return { balance: observation.balance, observedAt: new Date(observed * 1000).toISOString() };
}
