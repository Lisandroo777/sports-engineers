/**
 * Queue and permanent membership registry must change in the same Redis script.
 * Every queued job must also retain a permanent payload and active status.
 * The bounded, atomic legacy scan refuses migration when it cannot prove that
 * every legacy active job is still queued. Redis deployments that do not allow
 * scoped SCAN/dynamic key reads inside Lua fail closed instead of guessing.
 * This guard cannot detect a coordinated loss of all evidence or fence old
 * writers; it is not the acquisition/publication consistency protocol.
 */
export function v1SlateWorkerQueueGuard(queueKey: number, registryKey: number,
  activeStatuses: readonly string[], terminalStatuses: readonly string[], error: string) {
  const active = activeStatuses.map(status => `status == '${status}'`).join(' or ');
  const terminal = terminalStatuses.map(status => `status == '${status}'`).join(' or ');
  return `
local queueKey = KEYS[${queueKey}]
local registryKey = KEYS[${registryKey}]
local invalidQueue = '${error}'
local prefix = string.gsub(queueKey, ':queue$', ':job:')
if prefix == queueKey then return invalidQueue end
local queueTtl = redis.call('PTTL', queueKey)
if queueTtl ~= -1 and queueTtl ~= -2 then return invalidQueue end
if queueTtl == -1 and redis.call('TYPE', queueKey).ok ~= 'zset' then return invalidQueue end
local registryTtl = redis.call('PTTL', registryKey)
if registryTtl ~= -1 and registryTtl ~= -2 then return invalidQueue end
if registryTtl == -1 and redis.call('TYPE', registryKey).ok ~= 'hash' then return invalidQueue end
local function validId(id)
  return string.len(id) == 36 and string.match(id,
    '^[0-9a-f]+%-[0-9a-f]+%-4[0-9a-f]+%-[89ab][0-9a-f]+%-[0-9a-f]+$')
    and string.sub(id,9,9) == '-' and string.sub(id,14,14) == '-'
    and string.sub(id,19,19) == '-' and string.sub(id,24,24) == '-'
end
if registryTtl == -2 then
  local cursor = '0'
  local scans = 0
  local inspected = 0
  repeat
    scans = scans + 1
    if scans > 64 then return invalidQueue end
    local page = redis.call('SCAN', cursor, 'MATCH', prefix .. '*', 'COUNT', 100)
    cursor = page[1]
    for _, key in ipairs(page[2]) do
      inspected = inspected + 1
      if inspected > 2000 then return invalidQueue end
      local suffix = string.sub(key, string.len(prefix) + 1)
      local jobId = string.gsub(suffix, ':status$', '')
      if not validId(jobId) or (suffix ~= jobId and suffix ~= jobId .. ':status') then return invalidQueue end
      local jobKey = prefix .. jobId
      local statusKey = jobKey .. ':status'
      if redis.call('PTTL', jobKey) ~= -1 or redis.call('TYPE', jobKey).ok ~= 'string'
        or redis.call('PTTL', statusKey) ~= -1 or redis.call('TYPE', statusKey).ok ~= 'hash' then
        return invalidQueue
      end
      local status = redis.call('HGET', statusKey, 'status')
      local queued = redis.call('ZSCORE', queueKey, jobId)
      if ${active} then
        if not queued then return invalidQueue end
      elseif ${terminal} then
        if queued then return invalidQueue end
      else return invalidQueue end
    end
  until cursor == '0'
  if redis.call('ZCARD', queueKey) > 1000 then return invalidQueue end
  local members = redis.call('ZRANGE', queueKey, 0, -1)
  for _, jobId in ipairs(members) do
    if not validId(jobId) then return invalidQueue end
    local jobKey = prefix .. jobId
    local statusKey = jobKey .. ':status'
    if redis.call('PTTL', jobKey) ~= -1 or redis.call('TYPE', jobKey).ok ~= 'string'
      or redis.call('PTTL', statusKey) ~= -1 or redis.call('TYPE', statusKey).ok ~= 'hash' then
      return invalidQueue
    end
    local status = redis.call('HGET', statusKey, 'status')
    if not (${active}) then return invalidQueue end
  end
  redis.call('HSET', registryKey, 'version', '1')
  for _, jobId in ipairs(members) do redis.call('HSET', registryKey, 'j:' .. jobId, '1') end
end
if redis.call('HGET', registryKey, 'version') ~= '1' then return invalidQueue end
local count = redis.call('ZCARD', queueKey)
if count > 1000 or redis.call('HLEN', registryKey) ~= count + 1 then return invalidQueue end
local members = redis.call('ZRANGE', queueKey, 0, -1)
for _, jobId in ipairs(members) do
  if not validId(jobId) or redis.call('HGET', registryKey, 'j:' .. jobId) ~= '1' then return invalidQueue end
  local jobKey = prefix .. jobId
  local statusKey = jobKey .. ':status'
  if redis.call('PTTL', jobKey) ~= -1 or redis.call('TYPE', jobKey).ok ~= 'string'
    or redis.call('PTTL', statusKey) ~= -1 or redis.call('TYPE', statusKey).ok ~= 'hash' then
    return invalidQueue
  end
  local status = redis.call('HGET', statusKey, 'status')
  if not (${active}) then return invalidQueue end
end`;
}
