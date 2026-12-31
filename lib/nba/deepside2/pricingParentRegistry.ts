import { kvEval } from '../../storage/kv';
import { permanentPurchasedDateKey } from '../prediction/purchasedResearchIndex';

const parents = (date: string) => `deepside:nba:deepside2:pricing-parents:${date}`;
const cursor = (date: string) => `deepside:nba:deepside2:pricing-cursor:${date}`;
const revisions = (date: string) => `deepside:nba:deepside2:pricing-revisions:${date}`;
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
  && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;

export async function registerDeepside2PricingParent(date: string, jobId: string): Promise<void> {
  if (!validDate(date) || !/^[a-f0-9]{64}$/.test(jobId)) throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
  const result = await kvEval<number>("return redis.call('ZADD', KEYS[1], 'NX', 0, ARGV[1])",
    [parents(date)], [jobId]);
  if (result !== 0 && result !== 1) throw new Error('DEEPSIDE2_PRICING_PARENT_UNAVAILABLE');
}

const scan = `
local kind = redis.call('TYPE', KEYS[1]).ok
if kind ~= 'none' and kind ~= 'set' then return 'INVALID' end
local revision = redis.call('SCARD', KEYS[1])
if revision == 0 then return {0} end
local last = redis.call('GET', KEYS[3]) or ''
local lower = last == '' and '-' or '(' .. last
local ids = redis.call('ZRANGEBYLEX', KEYS[2], lower, '+', 'LIMIT', 0, 8)
if #ids < 8 then redis.call('SET', KEYS[3], '')
else redis.call('SET', KEYS[3], ids[#ids]) end
local result = {revision}
for _, id in ipairs(ids) do
  local processed = redis.call('HGET', KEYS[4], id)
  if processed and (not string.match(processed, '^%d+$') or tonumber(processed) > revision) then return 'INVALID' end
  if not processed or tonumber(processed) < revision then table.insert(result, id) end
end
return result`;

export async function nextDeepside2PricingParents(date: string): Promise<{ revision: number; jobIds: string[] }> {
  if (!validDate(date)) throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
  const result = await kvEval<unknown>(scan,
    [permanentPurchasedDateKey(date), parents(date), cursor(date), revisions(date)], []);
  if (!Array.isArray(result) || !Number.isSafeInteger(Number(result[0])) || Number(result[0]) < 0
    || result.slice(1).some(id => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))) {
    throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
  }
  return { revision: Number(result[0]), jobIds: result.slice(1) as string[] };
}

const mark = `
if not redis.call('ZSCORE', KEYS[1], ARGV[1]) then return 'INVALID' end
local count = redis.call('SCARD', KEYS[2])
local revision = tonumber(ARGV[2])
local previous = redis.call('HGET', KEYS[3], ARGV[1])
if not revision or revision < 1 or revision > count
  or (previous and (not string.match(previous, '^%d+$') or tonumber(previous) > count)) then return 'INVALID' end
if not previous or tonumber(previous) < revision then redis.call('HSET', KEYS[3], ARGV[1], revision) end
return 'OK'`;

export async function markDeepside2PricingParent(date: string, jobId: string, revision: number): Promise<void> {
  if (!validDate(date) || !/^[a-f0-9]{64}$/.test(jobId) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
  }
  const result = await kvEval<string>(mark, [parents(date), permanentPurchasedDateKey(date), revisions(date)], [jobId, revision]);
  if (result !== 'OK') throw new Error('DEEPSIDE2_PRICING_PARENT_INVALID');
}
