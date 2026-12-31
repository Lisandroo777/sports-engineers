import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import { Socket } from 'node:net';
import { isAbsolute } from 'node:path';
import { ISOLATED_ACQUISITION_NAMESPACE as isolated, LEGACY_ACQUISITION_NAMESPACE as legacy,
  LEGACY_ACQUISITION_RETIRED_IDENTITY } from '../../storage/acquisitionNamespace';

const hex64 = /^[a-f0-9]{64}$/;
function fail(reason: string): never { throw new Error(`ISOLATED_REBIND_${reason}`); }
function localOnly() {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL
    || process.env.VERCEL_ENV === 'production') fail('LOCAL_ONLY');
}

/** No credentials, URLs, TCP transport, storage defaults or namespace initialization. */
export async function localCredentialRebindStorageBinding(socketPath: string): Promise<string> {
  localOnly();
  if (!isAbsolute(socketPath)) fail('STORAGE_UNVERIFIED');
  const path = await realpath(socketPath);
  const stat = await lstat(path);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) {
    fail('STORAGE_UNVERIFIED');
  }
  return createHash('sha256').update(`deepside-local-rebind-unix-v1:${path}:${stat.dev}:${stat.ino}`).digest('hex');
}

// One bounded RESP2 request at a time. Connection failures never trigger automatic retries.
async function localCommand(socketPath: string, binding: string, args: string[]): Promise<unknown> {
  if (!hex64.test(binding) || await localCredentialRebindStorageBinding(socketPath) !== binding) fail('STORAGE_UNVERIFIED');
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    let buffer = Buffer.alloc(0);
    let completed = false;
    const finish = (error?: Error, value?: unknown) => {
      if (completed) return;
      completed = true;
      socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    function parse(offset = 0): { value: unknown; next: number } | undefined {
      const end = buffer.indexOf('\r\n', offset);
      if (end < 0) return;
      const kind = buffer[offset];
      const text = buffer.toString('utf8', offset + 1, end);
      const next = end + 2;
      if (kind === 45) throw new Error('ISOLATED_REBIND_REDIS_ERROR');
      if (kind === 43) return { value: text, next };
      const n = Number(text);
      if (!Number.isSafeInteger(n)) fail('PROTOCOL_INVALID');
      if (kind === 58) return { value: n, next };
      if (n === -1) return { value: null, next };
      if (n < 0 || n > 16 * 1024 * 1024) fail('PROTOCOL_INVALID');
      if (kind === 36) {
        if (buffer.length < next + n + 2) return;
        if (buffer.toString('ascii', next + n, next + n + 2) !== '\r\n') fail('PROTOCOL_INVALID');
        return { value: buffer.toString('utf8', next, next + n), next: next + n + 2 };
      }
      if (kind === 42) {
        const values: unknown[] = [];
        let cursor = next;
        for (let i = 0; i < n; i++) {
          const item = parse(cursor);
          if (!item) return;
          values.push(item.value);
          cursor = item.next;
        }
        return { value: values, next: cursor };
      }
      fail('PROTOCOL_INVALID');
    }
    socket.setTimeout(10_000, () => finish(new Error('ISOLATED_REBIND_OUTCOME_UNKNOWN')));
    socket.on('error', () => finish(new Error('ISOLATED_REBIND_OUTCOME_UNKNOWN')));
    socket.on('close', () => finish(new Error('ISOLATED_REBIND_OUTCOME_UNKNOWN')));
    socket.on('data', chunk => {
      try {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 16 * 1024 * 1024) fail('RESPONSE_LIMIT');
        const response = parse();
        if (response) finish(undefined, response.value);
      } catch (error) { finish(error as Error); }
    });
    socket.connect({ path: socketPath }, () => {
      void (async () => {
        if (await localCredentialRebindStorageBinding(socketPath) !== binding) fail('STORAGE_UNVERIFIED');
        const parts = args.map(value => Buffer.from(value));
        socket.write(Buffer.concat([Buffer.from(`*${parts.length}\r\n`),
          ...parts.flatMap(part => [Buffer.from(`$${part.length}\r\n`), part, Buffer.from('\r\n')])]));
      })().catch(error => finish(error));
    });
  });
}

const SNAPSHOT = `
local function hex(value, length)
  return type(value) == 'string' and #value == length and string.match(value, '^[a-f0-9]+$') ~= nil
end
local function uint(value)
  return type(value) == 'string' and #value <= 16 and
    (value == '0' or string.match(value, '^[1-9]%d*$') ~= nil) and tonumber(value) <= 9007199254740991
end
local function snapshot(excluded)
  local seen, keys = {}, {}
  local pages, bytes = 0, 0
  for _, prefix in ipairs({'${legacy}', '${isolated}'}) do
    local cursor = '0'
    repeat
      local page = redis.call('SCAN', cursor, 'MATCH', prefix .. '*', 'COUNT', 500)
      pages = pages + 1
      if pages > 10000 then return nil, 'SCAN_LIMIT' end
      for _, key in ipairs(page[2]) do
        if key ~= excluded and not seen[key] then
          seen[key] = true
          table.insert(keys, key)
          if #keys > 50000 then return nil, 'SCAN_LIMIT' end
        end
      end
      cursor = page[1]
    until cursor == '0'
  end
  table.sort(keys)
  local items = {}
  for _, key in ipairs(keys) do
    if redis.call('PTTL', key) ~= -1 then return nil, 'EXPIRING_OR_ACTIVE' end
    local dump = redis.call('DUMP', key)
    bytes = bytes + #key + #dump
    if bytes > 16 * 1024 * 1024 then return nil, 'SCAN_LIMIT' end
    table.insert(items, #key .. ':' .. key .. ':' .. redis.sha1hex(dump))
  end
  return redis.sha1hex(table.concat(items, '\\n')), keys
end
`;

export const INSPECT_ISOLATED_REBIND_SCRIPT = `${SNAPSHOT}
local digest, keys = snapshot(KEYS[1])
return digest or keys`;

/**
 * Only account identity/remaining/observed and rebind linkage change. Audit and a
 * staging copy are prepared before the final RENAME (Lua errors do not roll back).
 * Existing staging evidence fails closed; it is never automatically discarded.
 */
export const REBIND_ISOLATED_CREDENTIAL_SCRIPT = `${SNAPSHOT}
if #KEYS ~= 3 or KEYS[1] ~= '${isolated}account' or
  KEYS[2] ~= '${isolated}admin:credential-rebind:' .. ARGV[1] or
  KEYS[3] ~= KEYS[2] .. ':staging' or not hex(ARGV[1], 64) then return 'INPUT_INVALID' end
local ok, request = pcall(cjson.decode, ARGV[2])
if not ok or type(request) ~= 'table' or request.action ~= 'administrative-local-credential-rebind-v1'
  or request.auditId ~= ARGV[1] or request.reason ~= 'credential-rotation'
  or not hex(request.approvedBy, 64) or not hex(request.storageBinding, 64)
  or not hex(request.expectedSnapshot, 40) or not hex(request.expectedOldIdentity, 64)
  or not hex(request.expectedNewIdentity, 64) or request.expectedOldIdentity == request.expectedNewIdentity
  or not hex(ARGV[3], 64) then return 'INPUT_INVALID' end
local observation = request.observation
if type(observation) ~= 'table' or observation.verified ~= true or observation.requestsLast ~= 0
  or observation.providerIdentity ~= request.expectedNewIdentity or not hex(observation.evidenceSHA256, 64)
  or not uint(observation.remaining) or not uint(observation.observedAt) then return 'BALANCE_UNVERIFIED' end
local digest, keys = snapshot(KEYS[2])
if not digest then return keys end
if redis.call('EXISTS', KEYS[3]) ~= 0 then return 'STAGING_CONFLICT' end
if redis.call('EXISTS', KEYS[2]) ~= 0 then
  if redis.call('TYPE', KEYS[2]).ok ~= 'string' or redis.call('PTTL', KEYS[2]) ~= -1 then return 'AUDIT_CONFLICT' end
  local valid, audit = pcall(cjson.decode, redis.call('GET', KEYS[2]))
  if not valid or type(audit) ~= 'table' or audit.request ~= ARGV[2] or audit.requestSHA256 ~= ARGV[3]
    or audit.afterSnapshot ~= digest or redis.call('TYPE', KEYS[1]).ok ~= 'hash'
    or redis.call('HGET', KEYS[1], 'providerIdentity') ~= request.expectedNewIdentity
    or redis.call('HGET', KEYS[1], 'credentialRebindAudit') ~= KEYS[2] then return 'AUDIT_CONFLICT' end
  return 'ALREADY_REBOUND'
end
if digest ~= request.expectedSnapshot then return 'CONCURRENT_CHANGE' end
local now = tonumber(redis.call('TIME')[1])
local observed = tonumber(observation.observedAt)
if observed > now or now - observed > 300 then return 'BALANCE_STALE' end
local persistence = redis.call('INFO', 'persistence')
if not string.find(persistence, 'aof_enabled:1\\r\\n', 1, true)
  or not string.find(persistence, 'aof_last_write_status:ok\\r\\n', 1, true) then return 'STORAGE_NOT_DURABLE' end
if redis.call('TYPE', KEYS[1]).ok ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1 then return 'ACCOUNT_INVALID' end
if redis.call('HGET', KEYS[1], 'providerIdentity') ~= request.expectedOldIdentity then return 'IDENTITY_MISMATCH' end
if not uint(redis.call('HGET', KEYS[1], 'remaining')) or
  not uint(redis.call('HGET', KEYS[1], 'observed')) then return 'ACCOUNT_INVALID' end
local oldIdentity = redis.call('HGET', KEYS[1], 'legacyProviderIdentity')
if redis.call('HGET', KEYS[1], 'migrationVersion') ~= '1' or not hex(oldIdentity, 64)
  or not uint(redis.call('HGET', KEYS[1], 'migrationAt')) or
  not uint(redis.call('HGET', KEYS[1], 'legacyMonthSpent')) or
  not uint(redis.call('HGET', KEYS[1], 'legacyDaySpent')) or
  not uint(redis.call('HGET', KEYS[1], 'legacyDayActual')) then return 'MIGRATION_INVALID' end
local fence = '${legacy}account'
local archive = fence .. ':retired:v1'
if redis.call('TYPE', fence).ok ~= 'string' or redis.call('GET', fence) ~= '${LEGACY_ACQUISITION_RETIRED_IDENTITY}'
  or redis.call('TYPE', archive).ok ~= 'hash' or redis.call('HGET', archive, 'providerIdentity') ~= oldIdentity then
  return 'FENCE_INVALID'
end
local function identity(value)
  if type(value) ~= 'table' or value.version ~= 1 or not hex(value.planHash, 64)
    or not hex(value.eventId, 32) or not hex(value.pathHash, 64) then return false end
  for _, field in ipairs({'runId', 'reservationId'}) do
    local id = value[field]
    if type(id) ~= 'string' or #id ~= 36 or string.sub(id, 9, 9) ~= '-'
      or string.sub(id, 14, 14) ~= '-' or string.sub(id, 19, 19) ~= '-'
      or string.sub(id, 24, 24) ~= '-' or not hex(string.gsub(id, '-', ''), 32) then return false end
  end
  return true
end
local function settled(key, prefix)
  if redis.call('TYPE', key).ok ~= 'string' or redis.call('PTTL', key) ~= -1 then return false end
  local raw = redis.call('GET', key)
  local valid, binding = pcall(cjson.decode, raw)
  if not valid or not identity(binding) then return false end
  local reservation = prefix .. 'reservation:' .. binding.reservationId
  local run = prefix .. 'v1:run:' .. binding.runId
  local settlement = prefix .. 'v1:settlement:' .. binding.runId
  if key ~= reservation .. ':v1-binding' or redis.call('EXISTS', reservation) ~= 0
    or redis.call('TYPE', run).ok ~= 'string' or redis.call('PTTL', run) ~= -1 or redis.call('GET', run) ~= raw
    or redis.call('TYPE', settlement).ok ~= 'string' or redis.call('PTTL', settlement) ~= -1 then return false end
  local decoded, receipt = pcall(cjson.decode, redis.call('GET', settlement))
  if not decoded or not identity(receipt) or not hex(receipt.receiptKey, 64)
    or type(receipt.cost) ~= 'number' or receipt.cost < 0 or receipt.cost > 9007199254740991
    or receipt.cost ~= math.floor(receipt.cost) then return false end
  for _, field in ipairs({'runId', 'reservationId', 'planHash', 'eventId', 'pathHash'}) do
    if receipt[field] ~= binding[field] then return false end
  end
  return true
end
for _, key in ipairs(keys) do
  local prefix = string.sub(key, 1, #('${legacy}')) == '${legacy}' and '${legacy}' or '${isolated}'
  local suffix = string.sub(key, #prefix + 1)
  local kind = redis.call('TYPE', key).ok
  if key == fence then
    -- Verified retired sentinel.
  elseif string.match(suffix, '^reservation:') then
    if not settled(key, prefix) then return 'PENDING_OR_UNKNOWN' end
  elseif string.match(suffix, '^v1:run:') or string.match(suffix, '^v1:settlement:') then
    if kind ~= 'string' then return 'PENDING_OR_UNKNOWN' end
    local decoded, value = pcall(cjson.decode, redis.call('GET', key))
    if not decoded or not identity(value) or
      (key ~= prefix .. 'v1:run:' .. value.runId and key ~= prefix .. 'v1:settlement:' .. value.runId)
      or not settled(prefix .. 'reservation:' .. value.reservationId .. ':v1-binding', prefix) then return 'PENDING_OR_UNKNOWN' end
  elseif string.match(suffix, '^local%-event:') then
    if kind ~= 'string' then return 'PENDING_OR_UNKNOWN' end
    local target = redis.call('GET', key)
    if string.sub(target, 1, #prefix + 12) ~= prefix .. 'reservation:'
      or not settled(target .. ':v1-binding', prefix) then return 'PENDING_OR_UNKNOWN' end
  elseif string.match(suffix, '^recurring%-date:') then
    if kind ~= 'string' or not hex(redis.call('GET', key), 64) then return 'PENDING_OR_UNKNOWN' end
  elseif string.match(suffix, '^admin:credential%-rebind:') then
    if kind ~= 'string' then return 'AUDIT_CONFLICT' end
    local decoded, audit = pcall(cjson.decode, redis.call('GET', key))
    if not decoded or type(audit) ~= 'table' or audit.version ~= 1 or not hex(audit.requestSHA256, 64)
      or not hex(audit.afterSnapshot, 40) then return 'AUDIT_CONFLICT' end
  elseif suffix == 'account' or suffix == 'account:retired:v1'
    or string.match(suffix, '^day:%d%d%d%d%-%d%d%-%d%d$')
    or string.match(suffix, '^month:%d%d%d%d%-%d%d$')
    or string.match(suffix, '^canary:') or string.match(suffix, '^local%-scope:')
    or string.match(suffix, '^v1:test%-authorization:') then
    if kind ~= 'hash' then return 'ACCOUNT_INVALID' end
    local fields = redis.call('HGETALL', key)
    for i = 1, #fields, 2 do
      local field, value = fields[i], fields[i + 1]
      if field == 'pending' or field == 'requestPending' or field == 'unknown' or field == 'uncertain' then
        if value ~= '0' or (field == 'pending' and string.match(suffix, '^local%-scope:')) then return 'PENDING_OR_UNKNOWN' end
      elseif field == 'spent' or field == 'actual' or field == 'reserved' or field == 'requests'
        or field == 'remaining' or field == 'observed' or field == 'rateCount' or field == 'rateWindow' then
        if not uint(value) then return 'ACCOUNT_INVALID' end
      end
    end
  else
    return 'UNKNOWN_ACTIVITY'
  end
end
if redis.call('HGET', KEYS[1], 'pending') ~= '0' or
  (redis.call('HGET', archive, 'pending') or '0') ~= '0' then return 'PENDING_OR_UNKNOWN' end
local before = redis.call('HGETALL', KEYS[1])
if redis.call('COPY', KEYS[1], KEYS[3]) ~= 1 then return 'STAGING_CONFLICT' end
redis.call('HSET', KEYS[3], 'providerIdentity', request.expectedNewIdentity, 'remaining', observation.remaining,
  'observed', observation.observedAt, 'credentialRebindAudit', KEYS[2], 'credentialRebindAt', tostring(now))
-- Compute the post-commit digest without changing the authoritative account yet.
local items = {}
for _, key in ipairs(keys) do
  local dump = key == KEYS[1] and redis.call('DUMP', KEYS[3]) or redis.call('DUMP', key)
  table.insert(items, #key .. ':' .. key .. ':' .. redis.sha1hex(dump))
end
local audit = cjson.encode({version=1, request=ARGV[2], requestSHA256=ARGV[3], at=tostring(now),
  beforeAccount=before, beforeSnapshot=digest, afterSnapshot=redis.sha1hex(table.concat(items, '\\n'))})
redis.call('SET', KEYS[2], audit, 'NX')
redis.call('RENAME', KEYS[3], KEYS[1])
return 'REBOUND'`;

export type LocalRebindStorage = Readonly<{ socketPath: string; expectedStorageBinding: string }>;
export type CredentialRebindRequest = Readonly<{
  action: 'administrative-local-credential-rebind-v1';
  auditId: string;
  approvedBy: string;
  reason: 'credential-rotation';
  expectedOldIdentity: string;
  expectedNewIdentity: string;
  expectedSnapshot: string;
  observation: Readonly<{ verified: true; providerIdentity: string; remaining: number;
    observedAt: number; requestsLast: 0; evidenceSHA256: string }>;
}>;
const auditKey = (id: string) => `${isolated}admin:credential-rebind:${id}`;

/** Read-only CAS preparation; auditId must be the same for inspection, execution and retry. */
export async function inspectLocalCredentialRebind(storage: LocalRebindStorage, auditId: string): Promise<string> {
  if (!hex64.test(auditId)) fail('INPUT_INVALID');
  const value = await localCommand(storage.socketPath, storage.expectedStorageBinding,
    ['EVAL_RO', INSPECT_ISOLATED_REBIND_SCRIPT, '1', auditKey(auditId)]);
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) fail(typeof value === 'string' ? value : 'INSPECTION_FAILED');
  return value;
}

/** Explicit administrative API, deliberately not imported by any worker or website. */
export async function rebindLocalIsolatedCredential(
  storage: LocalRebindStorage, input: CredentialRebindRequest,
): Promise<'REBOUND' | 'ALREADY_REBOUND'> {
  localOnly();
  const observation = input.observation;
  if (input.action !== 'administrative-local-credential-rebind-v1' || input.reason !== 'credential-rotation'
    || ![input.auditId, input.approvedBy, input.expectedOldIdentity, input.expectedNewIdentity,
      observation?.providerIdentity, observation?.evidenceSHA256].every(value => typeof value === 'string' && hex64.test(value))
    || !/^[a-f0-9]{40}$/.test(input.expectedSnapshot) || input.expectedOldIdentity === input.expectedNewIdentity) fail('INPUT_INVALID');
  if (observation.verified !== true || observation.requestsLast !== 0
    || observation.providerIdentity !== input.expectedNewIdentity
    || !Number.isSafeInteger(observation.remaining) || observation.remaining < 0
    || !Number.isSafeInteger(observation.observedAt) || observation.observedAt < 0) fail('BALANCE_UNVERIFIED');
  const config = await localCommand(storage.socketPath, storage.expectedStorageBinding,
    ['CONFIG', 'GET', 'appendonly', 'appendfsync', 'maxmemory-policy']);
  if (!Array.isArray(config)) fail('STORAGE_NOT_DURABLE');
  const settings = new Map<string, unknown>();
  for (let i = 0; i < config.length; i += 2) settings.set(String(config[i]), config[i + 1]);
  if (settings.get('appendonly') !== 'yes' || settings.get('appendfsync') !== 'always'
    || settings.get('maxmemory-policy') !== 'noeviction') fail('STORAGE_NOT_DURABLE');
  // Canonical, bounded, allowlisted fields only: no arbitrary strings or secret material.
  const request = JSON.stringify({ action: input.action, auditId: input.auditId, approvedBy: input.approvedBy,
    reason: input.reason, storageBinding: storage.expectedStorageBinding, expectedOldIdentity: input.expectedOldIdentity,
    expectedNewIdentity: input.expectedNewIdentity, expectedSnapshot: input.expectedSnapshot,
    observation: { verified: true, providerIdentity: observation.providerIdentity, remaining: String(observation.remaining),
      observedAt: String(observation.observedAt), requestsLast: 0, evidenceSHA256: observation.evidenceSHA256 } });
  const result = await localCommand(storage.socketPath, storage.expectedStorageBinding,
    ['EVAL', REBIND_ISOLATED_CREDENTIAL_SCRIPT, '3', `${isolated}account`, auditKey(input.auditId),
      `${auditKey(input.auditId)}:staging`, input.auditId, request, createHash('sha256').update(request).digest('hex')]);
  if (result !== 'REBOUND' && result !== 'ALREADY_REBOUND') fail(typeof result === 'string' ? result : 'OUTCOME_UNKNOWN');
  return result;
}

export const LOCAL_CREDENTIAL_REBIND_LIMITATIONS =
  'Caller attests authentic zero-credit evidence; this module cannot verify provider or archive authenticity. ' +
  'Only a private, owner-controlled local Redis Unix socket with AOF always/noeviction is supported. ' +
  'External administrative storage/configuration tampering is outside this trust boundary. ' +
  'Unknown key families, expiring evidence, incomplete settlements and changed snapshots fail closed. ' +
  'Retry requires the identical request, socket binding and unchanged post-commit ledger; restart/replacement ' +
  'or later activity requires manual audit review, never automatic recovery. No dispatch authorization is granted.';
