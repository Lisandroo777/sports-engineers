import { ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE,
  LEGACY_ACQUISITION_RETIRED_IDENTITY, acquisitionNamespace } from '../../storage/acquisitionNamespace';
import { getSharedAcquisitionLedgerStatus, kvEval, kvEvalAcquisitionMigration } from '../../storage/kv';

export const RETIRE_LEGACY_ACQUISITION_SCRIPT = `
local function number(key, field, fallback)
  local value = redis.call('HGET', key, field)
  if not value then return fallback end
  if not string.match(value, '^%d+$') or #value > 15 then return nil end
  return tonumber(value)
end
local function hex(value, length)
  return type(value) == 'string' and #value == length and string.match(value, '^[a-f0-9]+$') ~= nil
end
local function uuid(value)
  if type(value) ~= 'string' or #value ~= 36
    or string.sub(value, 9, 9) ~= '-' or string.sub(value, 14, 14) ~= '-'
    or string.sub(value, 19, 19) ~= '-' or string.sub(value, 24, 24) ~= '-' then return false end
  local compact = string.gsub(value, '-', '')
  return hex(compact, 32)
end
local function settledBinding(key, prefix)
  if redis.call('TYPE', key).ok ~= 'string' or redis.call('PTTL', key) ~= -1 then return false end
  local raw = redis.call('GET', key)
  local ok, binding = pcall(cjson.decode, raw)
  if not ok or type(binding) ~= 'table' or binding.version ~= 1
    or not uuid(binding.runId) or not uuid(binding.reservationId)
    or not hex(binding.planHash, 64) or not hex(binding.eventId, 32) or not hex(binding.pathHash, 64)
    or key ~= prefix .. 'reservation:' .. binding.reservationId .. ':v1-binding'
    or redis.call('EXISTS', prefix .. 'reservation:' .. binding.reservationId) ~= 0 then return false end
  local run = prefix .. 'v1:run:' .. binding.runId
  local settlementKey = prefix .. 'v1:settlement:' .. binding.runId
  if redis.call('TYPE', run).ok ~= 'string' or redis.call('PTTL', run) ~= -1
    or redis.call('GET', run) ~= raw or redis.call('TYPE', settlementKey).ok ~= 'string'
    or redis.call('PTTL', settlementKey) ~= -1 then return false end
  local decoded, settlement = pcall(cjson.decode, redis.call('GET', settlementKey))
  return decoded and type(settlement) == 'table' and settlement.version == 1
    and settlement.runId == binding.runId and settlement.reservationId == binding.reservationId
    and settlement.planHash == binding.planHash and settlement.eventId == binding.eventId
    and settlement.pathHash == binding.pathHash and hex(settlement.receiptKey, 64)
    and type(settlement.cost) == 'number' and settlement.cost >= 0
    and settlement.cost <= 9007199254740991 and settlement.cost == math.floor(settlement.cost)
end
if redis.call('TYPE', KEYS[2]).ok ~= 'hash' or redis.call('PTTL', KEYS[2]) ~= -1 then return 'ACCOUNT_INVALID' end
local oldIdentity = redis.call('HGET', KEYS[2], 'legacyProviderIdentity')
local newIdentity = redis.call('HGET', KEYS[2], 'providerIdentity')
if redis.call('HGET', KEYS[2], 'migrationVersion') ~= '1'
  or redis.call('HGET', KEYS[2], 'migrationAt') ~= ARGV[1]
  or not oldIdentity or not string.match(oldIdentity, '^[a-f0-9]+$') or #oldIdentity ~= 64
  or not newIdentity or not string.match(newIdentity, '^[a-f0-9]+$') or #newIdentity ~= 64
  or oldIdentity == newIdentity then return 'MIGRATION_INVALID' end
local accountType = redis.call('TYPE', KEYS[1]).ok
if accountType == 'string' then
  if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('GET', KEYS[1]) ~= ARGV[4]
    or redis.call('TYPE', KEYS[5]).ok ~= 'hash' or redis.call('PTTL', KEYS[5]) ~= -1
    or redis.call('HGET', KEYS[5], 'providerIdentity') ~= oldIdentity then return 'FENCE_INVALID' end
  return 'ALREADY_RETIRED'
end
if accountType ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('HGET', KEYS[1], 'providerIdentity') ~= oldIdentity then return 'LEGACY_IDENTITY_CHANGED' end
if redis.call('EXISTS', KEYS[5]) ~= 0 and
  (redis.call('PTTL', KEYS[5]) ~= -1 or redis.call('DUMP', KEYS[5]) ~= redis.call('DUMP', KEYS[1])) then
  return 'FENCE_INVALID'
end
local legacyPending = number(KEYS[1], 'pending', 0)
local isolatedPending = number(KEYS[2], 'pending', 0)
local oldDaySpent = number(KEYS[2], 'legacyDaySpent', nil)
local oldDayActual = number(KEYS[2], 'legacyDayActual', nil)
local oldMonthSpent = number(KEYS[2], 'legacyMonthSpent', nil)
if not legacyPending or not isolatedPending or not oldDaySpent or not oldDayActual or not oldMonthSpent then return 'ACCOUNT_INVALID' end
if legacyPending ~= 0 or isolatedPending ~= 0 then return 'PENDING' end
local pages, examined = 0, 0
for _, prefix in ipairs({ARGV[5], ARGV[6]}) do
  for _, family in ipairs({'day:', 'month:', 'reservation:', 'local-scope:', 'v1:test-authorization:'}) do
    local cursor = '0'
    repeat
      local page = redis.call('SCAN', cursor, 'MATCH', prefix .. family .. '*', 'COUNT', 500)
      pages = pages + 1
      if pages > 10000 then return 'SCAN_LIMIT' end
      for _, key in ipairs(page[2]) do
        examined = examined + 1
        if examined > 50000 then return 'SCAN_LIMIT' end
        if family == 'reservation:' then
          if not settledBinding(key, prefix) then return 'PENDING' end
        elseif redis.call('TYPE', key).ok ~= 'hash' or redis.call('PTTL', key) ~= -1 then
          return 'ACCOUNT_INVALID'
        elseif family == 'local-scope:' then
          if redis.call('HEXISTS', key, 'pending') ~= 0 then return 'PENDING' end
        elseif family == 'v1:test-authorization:' then
          local pending = number(key, 'pending', 0)
          local requestPending = number(key, 'requestPending', 0)
          local uncertain = number(key, 'uncertain', 0)
          if not pending or not requestPending or not uncertain
            or pending ~= 0 or requestPending ~= 0 or uncertain ~= 0 then return 'PENDING' end
        elseif family == 'day:' then
          local pending = number(key, 'pending', 0)
          local unknown = number(key, 'unknown', 0)
          local spent = number(key, 'spent', 0)
          local actual = number(key, 'actual', 0)
          local date = string.sub(key, #prefix + #family + 1)
          if not pending or not unknown or not spent or not actual
            or not string.match(date, '^%d%d%d%d%-%d%d%-%d%d$') then return 'ACCOUNT_INVALID' end
          if pending ~= 0 or unknown ~= 0 then return 'PENDING' end
          if prefix == ARGV[5] and ((date == ARGV[2] and (spent ~= oldDaySpent or actual ~= oldDayActual))
            or (date > ARGV[2] and spent ~= 0)) then return 'LEGACY_CHANGED' end
        else
          local pending = number(key, 'pending', 0)
          local spent = number(key, 'spent', 0)
          local month = string.sub(key, #prefix + #family + 1)
          if not pending or not spent or not string.match(month, '^%d%d%d%d%-%d%d$') then return 'ACCOUNT_INVALID' end
          if pending ~= 0 then return 'PENDING' end
          if prefix == ARGV[5] and ((month == ARGV[3] and
            (spent ~= oldMonthSpent or redis.call('HGET', key, 'initialized') ~= '1'))
            or (month > ARGV[3] and spent ~= 0)) then return 'LEGACY_CHANGED' end
        end
      end
      cursor = page[1]
    until cursor == '0'
  end
end
if redis.call('HGET', KEYS[3], 'initialized') ~= '1'
  or number(KEYS[3], 'spent', nil) ~= oldMonthSpent
  or number(KEYS[4], 'spent', 0) ~= oldDaySpent
  or number(KEYS[4], 'actual', 0) ~= oldDayActual then return 'LEGACY_CHANGED' end
if redis.call('EXISTS', KEYS[5]) == 0 and redis.call('COPY', KEYS[1], KEYS[5]) ~= 1 then return 'FENCE_INVALID' end
redis.call('SET', KEYS[6], ARGV[4], 'NX')
if redis.call('GET', KEYS[6]) ~= ARGV[4] or redis.call('PTTL', KEYS[6]) ~= -1 then return 'FENCE_INVALID' end
redis.call('RENAME', KEYS[6], KEYS[1])
return 'RETIRED'`;

/** Explicit administrative action; never invoked by research or acquisition workers. */
export async function retireLegacyAcquisitionAuthority(): Promise<'RETIRED' | 'ALREADY_RETIRED'> {
  const storage = getSharedAcquisitionLedgerStatus();
  if (acquisitionNamespace() !== ISOLATED_ACQUISITION_NAMESPACE || !storage.configured
    || !/^[a-f0-9]{64}$/.test(process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256 ?? '')
    || storage.identity?.endpointSHA256 !== process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256
    || process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE !== ISOLATED_ACQUISITION_NAMESPACE) {
    throw new Error('ACQUISITION_FENCE_STORAGE_UNVERIFIED');
  }
  const isolatedAccount = `${ISOLATED_ACQUISITION_NAMESPACE}account`;
  const migrated = await kvEval<string | null>(`return redis.call('HGET', KEYS[1], 'migrationAt')`, [isolatedAccount], []);
  if (!migrated || !/^\d{1,15}$/.test(migrated)) throw new Error('ACQUISITION_FENCE_MIGRATION_INVALID');
  const date = new Date(Number(migrated) * 1000);
  if (!Number.isFinite(date.getTime()) || date.getTime() > Date.now()) throw new Error('ACQUISITION_FENCE_MIGRATION_INVALID');
  const day = date.toISOString().slice(0, 10);
  const month = day.slice(0, 7);
  const result = await kvEvalAcquisitionMigration<string>(RETIRE_LEGACY_ACQUISITION_SCRIPT, [
    `${LEGACY_ACQUISITION_NAMESPACE}account`, isolatedAccount,
    `${LEGACY_ACQUISITION_NAMESPACE}month:${month}`, `${LEGACY_ACQUISITION_NAMESPACE}day:${day}`,
    `${LEGACY_ACQUISITION_NAMESPACE}account:retired:v1`, `${LEGACY_ACQUISITION_NAMESPACE}account:fence-staging:v1`,
  ], [migrated, day, month, LEGACY_ACQUISITION_RETIRED_IDENTITY,
    LEGACY_ACQUISITION_NAMESPACE, ISOLATED_ACQUISITION_NAMESPACE]);
  if (result !== 'RETIRED' && result !== 'ALREADY_RETIRED') throw new Error(`ACQUISITION_FENCE_${result}`);
  return result;
}
