import { createHash, randomUUID } from 'node:crypto';
import { getSharedAcquisitionLedgerStatus, hasDurableKV, kvEval, kvEvalAcquisitionMigration } from '../storage/kv';
import { getIsolatedSyntheticCreditLimit } from '../nba/isolatedSyntheticBudget.ts';
import { getNBAFullSlateApprovalCreditCap, NBA_DAILY_PROVIDER_CREDIT_LIMIT } from '../nba/fullSlateScope.ts';
import { acquisitionNamespace, ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_RETIRED_IDENTITY,
  type AcquisitionNamespace } from '../storage/acquisitionNamespace';

export { NBA_DAILY_PROVIDER_CREDIT_LIMIT };
export const AUTO_REFRESH_LIMITS = Object.freeze({ perSearchCredits: 50, dailyCredits: 300, monthlyCredits: 9300, minProviderRemaining: 2000 });
export const NBA_SEARCH_CREDIT_LIMIT = 70;
export const NBA_CANARY_CREDIT_LIMIT = 70;
export function getOddsRefreshLimits(sport?: 'nba') {
  const bounded = (name: string, fallback: number, minimum: number, maximum: number) => {
    const raw = process.env[name];
    if (raw == null || raw === '') return fallback;
    if (!/^\d+$/.test(raw)) throw new Error(`Invalid ${name}; paid refresh is blocked.`);
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw new Error(`Invalid ${name}; paid refresh is blocked.`);
    return value;
  };
  const standardDailyCredits = bounded('ODDS_REFRESH_MAX_DAILY_CREDITS', AUTO_REFRESH_LIMITS.dailyCredits, 1, NBA_DAILY_PROVIDER_CREDIT_LIMIT);
  const nbaDailyCredits = sport === 'nba' ? NBA_DAILY_PROVIDER_CREDIT_LIMIT : standardDailyCredits;
  return Object.freeze({
    perSearchCredits: sport === 'nba' ? bounded('ODDS_REFRESH_MAX_NBA_SEARCH_CREDITS', 70, 1, NBA_SEARCH_CREDIT_LIMIT)
      : bounded('ODDS_REFRESH_MAX_SEARCH_CREDITS', 50, 1, AUTO_REFRESH_LIMITS.perSearchCredits),
    dailyCredits: getIsolatedSyntheticCreditLimit() ?? nbaDailyCredits,
    monthlyCredits: bounded('ODDS_REFRESH_MAX_MONTHLY_CREDITS', AUTO_REFRESH_LIMITS.monthlyCredits, 1, AUTO_REFRESH_LIMITS.monthlyCredits),
    minProviderRemaining: bounded('ODDS_REFRESH_MIN_REMAINING', 2000, AUTO_REFRESH_LIMITS.minProviderRemaining, Number.MAX_SAFE_INTEGER),
    requestsPerMinute: bounded('ODDS_REFRESH_MAX_REQUESTS_PER_MINUTE', 10, 1, 10),
  });
}
const PREFIX = acquisitionNamespace();
const ACCOUNT = `${PREFIX}account`;
export class AutoRefreshLedgerError extends Error {
  constructor(readonly reason: LedgerBlockReason) {
    super(`Automatic odds refresh blocked (${reason}).`);
  }
}
export function isAutomaticOddsRefreshEnabled(sport?: 'nba') {
  return process.env.ODDS_AUTO_REFRESH === 'true' && (sport !== 'nba' || process.env.NBA_ODDS_AUTO_REFRESH === 'true');
}
export function dailyLedgerKey(now = new Date()) { return `${PREFIX}day:${now.toISOString().slice(0, 10)}`; }
export function monthlyLedgerKey(now = new Date()) { return `${PREFIX}month:${now.toISOString().slice(0, 7)}`; }
function currentMonthDailyKeys(now = new Date(), namespace: AcquisitionNamespace = PREFIX) {
  const [year, month, day] = now.toISOString().slice(0, 10).split('-').map(Number);
  return Array.from({ length: day }, (_, index) =>
    `${namespace}day:${new Date(Date.UTC(year, month - 1, index + 1)).toISOString().slice(0, 10)}`);
}
export type LedgerBlockReason = 'DAILY_CAP' | 'MONTHLY_CAP' | 'CANARY_CAP' | 'RESERVE' | 'REMAINING_UNKNOWN' | 'STORAGE_UNAVAILABLE' | 'RATE_LIMIT' | 'LOCAL_SCOPE' | 'NBA_EVENT_CLAIMED' | 'CROSS_PATH_LEDGER_UNVERIFIED' | 'PROVIDER_ACCOUNT_UNVERIFIED' | 'V1_CONFLICT';

export function oddsProviderCredentialIdentity() {
  const key = process.env.THE_ODDS_API_KEY?.trim();
  return key && /^[a-zA-Z0-9_-]{8,256}$/.test(key)
    ? createHash('sha256').update(`deepside-odds-provider-credential-v1:${key}`).digest('hex') : null;
}

export const NBA_HISTORICAL_ACQUISITION_QUARANTINE = Object.freeze([
  '3167a4072c65c9314c71d0fe49be8e28', '42f48a4769eab3d1472d76aac0fd0fa7',
  '6bfadbd22ed8a054cf82ec1b12b78243', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'a5d2d9c68b7446860de658aa4bc33c5b',
]);

export const RESERVE_SCRIPT = `
local bound = ARGV[16] == '1'
local eventExclusive = ARGV[18] == '1'
local testAuthorization = ARGV[28] == '1'
local testAuthorizationKeyIndex = tonumber(ARGV[33] or '0')
local runKey = KEYS[9 + tonumber(ARGV[15])]
local bindingKey = KEYS[10 + tonumber(ARGV[15])]
local settlementKey = KEYS[11 + tonumber(ARGV[15])]
local providerIdentity = ARGV[19] or ''
local legacyAccountIndex = tonumber(ARGV[36] or '0')
if legacyAccountIndex > 0 then
  local legacy = KEYS[legacyAccountIndex]
  local archiveIndex = tonumber(ARGV[40] or '0')
  if archiveIndex < 1 or redis.call('TYPE', legacy).ok ~= 'string'
    or redis.call('TYPE', KEYS[archiveIndex]).ok ~= 'hash' then return 'CROSS_PATH_LEDGER_UNVERIFIED' end
  local archive = KEYS[archiveIndex]
  local legacyIdentity = redis.call('HGET', archive, 'providerIdentity')
  if redis.call('PTTL', legacy) ~= -1 or redis.call('PTTL', archive) ~= -1 or redis.call('PTTL', KEYS[2]) ~= -1
    or redis.call('GET', legacy) ~= '${LEGACY_ACQUISITION_RETIRED_IDENTITY}'
    or not legacyIdentity or #legacyIdentity ~= 64 or not string.match(legacyIdentity, '^[a-f0-9]+$')
    or legacyIdentity ~= redis.call('HGET', KEYS[2], 'legacyProviderIdentity')
    or redis.call('HGET', KEYS[2], 'migrationVersion') ~= '1'
    or (redis.call('HGET', archive, 'pending') or '0') ~= '0' then return 'CROSS_PATH_LEDGER_UNVERIFIED' end
  for index = 37, 39 do
    local keyIndex = tonumber(ARGV[index] or '0')
    if keyIndex > 0 and redis.call('EXISTS', KEYS[keyIndex]) ~= 0 then
      return index == 37 and 'NBA_EVENT_CLAIMED' or 'LOCAL_SCOPE'
    end
  end
  if not bound or not eventExclusive or ARGV[6] ~= '1' or not testAuthorization then return 'LOCAL_SCOPE' end
end
local storedProviderIdentity = redis.call('HGET', KEYS[2], 'providerIdentity')
if providerIdentity ~= '' and storedProviderIdentity ~= providerIdentity then return 'PROVIDER_ACCOUNT_UNVERIFIED' end
if storedProviderIdentity and storedProviderIdentity ~= providerIdentity then return 'PROVIDER_ACCOUNT_UNVERIFIED' end
if bound then
  local existing = redis.call('GET', runKey)
  if existing then
    if existing ~= ARGV[17] or redis.call('PTTL', runKey) ~= -1
      or redis.call('GET', bindingKey) ~= existing or redis.call('PTTL', bindingKey) ~= -1 then return 'V1_CONFLICT' end
    if redis.call('EXISTS', settlementKey) == 1 then
      if redis.call('PTTL', settlementKey) ~= -1 or redis.call('EXISTS', KEYS[3]) ~= 0 then return 'V1_CONFLICT' end
    elseif redis.call('GET', KEYS[3]) ~= ARGV[1] or redis.call('PTTL', KEYS[3]) ~= -1 then return 'V1_CONFLICT' end
    return 'EXISTING'
  end
  if redis.call('EXISTS', bindingKey, settlementKey, KEYS[3]) ~= 0 then return 'V1_CONFLICT' end
  local hashes = {{KEYS[1], {'spent'}}, {KEYS[2], {'remaining', 'observed', 'pending', 'rateWindow', 'rateCount'}},
    {KEYS[4], {'spent', 'pending'}}, {KEYS[7], {'spent', 'pending'}}}
  if ARGV[6] == '1' then table.insert(hashes, {KEYS[6], {'reserved', 'requests'}}) end
  if testAuthorization then
    if testAuthorizationKeyIndex < 1 or not bound then return 'LOCAL_SCOPE' end
    table.insert(hashes, {KEYS[testAuthorizationKeyIndex], {'spent', 'pending', 'requests', 'requestPending'}})
  end
  for index = 9, 8 + tonumber(ARGV[15]) do table.insert(hashes, {KEYS[index], {'spent', 'pending'}}) end
  for _, entry in ipairs(hashes) do
    local kind = redis.call('TYPE', entry[1]).ok
    if kind ~= 'none' and kind ~= 'hash' then return 'V1_CONFLICT' end
    for _, field in ipairs(entry[2]) do
      local raw = redis.call('HGET', entry[1], field)
      if raw and ((raw ~= '0' and not string.match(raw, '^[1-9]%d*$')) or #raw > 16 or tonumber(raw) > 9007199254730000) then return 'V1_CONFLICT' end
    end
  end
  if redis.call('HGET', KEYS[7], 'initialized') ~= '1' then
    local historicalSpent = 0
    local historicalPending = 0
    for index = 9, 8 + tonumber(ARGV[15]) do
      historicalSpent = historicalSpent + tonumber(redis.call('HGET', KEYS[index], 'spent') or '0')
      historicalPending = historicalPending + tonumber(redis.call('HGET', KEYS[index], 'pending') or '0')
      if historicalSpent > 9007199254730000 or historicalPending > 9007199254730000 then return 'V1_CONFLICT' end
    end
  end
  if ARGV[6] == '1' and ARGV[12] ~= '' then
    local kind = redis.call('TYPE', KEYS[8]).ok
    if kind ~= 'none' and kind ~= 'string' then return 'V1_CONFLICT' end
  end
  if testAuthorization then
    local authKey = KEYS[testAuthorizationKeyIndex]
    local authType = redis.call('TYPE', authKey).ok
    if authType ~= 'none' and (authType ~= 'hash' or redis.call('PTTL', authKey) ~= -1) then return 'LOCAL_SCOPE' end
    if authType == 'hash' and (redis.call('HGET', authKey, 'authorizationId') ~= ARGV[29]
      or redis.call('HGET', authKey, 'maxCredits') ~= ARGV[30]
      or redis.call('HGET', authKey, 'maxRequests') ~= ARGV[31]
      or redis.call('HGET', authKey, 'approvedBy') ~= ARGV[32]
      or redis.call('HGET', authKey, 'issuedAt') ~= ARGV[34]
      or redis.call('HGET', authKey, 'expiresAt') ~= ARGV[35]) then return 'LOCAL_SCOPE' end
  end
end
local remaining = tonumber(redis.call('HGET', KEYS[2], 'remaining'))
local observed = tonumber(redis.call('HGET', KEYS[2], 'observed') or '0')
local now = tonumber(redis.call('TIME')[1])
if not remaining or now - observed > 300 then return 'REMAINING_UNKNOWN' end
local spent = tonumber(redis.call('HGET', KEYS[1], 'spent') or '0')
local pending = tonumber(redis.call('HGET', KEYS[2], 'pending') or '0')
local cost = tonumber(ARGV[1])
local dailyLimit = tonumber(ARGV[2])
if tonumber(ARGV[10]) > 0 then dailyLimit = math.min(dailyLimit, tonumber(ARGV[10])) end
if spent + pending + cost > dailyLimit then return 'DAILY_CAP' end
if redis.call('HGET', KEYS[7], 'initialized') ~= '1' then
  local historicalSpent = 0
  local historicalPending = 0
  for index = 9, 8 + tonumber(ARGV[15]) do
    historicalSpent = historicalSpent + tonumber(redis.call('HGET', KEYS[index], 'spent') or '0')
    historicalPending = historicalPending + tonumber(redis.call('HGET', KEYS[index], 'pending') or '0')
  end
  if historicalPending > 0 then return 'REMAINING_UNKNOWN' end
  redis.call('HSET', KEYS[7], 'spent', historicalSpent, 'pending', '0', 'initialized', '1')
end
local monthSpent = tonumber(redis.call('HGET', KEYS[7], 'spent') or '0')
local monthPending = tonumber(redis.call('HGET', KEYS[7], 'pending') or '0')
local monthlyLimit = tonumber(ARGV[9])
if tonumber(ARGV[11]) > 0 then monthlyLimit = math.min(monthlyLimit, tonumber(ARGV[11])) end
if monthSpent + monthPending + cost > monthlyLimit then return 'MONTHLY_CAP' end
if remaining - cost < tonumber(ARGV[3]) then return 'RESERVE' end
if tonumber(ARGV[5]) > 0 then
  local canarySpent = tonumber(redis.call('HGET', KEYS[4], 'spent') or '0')
  local canaryPending = tonumber(redis.call('HGET', KEYS[4], 'pending') or '0')
  if canarySpent + canaryPending + cost > tonumber(ARGV[5]) then return 'CANARY_CAP' end
end
if eventExclusive then
  local eventType = redis.call('TYPE', KEYS[5]).ok
  if eventType ~= 'none' and eventType ~= 'string' then return 'V1_CONFLICT' end
  local previousReservation = ARGV[20] or ''
  if previousReservation ~= '' then
    local offset = 11 + tonumber(ARGV[15])
    local oldRun, oldBinding, oldSettlement, oldReservation = KEYS[offset + 1], KEYS[offset + 2], KEYS[offset + 3], KEYS[offset + 4]
    if not bound or redis.call('GET', KEYS[5]) ~= previousReservation or redis.call('PTTL', KEYS[5]) ~= -1
      or redis.call('GET', oldSettlement) ~= ARGV[21] or redis.call('PTTL', oldSettlement) ~= -1
      or redis.call('EXISTS', oldReservation) ~= 0 then return 'V1_CONFLICT' end
    local old = redis.call('GET', oldRun)
    if not old or redis.call('PTTL', oldRun) ~= -1 or redis.call('GET', oldBinding) ~= old
      or redis.call('PTTL', oldBinding) ~= -1 then return 'V1_CONFLICT' end
    local ok, identity = pcall(cjson.decode, old)
    if not ok or type(identity) ~= 'table' or identity.version ~= 1
      or identity.runId ~= ARGV[22] or identity.planHash ~= ARGV[23]
      or identity.eventId ~= ARGV[24] or identity.pathHash ~= ARGV[25]
      or identity.reservationId ~= ARGV[26] then return 'V1_CONFLICT' end
    local oldTestAuthorization = identity.testAuthorization
    if oldTestAuthorization ~= nil and (not testAuthorization
      or oldTestAuthorization.id ~= ARGV[29]
      or oldTestAuthorization.maxCredits ~= tonumber(ARGV[30])
      or oldTestAuthorization.maxRequests ~= tonumber(ARGV[31])
      or oldTestAuthorization.approvedBy ~= ARGV[32]
      or oldTestAuthorization.issuedAt ~= tonumber(ARGV[34])
      or oldTestAuthorization.expiresAt ~= tonumber(ARGV[35])) then return 'LOCAL_SCOPE' end
  elseif redis.call('EXISTS', KEYS[5]) == 1 then
    return ARGV[6] == '1' and 'LOCAL_SCOPE' or 'NBA_EVENT_CLAIMED'
  end
end
local window = math.floor(now / 60)
local lastWindow = tonumber(redis.call('HGET', KEYS[2], 'rateWindow') or '-1')
local requests = tonumber(redis.call('HGET', KEYS[2], 'rateCount') or '0')
if lastWindow ~= window then requests = 0 end
if requests >= tonumber(ARGV[4]) then return 'RATE_LIMIT' end
if ARGV[6] == '1' then
  local scopeType = redis.call('TYPE', KEYS[6]).ok
  if scopeType ~= 'none' and (scopeType ~= 'hash' or redis.call('PTTL', KEYS[6]) ~= -1) then return 'LOCAL_SCOPE' end
  local scopeBudget = redis.call('HGET', KEYS[6], 'budget')
  local scopeRequests = redis.call('HGET', KEYS[6], 'maxRequests')
  local parallel = ARGV[27] == '1'
  if scopeType == 'hash' and (not scopeBudget or not scopeRequests
    or not redis.call('HGET', KEYS[6], 'reserved') or not redis.call('HGET', KEYS[6], 'requests')) then return 'LOCAL_SCOPE' end
  if scopeType == 'hash' and (redis.call('HGET', KEYS[6], 'mode') or '') ~= (parallel and 'V1' or '') then return 'LOCAL_SCOPE' end
  if scopeBudget and (scopeBudget ~= ARGV[7] or scopeRequests ~= ARGV[8]) then return 'LOCAL_SCOPE' end
  if redis.call('HGET', KEYS[6], 'pending') then return 'LOCAL_SCOPE' end
  local rawSpent = redis.call('HGET', KEYS[6], 'reserved') or '0'
  local rawCount = redis.call('HGET', KEYS[6], 'requests') or '0'
  if not string.match(rawSpent, '^%d+$') or not string.match(rawCount, '^%d+$')
    or #rawSpent > 16 or #rawCount > 16 then return 'LOCAL_SCOPE' end
  local scopeSpent = tonumber(rawSpent)
  local scopeCount = tonumber(rawCount)
  if scopeSpent + cost > tonumber(ARGV[7]) or scopeCount + 1 > tonumber(ARGV[8]) then return 'LOCAL_SCOPE' end
  if testAuthorization then
    local authKey = KEYS[testAuthorizationKeyIndex]
    local redisNowMs = tonumber(redis.call('TIME')[1]) * 1000
    if tonumber(ARGV[35]) <= redisNowMs then return 'LOCAL_SCOPE' end
    local uncertain = redis.call('HGET', authKey, 'uncertain')
    if uncertain and uncertain ~= '0' and uncertain ~= '1' then return 'LOCAL_SCOPE' end
    if uncertain == '1' then return 'LOCAL_SCOPE' end
    local authSpent = tonumber(redis.call('HGET', authKey, 'spent') or '0')
    local authPending = tonumber(redis.call('HGET', authKey, 'pending') or '0')
    local authRequests = tonumber(redis.call('HGET', authKey, 'requests') or '0')
    local authRequestPending = tonumber(redis.call('HGET', authKey, 'requestPending') or '0')
    if not authSpent or not authPending or not authRequests or not authRequestPending
      or authPending > 0 or authRequestPending > 0
      or authSpent + authPending + cost > tonumber(ARGV[30])
      or authRequests + authRequestPending + 1 > tonumber(ARGV[31]) then return 'LOCAL_SCOPE' end
  end
  if ARGV[12] ~= '' then
    local dayScope = redis.call('GET', KEYS[8])
    if dayScope and dayScope ~= ARGV[14] then return 'LOCAL_SCOPE' end
    if not dayScope then redis.call('SET', KEYS[8], ARGV[14]) end
  end
  redis.call('HSET', KEYS[6], 'budget', ARGV[7], 'maxRequests', ARGV[8],
    'reserved', scopeSpent + cost, 'requests', scopeCount + 1)
  if testAuthorization then
    local authKey = KEYS[testAuthorizationKeyIndex]
    redis.call('HSET', authKey, 'authorizationId', ARGV[29], 'maxCredits', ARGV[30],
      'maxRequests', ARGV[31], 'approvedBy', ARGV[32], 'issuedAt', ARGV[34], 'expiresAt', ARGV[35])
    redis.call('HINCRBY', authKey, 'pending', cost)
    redis.call('HINCRBY', authKey, 'requestPending', 1)
  end
  if parallel then redis.call('HSET', KEYS[6], 'mode', 'V1')
  else redis.call('HSET', KEYS[6], 'pending', KEYS[3]) end
end
if eventExclusive then redis.call('SET', KEYS[5], KEYS[3]) end
if tonumber(ARGV[5]) > 0 then redis.call('HINCRBY', KEYS[4], 'pending', cost) end
redis.call('HSET', KEYS[2], 'rateWindow', window, 'rateCount', requests + 1)
redis.call('HINCRBY', KEYS[2], 'remaining', -cost)
redis.call('HINCRBY', KEYS[2], 'pending', cost)
redis.call('HINCRBY', KEYS[7], 'pending', cost)
redis.call('SET', KEYS[3], cost)
if bound then
  redis.call('SET', runKey, ARGV[17])
  redis.call('SET', bindingKey, ARGV[17])
end
return 'OK'`;

export const SETTLE_SCRIPT = `
local bound = ARGV[4] == '1'
local testAuthorization = ARGV[8] == '1'
local binding = redis.call('GET', KEYS[7])
if not bound and binding then return 'V1_CONFLICT' end
if bound then
  if binding ~= ARGV[5] or redis.call('PTTL', KEYS[7]) ~= -1
    or redis.call('GET', KEYS[8]) ~= ARGV[5] or redis.call('PTTL', KEYS[8]) ~= -1 then return 'V1_CONFLICT' end
  local cost = tonumber(ARGV[7])
  if testAuthorization then
    local authKey = KEYS[10]
    if not authKey or redis.call('TYPE', authKey).ok ~= 'hash' or redis.call('PTTL', authKey) ~= -1
      or redis.call('HGET', authKey, 'authorizationId') ~= ARGV[9]
      or redis.call('HGET', authKey, 'maxCredits') ~= ARGV[10]
      or redis.call('HGET', authKey, 'maxRequests') ~= ARGV[11]
      or redis.call('HGET', authKey, 'approvedBy') ~= ARGV[12]
      or redis.call('HGET', authKey, 'issuedAt') ~= ARGV[13]
      or redis.call('HGET', authKey, 'expiresAt') ~= ARGV[14] then return 'V1_CONFLICT' end
  end
  local settled = redis.call('GET', KEYS[9])
  if settled then
    if settled == ARGV[6] and redis.call('PTTL', KEYS[9]) == -1 and redis.call('EXISTS', KEYS[3]) == 0 then return 'EXISTING' end
    return 'V1_CONFLICT'
  end
  if redis.call('PTTL', KEYS[3]) ~= -1 or redis.call('GET', KEYS[3]) ~= ARGV[7] then return 'V1_CONFLICT' end
  local max = 9007199254740991
  local charged = math.max(cost, tonumber(ARGV[1]))
  local checks = {{KEYS[2], 'pending', -cost}, {KEYS[1], 'spent', charged},
    {KEYS[6], 'pending', -cost}, {KEYS[6], 'spent', charged},
    {KEYS[1], ARGV[2] == '1' and 'actual' or 'unknown', ARGV[2] == '1' and tonumber(ARGV[1]) or cost}}
  if KEYS[4] ~= KEYS[1] then table.insert(checks, {KEYS[4], 'spent', charged}) end
  if ARGV[3] == '1' then
    table.insert(checks, {KEYS[5], 'pending', -cost})
    table.insert(checks, {KEYS[5], 'spent', charged})
  end
  if testAuthorization then
    table.insert(checks, {KEYS[10], 'pending', -cost})
    table.insert(checks, {KEYS[10], 'spent', charged})
    table.insert(checks, {KEYS[10], 'requestPending', -1})
    table.insert(checks, {KEYS[10], 'requests', 1})
  end
  if charged > cost then table.insert(checks, {KEYS[2], 'remaining', cost - charged}) end
  for _, check in ipairs(checks) do
    local raw = redis.call('HGET', check[1], check[2]) or '0'
    local negativeRemaining = check[2] == 'remaining' and string.match(raw, '^%-[1-9]%d*$')
    if (raw ~= '0' and not string.match(raw, '^[1-9]%d*$') and not negativeRemaining) or #raw > 17 then return 'V1_CONFLICT' end
    local value = tonumber(raw)
    local minimum = check[2] == 'remaining' and -max or 0
    if not value or value > max or value < minimum
      or (check[3] > 0 and value > max - check[3])
      or (check[3] < 0 and value < minimum - check[3]) then return 'V1_CONFLICT' end
  end
end
local cost = tonumber(redis.call('GET', KEYS[3]))
if not cost then return 'ALREADY_SETTLED' end
local charged = math.max(cost, tonumber(ARGV[1]))
redis.call('HINCRBY', KEYS[2], 'pending', -cost)
redis.call('HINCRBY', KEYS[1], 'spent', charged)
redis.call('HINCRBY', KEYS[6], 'pending', -cost)
redis.call('HINCRBY', KEYS[6], 'spent', charged)
if ARGV[2] == '1' then
  redis.call('HINCRBY', KEYS[1], 'actual', tonumber(ARGV[1]))
else
  redis.call('HINCRBY', KEYS[1], 'unknown', cost)
end
if KEYS[4] ~= KEYS[1] then redis.call('HINCRBY', KEYS[4], 'spent', charged) end
if ARGV[3] == '1' then
  redis.call('HINCRBY', KEYS[5], 'pending', -cost)
  redis.call('HINCRBY', KEYS[5], 'spent', charged)
end
if testAuthorization then
  redis.call('HINCRBY', KEYS[10], 'pending', -cost)
  redis.call('HINCRBY', KEYS[10], 'spent', charged)
  redis.call('HINCRBY', KEYS[10], 'requestPending', -1)
  redis.call('HINCRBY', KEYS[10], 'requests', 1)
  if ARGV[2] ~= '1' or tonumber(ARGV[1]) > cost then
    redis.call('HSET', KEYS[10], 'uncertain', '1')
  end
end
if charged > cost then
  redis.call('HINCRBY', KEYS[2], 'remaining', -(charged-cost))
  redis.call('HDEL', KEYS[2], 'observed')
end
redis.call('DEL', KEYS[3])
if bound then redis.call('SET', KEYS[9], ARGV[6]) end
return 'OK'`;

export const OBSERVE_SCRIPT = `
local identity = ARGV[2] or ''
local existingIdentity = redis.call('HGET', KEYS[1], 'providerIdentity')
if existingIdentity and existingIdentity ~= identity then return 'PROVIDER_ACCOUNT_UNVERIFIED' end
if identity ~= '' and not existingIdentity then redis.call('HSET', KEYS[1], 'providerIdentity', identity) end
local old = tonumber(redis.call('HGET', KEYS[1], 'remaining'))
local observed = tonumber(ARGV[1])
if not old or observed < old then redis.call('HSET', KEYS[1], 'remaining', observed) end
redis.call('HSET', KEYS[1], 'observed', redis.call('TIME')[1])
return 'OK'`;

export const LOCK_SCRIPT = `return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) or 'BUSY'`;
/** Bounds an unknown-outcome lock so a crashed/timed-out refresh cannot block that market forever. */
export const REFRESH_LOCK_TTL_MS = 10 * 60 * 1000;
export const UNLOCK_SCRIPT = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;

async function execute<T>(script: string, keys: string[], args: Array<string | number>): Promise<T> {
  if (!hasDurableKV()) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  try { return await kvEval<T>(script, keys, args); }
  catch { throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE'); }
}
type TestAuthorizationBudget = { id: string; maxCredits: number; maxRequests: number; approvedBy: string; issuedAt: number; expiresAt: number };
type ReservedTestAuthorizationBudget = TestAuthorizationBudget & { key: string };
export interface DailyReservation {
  dayKey: string; monthKey: string; credits: number; id: string; canaryKey?: string;
  testAuthorization?: ReservedTestAuthorizationBudget;
}
const READ_BUDGET_SCRIPT = `
local monthSpent = tonumber(redis.call('HGET',KEYS[3],'spent') or '0')
local monthPending = tonumber(redis.call('HGET',KEYS[3],'pending') or '0')
local monthInitialized = redis.call('HGET',KEYS[3],'initialized') == '1'
if not monthInitialized then
  monthSpent = 0
  monthPending = 0
  for index = 4, 3 + tonumber(ARGV[1]) do
    monthSpent = monthSpent + tonumber(redis.call('HGET',KEYS[index],'spent') or '0')
    monthPending = monthPending + tonumber(redis.call('HGET',KEYS[index],'pending') or '0')
  end
end
return {redis.call('HGET',KEYS[1],'remaining') or '-1', redis.call('HGET',KEYS[1],'pending') or '0', redis.call('HGET',KEYS[2],'spent') or '0',
  monthSpent, monthPending, redis.call('HGET',KEYS[1],'observed') or '0', redis.call('TIME')[1], monthInitialized and 1 or 0}`;
const READ_RATE_DELAY_SCRIPT = `
local now = tonumber(redis.call('TIME')[1])
local window = math.floor(now / 60)
local recordedWindow = tonumber(redis.call('HGET', KEYS[1], 'rateWindow') or '-1')
local requests = tonumber(redis.call('HGET', KEYS[1], 'rateCount') or '0')
if recordedWindow ~= window or requests < tonumber(ARGV[1]) then return 0 end
return ((window + 1) * 60 - now) * 1000`;

/** Read-only view of what a paid run may still spend today; never reserves or writes. */
export async function readOddsSpendAllowance(sport?: 'nba', now = new Date()) {
  const limits = getOddsRefreshLimits(sport);
  const monthDays = currentMonthDailyKeys(now);
  const values = (await execute<Array<string | number>>(READ_BUDGET_SCRIPT,
    [ACCOUNT, dailyLedgerKey(now), monthlyLedgerKey(now), ...monthDays], [monthDays.length])).map(Number);
  if (values.length !== 8 || values.some(value => !Number.isSafeInteger(value))
    || values.slice(1).some(value => value < 0)) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  const [remaining, pending, spent, monthSpent, monthPending, observed, redisNow, monthInitialized] = values;
  return { dailyCredits: limits.dailyCredits, dailySpent: spent, pendingCredits: pending,
    dailyAvailable: Math.max(0, limits.dailyCredits - spent - pending),
    monthlyCredits: limits.monthlyCredits, monthlySpent: monthSpent, monthlyPendingCredits: monthPending,
    monthlyAvailable: Math.max(0, limits.monthlyCredits - monthSpent - monthPending), monthlyInitialized: monthInitialized === 1,
    providerRemaining: remaining < 0 ? null : remaining, minProviderRemaining: limits.minProviderRemaining,
    providerAvailable: remaining < 0 ? null : Math.max(0, remaining - limits.minProviderRemaining),
    balanceObservedAt: observed > 0 ? observed * 1000 : null, balanceCurrent: remaining >= 0 && observed > 0 && redisNow >= observed && redisNow - observed <= 300 };
}

export async function readSharedNBAAcquisitionAuthority(now = new Date()) {
  const ledger = getSharedAcquisitionLedgerStatus();
  const expectedEndpoint = process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256;
  const expectedNamespace = process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE;
  const bindingMatches = ledger.configured && /^[a-f0-9]{64}$/.test(expectedEndpoint ?? '')
    && ledger.identity?.endpointSHA256 === expectedEndpoint && ledger.namespace === expectedNamespace;
  const allowance = await readOddsSpendAllowance('nba', now);
  const storedIdentity = await execute<string | null>(`return redis.call('HGET', KEYS[1], 'providerIdentity')`, [ACCOUNT], []);
  if (storedIdentity !== null && !/^[a-f0-9]{64}$/.test(storedIdentity)) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  const runtimeIdentity = oddsProviderCredentialIdentity();
  return { schema: 'deepside-nba-acquisition-authority/1', observedAt: now.toISOString(), ledger,
    physicalNamespace: '', accountKey: ACCOUNT, bindingMatches,
    providerCredential: { basis: 'DOMAIN_SEPARATED_API_KEY_SHA256_NOT_BILLING_ACCOUNT_ID', runtimeIdentity,
      storedIdentity, matches: runtimeIdentity !== null && storedIdentity === runtimeIdentity },
    allowance, accountingReady: bindingMatches && runtimeIdentity !== null && storedIdentity === runtimeIdentity
      && allowance.balanceCurrent && allowance.pendingCredits === 0 && allowance.monthlyPendingCredits === 0,
    scripts: { reservationSHA256: createHash('sha256').update(RESERVE_SCRIPT).digest('hex'),
      settlementSHA256: createHash('sha256').update(SETTLE_SCRIPT).digest('hex') },
    historicalEventQuarantine: NBA_HISTORICAL_ACQUISITION_QUARANTINE,
    paidDispatchAuthorized: false, writesPerformed: false };
}
export async function inspectNBALocalScopeClaims(scopeSha256: string, eventIds: readonly string[], now = new Date()) {
  if (!/^[a-f0-9]{64}$/.test(scopeSha256) || !eventIds.length
    || eventIds.some(id => !/^[a-f0-9]{32}$/.test(id)) || new Set(eventIds).size !== eventIds.length) {
    throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  }
  const script = `
local unknown = 0
for i = 1, tonumber(ARGV[1]) do unknown = unknown + tonumber(redis.call('HGET', KEYS[i], 'unknown') or '0') end
local result = {unknown, redis.call('EXISTS', KEYS[tonumber(ARGV[1]) + 1])}
for i = tonumber(ARGV[1]) + 2, #KEYS do table.insert(result, redis.call('EXISTS', KEYS[i])) end
return result`;
  const namespaces: AcquisitionNamespace[] = PREFIX === ISOLATED_ACQUISITION_NAMESPACE
    ? [PREFIX, LEGACY_ACQUISITION_NAMESPACE] : [PREFIX];
  const results = await Promise.all(namespaces.map(async namespace => {
    const days = currentMonthDailyKeys(now, namespace);
    const values = (await execute<Array<string | number>>(script,
      [...days, `${namespace}local-scope:${scopeSha256}`, ...eventIds.map(id => `${namespace}local-event:${id}`)],
      [days.length])).map(Number);
    if (values.length !== eventIds.length + 2 || values.some(value => !Number.isSafeInteger(value) || value < 0)) {
      throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
    }
    return values;
  }));
  const monthlyUnknownCredits = results.reduce((sum, values) => sum + values[0], 0);
  if (!Number.isSafeInteger(monthlyUnknownCredits)) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  return { monthlyUnknownCredits, scopeClaimed: results.some(values => values[1] !== 0),
    claimedEventIds: eventIds.filter((_, index) => results.some(values => values[index + 2] !== 0)) };
}
export async function getOddsRefreshRateDelayMs(sport?: 'nba') {
  const limits = getOddsRefreshLimits(sport);
  const delayMs = Number(await execute<number | string>(READ_RATE_DELAY_SCRIPT, [ACCOUNT], [limits.requestsPerMinute]));
  if (!Number.isSafeInteger(delayMs) || delayMs < 0) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  return delayMs > 0 ? delayMs + 250 : 0;
}
export function nbaCanaryLedgerKey(eventId: string) { return `${PREFIX}canary:${eventId}`; }
export function nbaOneOffTestAuthorizationLedgerKey(id: string) {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  }
  return `${PREFIX}v1:test-authorization:${id}`;
}
const READ_TEST_AUTHORIZATION_USAGE_SCRIPT = `
local kind = redis.call('TYPE', KEYS[1]).ok
if kind == 'none' then return {'EMPTY', '0', '0', '0', '0', '0'} end
if kind ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('HGET', KEYS[1], 'authorizationId') ~= ARGV[1]
  or redis.call('HGET', KEYS[1], 'maxCredits') ~= ARGV[2]
  or redis.call('HGET', KEYS[1], 'maxRequests') ~= ARGV[3]
  or redis.call('HGET', KEYS[1], 'approvedBy') ~= ARGV[4]
  or redis.call('HGET', KEYS[1], 'issuedAt') ~= ARGV[5]
  or redis.call('HGET', KEYS[1], 'expiresAt') ~= ARGV[6] then return {'INVALID'} end
return {'OK', redis.call('HGET', KEYS[1], 'spent') or '0', redis.call('HGET', KEYS[1], 'pending') or '0',
  redis.call('HGET', KEYS[1], 'requests') or '0', redis.call('HGET', KEYS[1], 'requestPending') or '0',
  redis.call('HGET', KEYS[1], 'uncertain') or '0'}`;
export async function readNBAOneOffTestAuthorizationUsage(authorization: TestAuthorizationBudget) {
  if (!authorization || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(authorization.id)
    || !Number.isSafeInteger(authorization.maxCredits) || authorization.maxCredits < 1
    || !Number.isSafeInteger(authorization.maxRequests) || authorization.maxRequests < 1
    || !/^[a-f0-9]{64}$/.test(authorization.approvedBy)
    || !Number.isSafeInteger(authorization.issuedAt) || !Number.isSafeInteger(authorization.expiresAt)
    || authorization.expiresAt <= Date.now() || authorization.issuedAt >= authorization.expiresAt) throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  const result = await execute<Array<string | number>>(READ_TEST_AUTHORIZATION_USAGE_SCRIPT,
    [nbaOneOffTestAuthorizationLedgerKey(authorization.id)],
    [authorization.id, authorization.maxCredits, authorization.maxRequests, authorization.approvedBy,
      authorization.issuedAt, authorization.expiresAt]);
  if (!Array.isArray(result) || !['EMPTY', 'OK'].includes(String(result[0])) || result.length !== 6) {
    throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  }
  const [spentCredits, pendingCredits, spentRequests, pendingRequests, uncertainValue] = result.slice(1).map(Number);
  if ([spentCredits, pendingCredits, spentRequests, pendingRequests, uncertainValue].some(value =>
    !Number.isSafeInteger(value) || value < 0) || ![0, 1].includes(uncertainValue)) {
    throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  }
  return { spentCredits, pendingCredits, spentRequests, pendingRequests,
    uncertain: uncertainValue === 1,
    remainingCredits: Math.max(0, authorization.maxCredits - spentCredits - pendingCredits),
    remainingRequests: Math.max(0, authorization.maxRequests - spentRequests - pendingRequests) };
}
export const NBA_FULL_SLATE_MAX_REQUEST_CREDITS = 52;
type LocalSlateScope = { scopeSha256: string; eventId: string; maxCredits: number; maxRequests: number;
  maxDailyCredits?: number; maxMonthlyCredits?: number; recurringPolicyId?: string; slateDate?: string; parallelV1?: boolean;
  testAuthorization?: TestAuthorizationBudget };
export type V1LedgerBinding = Readonly<{ runId: string; planHash: string; eventId: string; pathHash: string; reservationId: string }>;
export type V1SettledLedgerBinding = V1LedgerBinding & Readonly<{ receiptKey: string; cost: number }>;

export async function readV1EventClaim(eventId: string, namespace: AcquisitionNamespace = PREFIX): Promise<string | null> {
  if (!/^[a-f0-9]{32}$/.test(eventId)) throw new AutoRefreshLedgerError('V1_CONFLICT');
  const raw = await kvEval<unknown>(`local value = redis.call('GET', KEYS[1])
if not value then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_EVENT_CLAIM_EXPIRING') end
return value`, [`${namespace}local-event:${eventId}`], []);
  if (raw === null || raw === false) return null;
  if (typeof raw !== 'string' || !raw.startsWith(`${namespace}reservation:`)) throw new AutoRefreshLedgerError('V1_CONFLICT');
  return raw.slice(`${namespace}reservation:`.length);
}
export const V1_LEDGER_LIMITATIONS = 'Trusted server-side callers must independently validate approval, exact request path, authentic archived receipt and actual cost. EXISTING never authorizes dispatch. One-off authorization reservations are serialized; a pending dispatch blocks all later requests for that identity. Unknown or above-estimate charges permanently mark that identity uncertain and block subsequent requests; no automatic recovery clears uncertainty. A provider request already in flight cannot be recalled. Redis must be durable, non-evicting, access-controlled and protected from external writes, deletion and expiry. Ledger evidence does not prove archive authenticity.';
const validV1Binding = (binding: V1LedgerBinding) => binding != null
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(binding.runId)
  && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(binding.reservationId)
  && /^[a-f0-9]{64}$/.test(binding.planHash) && /^[a-f0-9]{32}$/.test(binding.eventId)
  && /^[a-f0-9]{64}$/.test(binding.pathHash);
const v1RunKey = (binding: V1LedgerBinding) => `${PREFIX}v1:run:${binding.runId}`;
const v1SettlementKey = (binding: V1LedgerBinding) => `${PREFIX}v1:settlement:${binding.runId}`;
const v1BindingKey = (reservationId: string) => `${reservationId}:v1-binding`;
const v1Identity = (binding: V1LedgerBinding) => ({ runId: binding.runId, planHash: binding.planHash,
  eventId: binding.eventId, pathHash: binding.pathHash, reservationId: binding.reservationId });
const v1Pending = (reservation: DailyReservation, binding: V1LedgerBinding) => JSON.stringify({ version: 1,
  ...v1Identity(binding), dayKey: reservation.dayKey, monthKey: reservation.monthKey, credits: reservation.credits,
  canaryKey: reservation.canaryKey ?? null, ...(reservation.testAuthorization ? { testAuthorization: reservation.testAuthorization } : {}) });
const v1Settled = (binding: V1LedgerBinding, receiptKey: string | null, cost: number | null) => JSON.stringify({ version: 1,
  ...v1Identity(binding), receiptKey, cost });

function assertSharedNBAAcquisitionLedger() {
  if (process.env.NODE_ENV === 'test') return;
  const expectedEndpoint = process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256;
  const expectedNamespace = process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE;
  let actual;
  try { actual = getSharedAcquisitionLedgerStatus(); } catch { throw new AutoRefreshLedgerError('CROSS_PATH_LEDGER_UNVERIFIED'); }
  if (!/^[a-f0-9]{64}$/.test(expectedEndpoint ?? '') || expectedNamespace == null
    || !actual.configured || actual.identity?.endpointSHA256 !== expectedEndpoint || actual.namespace !== expectedNamespace) {
    throw new AutoRefreshLedgerError('CROSS_PATH_LEDGER_UNVERIFIED');
  }
}

async function reserveCredits(credits: number, now = new Date(), sport?: 'nba', canaryEventId?: string, nbaFullSlate = false, localScope?: LocalSlateScope, binding?: V1LedgerBinding, sharedEventId?: string, previous?: V1SettledLedgerBinding) {
  const limits = getOddsRefreshLimits(sport);
  const eventId = localScope?.eventId ?? binding?.eventId ?? sharedEventId;
  if (eventId != null && (sport !== 'nba' || !/^[a-f0-9]{32}$/.test(eventId)
    || localScope != null && localScope.eventId !== eventId || binding != null && binding.eventId !== eventId)) {
    throw new AutoRefreshLedgerError('NBA_EVENT_CLAIMED');
  }
  const eventExclusive = eventId != null;
  const providerIdentity = oddsProviderCredentialIdentity();
  if (eventExclusive && process.env.NODE_ENV !== 'test') {
    if (NBA_HISTORICAL_ACQUISITION_QUARANTINE.includes(eventId)) throw new AutoRefreshLedgerError('NBA_EVENT_CLAIMED');
    if (!providerIdentity) throw new AutoRefreshLedgerError('PROVIDER_ACCOUNT_UNVERIFIED');
  }
  if (eventExclusive) assertSharedNBAAcquisitionLedger();
  const perRequestLimit = sport === 'nba' && nbaFullSlate ? NBA_FULL_SLATE_MAX_REQUEST_CREDITS : limits.perSearchCredits;
  if (!Number.isSafeInteger(credits) || credits < 1 || credits > perRequestLimit) throw new AutoRefreshLedgerError('RESERVE');
  if (canaryEventId != null && !/^[a-f0-9]{32}$/.test(canaryEventId)) throw new AutoRefreshLedgerError('CANARY_CAP');
  if (localScope && (sport !== 'nba' || !/^[a-f0-9]{64}$/.test(localScope.scopeSha256)
    || !/^[a-f0-9]{32}$/.test(localScope.eventId) || !Number.isSafeInteger(localScope.maxCredits)
    || localScope.maxCredits < credits
    || localScope.maxCredits > (binding ? getNBAFullSlateApprovalCreditCap() : limits.perSearchCredits)
    || !Number.isSafeInteger(localScope.maxRequests) || localScope.maxRequests < 1
    || localScope.maxRequests > localScope.maxCredits
    || (localScope.maxDailyCredits !== undefined && (!Number.isSafeInteger(localScope.maxDailyCredits)
      || localScope.maxDailyCredits < credits || localScope.maxDailyCredits > limits.dailyCredits))
    || (localScope.maxMonthlyCredits !== undefined && (!Number.isSafeInteger(localScope.maxMonthlyCredits)
      || localScope.maxMonthlyCredits < credits || localScope.maxMonthlyCredits > limits.monthlyCredits))
    || (localScope.recurringPolicyId !== undefined && (!/^[a-zA-Z0-9_-]{1,80}$/.test(localScope.recurringPolicyId)
      || !/^\d{4}-\d{2}-\d{2}$/.test(localScope.slateDate ?? '')))
    || (localScope.parallelV1 === true && (!binding || localScope.recurringPolicyId !== undefined))
    || (localScope.recurringPolicyId === undefined && localScope.slateDate !== undefined)
    || (localScope.testAuthorization !== undefined && (!binding || localScope.parallelV1 !== true
      || localScope.recurringPolicyId !== undefined
      || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(localScope.testAuthorization.id)
      || !Number.isSafeInteger(localScope.testAuthorization.maxCredits) || localScope.testAuthorization.maxCredits < localScope.maxCredits
      || localScope.testAuthorization.maxCredits > NBA_DAILY_PROVIDER_CREDIT_LIMIT
      || !Number.isSafeInteger(localScope.testAuthorization.maxRequests) || localScope.testAuthorization.maxRequests < localScope.maxRequests
      || localScope.testAuthorization.maxRequests > localScope.testAuthorization.maxCredits
      || !/^[a-f0-9]{64}$/.test(localScope.testAuthorization.approvedBy)
      || !Number.isSafeInteger(localScope.testAuthorization.issuedAt)
      || !Number.isSafeInteger(localScope.testAuthorization.expiresAt)
      || localScope.testAuthorization.issuedAt > now.getTime() + 5_000
      || localScope.testAuthorization.expiresAt <= now.getTime()
      || localScope.testAuthorization.expiresAt - localScope.testAuthorization.issuedAt > 30 * 24 * 60 * 60_000)))) {
    throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  }
  const testAuthorization = localScope?.testAuthorization;
  const testAuthorizationKey = testAuthorization ? nbaOneOffTestAuthorizationLedgerKey(testAuthorization.id) : undefined;
  const reservation: DailyReservation = { dayKey: dailyLedgerKey(now), monthKey: monthlyLedgerKey(now), credits, id: `${PREFIX}reservation:${binding?.reservationId ?? randomUUID()}`,
    ...(testAuthorization && testAuthorizationKey ? { testAuthorization: { ...testAuthorization, key: testAuthorizationKey } } : {}),
    ...(canaryEventId ? { canaryKey: nbaCanaryLedgerKey(canaryEventId) } : {}) };
  const monthDays = currentMonthDailyKeys(now);
  const keys = [
      reservation.dayKey, ACCOUNT, reservation.id, reservation.canaryKey ?? reservation.dayKey,
      eventExclusive ? `${PREFIX}local-event:${eventId}` : reservation.dayKey,
      localScope ? `${PREFIX}local-scope:${localScope.scopeSha256}` : reservation.dayKey, reservation.monthKey,
      localScope?.recurringPolicyId ? `${PREFIX}recurring-date:${localScope.recurringPolicyId}:${localScope.slateDate}` : reservation.dayKey,
      ...monthDays, ...(binding ? [v1RunKey(binding), v1BindingKey(reservation.id), v1SettlementKey(binding)] : []),
      ...(previous ? [v1RunKey(previous), v1BindingKey(`${PREFIX}reservation:${previous.reservationId}`),
        v1SettlementKey(previous), `${PREFIX}reservation:${previous.reservationId}`] : []),
    ...(testAuthorizationKey ? [testAuthorizationKey] : [])];
  const testAuthorizationKeyIndex = testAuthorizationKey ? keys.length : 0;
  const legacyKeys = PREFIX === ISOLATED_ACQUISITION_NAMESPACE ? {
    account: keys.push(`${LEGACY_ACQUISITION_NAMESPACE}account`),
    event: eventId ? keys.push(`${LEGACY_ACQUISITION_NAMESPACE}local-event:${eventId}`) : 0,
    scope: localScope ? keys.push(`${LEGACY_ACQUISITION_NAMESPACE}local-scope:${localScope.scopeSha256}`) : 0,
    authorization: testAuthorization ? keys.push(`${LEGACY_ACQUISITION_NAMESPACE}v1:test-authorization:${testAuthorization.id}`) : 0,
    archive: keys.push(`${LEGACY_ACQUISITION_NAMESPACE}account:retired:v1`),
  } : null;
  const args = [credits, limits.dailyCredits, limits.minProviderRemaining, limits.requestsPerMinute, canaryEventId ? NBA_CANARY_CREDIT_LIMIT : 0,
      localScope ? 1 : 0, localScope?.maxCredits ?? 0, localScope?.maxRequests ?? 0, limits.monthlyCredits,
      localScope?.maxDailyCredits ?? 0, localScope?.maxMonthlyCredits ?? 0, localScope?.recurringPolicyId ?? '',
      localScope?.slateDate ?? '', localScope?.scopeSha256 ?? '', monthDays.length, binding ? 1 : 0,
      binding ? v1Pending(reservation, binding) : '', eventExclusive ? 1 : 0, providerIdentity ?? '',
      previous ? `${PREFIX}reservation:${previous.reservationId}` : '',
      previous ? v1Settled(previous, previous.receiptKey, previous.cost) : '',
      previous?.runId ?? '', previous?.planHash ?? '', previous?.eventId ?? '',
      previous?.pathHash ?? '', previous?.reservationId ?? '', localScope?.parallelV1 === true ? 1 : 0,
      testAuthorization ? 1 : 0, testAuthorization?.id ?? '', testAuthorization?.maxCredits ?? 0,
      testAuthorization?.maxRequests ?? 0, testAuthorization?.approvedBy ?? '', testAuthorizationKeyIndex,
      testAuthorization?.issuedAt ?? 0, testAuthorization?.expiresAt ?? 0,
      legacyKeys?.account ?? 0, legacyKeys?.event ?? 0, legacyKeys?.scope ?? 0, legacyKeys?.authorization ?? 0,
      legacyKeys?.archive ?? 0];
  if (!hasDurableKV()) throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
  const result = legacyKeys ? await kvEvalAcquisitionMigration<string>(RESERVE_SCRIPT, keys, args)
    : await execute<string>(RESERVE_SCRIPT, keys, args);
  if (result !== 'OK' && !(binding && result === 'EXISTING')) throw new AutoRefreshLedgerError(result as LedgerBlockReason);
  return { reservation, state: result === 'OK' ? 'CREATED' as const : 'EXISTING' as const };
}
export async function reserveDailyCredits(credits: number, now = new Date(), sport?: 'nba', canaryEventId?: string, nbaFullSlate = false, localScope?: LocalSlateScope, sharedEventId?: string): Promise<DailyReservation> {
  return (await reserveCredits(credits, now, sport, canaryEventId, nbaFullSlate, localScope, undefined, sharedEventId)).reservation;
}
export async function reserveV1DailyCredits(credits: number, binding: V1LedgerBinding, options: { now?: Date; canaryEventId?: string; nbaFullSlate?: boolean; localScope?: LocalSlateScope; previousSettlement?: V1SettledLedgerBinding } = {}) {
  if (!validV1Binding(binding) || (options.canaryEventId != null && options.canaryEventId !== binding.eventId)
    || (options.localScope != null && options.localScope.eventId !== binding.eventId)
    || options.previousSettlement != null && (!validV1Binding(options.previousSettlement)
      || options.previousSettlement.eventId !== binding.eventId || options.previousSettlement.runId === binding.runId
      || !/^[a-f0-9]{64}$/.test(options.previousSettlement.receiptKey)
      || !Number.isSafeInteger(options.previousSettlement.cost) || options.previousSettlement.cost < 0)) throw new AutoRefreshLedgerError('V1_CONFLICT');
  binding = Object.freeze(v1Identity(binding));
  const previous = options.previousSettlement && Object.freeze({ ...options.previousSettlement });
  return reserveCredits(credits, options.now, 'nba', options.canaryEventId, options.nbaFullSlate, options.localScope, binding, binding.eventId, previous);
}
export async function settleDailyCredits(reservation: DailyReservation, actualCredits: number | null, requireSettlement = false) {
  const known = actualCredits != null && Number.isSafeInteger(actualCredits) && actualCredits >= 0;
  const actual = known ? actualCredits! : reservation.credits;
  const result = await execute<string>(SETTLE_SCRIPT, [reservation.dayKey, ACCOUNT, reservation.id, dailyLedgerKey(), reservation.canaryKey ?? reservation.dayKey, reservation.monthKey, v1BindingKey(reservation.id)],
    [actual, known ? 1 : 0, reservation.canaryKey ? 1 : 0, 0]);
  if (result === 'V1_CONFLICT') throw new AutoRefreshLedgerError('V1_CONFLICT');
  if (requireSettlement && result !== 'OK') throw new AutoRefreshLedgerError('STORAGE_UNAVAILABLE');
}
export async function settleV1DailyCredits(reservation: DailyReservation, binding: V1LedgerBinding, receiptKey: string | null, cost: number | null) {
  if (!validV1Binding(binding) || reservation.id !== `${PREFIX}reservation:${binding.reservationId}`
    || !Number.isSafeInteger(reservation.credits) || reservation.credits < 1
    || (receiptKey !== null && !/^[a-f0-9]{64}$/.test(receiptKey))
    || (cost !== null && (!Number.isSafeInteger(cost) || cost < 0 || receiptKey === null))
    || reservation.testAuthorization !== undefined && (reservation.testAuthorization.key
      !== nbaOneOffTestAuthorizationLedgerKey(reservation.testAuthorization.id)
      || !Number.isSafeInteger(reservation.testAuthorization.maxCredits)
      || !Number.isSafeInteger(reservation.testAuthorization.maxRequests)
      || !/^[a-f0-9]{64}$/.test(reservation.testAuthorization.approvedBy)
      || !Number.isSafeInteger(reservation.testAuthorization.issuedAt)
      || !Number.isSafeInteger(reservation.testAuthorization.expiresAt))) throw new AutoRefreshLedgerError('V1_CONFLICT');
  const known = cost !== null;
  const result = await execute<string>(SETTLE_SCRIPT,
    [reservation.dayKey, ACCOUNT, reservation.id, dailyLedgerKey(), reservation.canaryKey ?? reservation.dayKey, reservation.monthKey,
      v1BindingKey(reservation.id), v1RunKey(binding), v1SettlementKey(binding),
      ...(reservation.testAuthorization ? [reservation.testAuthorization.key] : [])],
    [cost ?? reservation.credits, known ? 1 : 0, reservation.canaryKey ? 1 : 0, 1, v1Pending(reservation, binding),
      v1Settled(binding, receiptKey, cost), reservation.credits,
      reservation.testAuthorization ? 1 : 0, reservation.testAuthorization?.id ?? '',
      reservation.testAuthorization?.maxCredits ?? 0, reservation.testAuthorization?.maxRequests ?? 0,
      reservation.testAuthorization?.approvedBy ?? '', reservation.testAuthorization?.issuedAt ?? 0,
      reservation.testAuthorization?.expiresAt ?? 0]);
  if (result !== 'OK' && result !== 'EXISTING') throw new AutoRefreshLedgerError('V1_CONFLICT');
  return result === 'OK' ? 'SETTLED' as const : 'EXISTING' as const;
}
export async function verifyV1LedgerSettlement(
  binding: V1LedgerBinding & Readonly<{ receiptKey: string; cost: number }>,
  namespace: AcquisitionNamespace = PREFIX,
): Promise<boolean> {
  if (!validV1Binding(binding) || !/^[a-f0-9]{64}$/.test(binding.receiptKey)
    || !Number.isSafeInteger(binding.cost) || binding.cost < 0) return false;
  const script = `local value = redis.call('GET', KEYS[1])
if not value or redis.call('PTTL', KEYS[1]) ~= -1 or value ~= ARGV[1] then return 0 end
local run = redis.call('GET', KEYS[2])
if not run or redis.call('PTTL', KEYS[2]) ~= -1 or redis.call('GET', KEYS[3]) ~= run
  or redis.call('PTTL', KEYS[3]) ~= -1 or redis.call('EXISTS', KEYS[4]) ~= 0 then return 0 end
local ok, pending = pcall(cjson.decode, run)
if not ok or type(pending) ~= 'table' or pending.version ~= 1 or pending.runId ~= ARGV[2]
  or pending.planHash ~= ARGV[3] or pending.eventId ~= ARGV[4] or pending.pathHash ~= ARGV[5]
  or pending.reservationId ~= ARGV[6] then return 0 end
return 1`;
  const reservationId = `${namespace}reservation:${binding.reservationId}`;
  return Number(await execute<number>(script, [`${namespace}v1:settlement:${binding.runId}`, `${namespace}v1:run:${binding.runId}`,
    v1BindingKey(reservationId), reservationId],
    [v1Settled(binding, binding.receiptKey, binding.cost), binding.runId, binding.planHash, binding.eventId, binding.pathHash, binding.reservationId])) === 1;
}
export function createV1RunSettlementVerifier(binding: V1LedgerBinding) {
  if (!validV1Binding(binding)) throw new AutoRefreshLedgerError('V1_CONFLICT');
  const expected = Object.freeze(v1Identity(binding));
  return async (candidate: Readonly<{ runId: string; planHash: string; eventId: string; receiptKey: string; cost: number }>) => {
    if (!candidate || candidate.runId !== expected.runId || candidate.planHash !== expected.planHash || candidate.eventId !== expected.eventId) return false;
    return verifyV1LedgerSettlement({ ...expected, receiptKey: candidate.receiptKey, cost: candidate.cost });
  };
}
const COMPLETE_LOCAL_SCOPE_SCRIPT = `
if redis.call('PTTL', KEYS[1]) ~= -1 or redis.call('HGET', KEYS[1], 'pending') ~= ARGV[1]
  or redis.call('EXISTS', KEYS[2]) ~= 0 then return 'LOCAL_SCOPE' end
redis.call('HDEL', KEYS[1], 'pending')
return 'OK'`;
export async function completeLocalSlateScope(scopeSha256: string, reservation: DailyReservation) {
  if (!/^[a-f0-9]{64}$/.test(scopeSha256)) throw new AutoRefreshLedgerError('LOCAL_SCOPE');
  const result = await execute<string>(COMPLETE_LOCAL_SCOPE_SCRIPT, [`${PREFIX}local-scope:${scopeSha256}`, reservation.id], [reservation.id]);
  if (result !== 'OK') throw new AutoRefreshLedgerError('LOCAL_SCOPE');
}
export async function recordProviderRemaining(remaining: string | null) {
  if (remaining == null || !/^\d+$/.test(remaining) || !hasDurableKV()) return;
  const value = Number(remaining);
  if (!Number.isSafeInteger(value)) return;
  const result = await execute<string>(OBSERVE_SCRIPT, [ACCOUNT], [value, oddsProviderCredentialIdentity() ?? '']);
  if (result !== 'OK') throw new AutoRefreshLedgerError('PROVIDER_ACCOUNT_UNVERIFIED');
}
function lockKey(requestKey: string) {
  let identity = requestKey;
  try {
    const url = new URL(requestKey);
    url.searchParams.delete('apiKey');
    if (/\/events\/[^/]+\/odds$/.test(url.pathname)) url.search = '';
    for (const field of ['markets', 'regions', 'bookmakers']) {
      const value = url.searchParams.get(field);
      if (value) url.searchParams.set(field, [...new Set(value.split(','))].sort().join(','));
    }
    url.searchParams.sort();
    identity = url.toString();
  } catch {}
  return `${PREFIX}lock:${createHash('sha256').update(identity).digest('hex')}`;
}
export async function acquireRefreshLock(requestKey: string): Promise<string | null> {
  const owner = randomUUID();
  return await execute<string>(LOCK_SCRIPT, [lockKey(requestKey)], [owner, REFRESH_LOCK_TTL_MS]) === 'OK' ? owner : null;
}
export async function releaseRefreshLock(requestKey: string, owner: string) {
  await execute(UNLOCK_SCRIPT, [lockKey(requestKey)], [owner]);
}
