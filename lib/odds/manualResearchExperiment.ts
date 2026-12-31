import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const MANUAL_RESEARCH_EXPERIMENT_LIMITATION = 'Experimental claims do not reserve provider account credits, perform provider requests, or guarantee Redis persistence; callers must provision durable, non-evicting Redis and independently enforce account limits.';

export type ManualResearchRequest = Readonly<{
  sport: 'nba' | 'nfl';
  event: string;
  date: '2026-11-30';
  markets: readonly string[];
  regions: readonly string[];
  estimatedCredits: number;
}>;

export type ManualResearchScope = Readonly<{
  runId: string;
  expires: string;
  maxCredits: number;
  maxRequests: number;
  requests: readonly ManualResearchRequest[];
}>;

export type ManualResearchApproval = Readonly<{ scope: ManualResearchScope; signature: string }>;
export type ManualResearchRedis = Readonly<{
  eval: (script: string, keys: string[], args: string[]) => Promise<unknown>;
}>;

const DOMAIN = 'deepside:manual-research-experiment:v1:';
const KEY_PREFIX = `${DOMAIN}run:`;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const approvedNBAEvents = new Set(['162f2ba4faa79fcb40684730850ad756', 'de9f19b83a0f6edafafcecfa5b541362',
  'c0731b6c03ea0b01b78ee4293d1f0b9c', 'd9f21ab3a43255f67dd938ca8cb7fed9',
  '31e81e4a50181633553a1cc4f91472de', '8d7d3f1801bfae92801ef12a01683623', '6f9f1ab05990653e8c9b6dc806d9ecae']);
const approvedNBAPlayerMarkets = new Set(['player_points', 'player_rebounds', 'player_assists']);
const approvedNBAGameMarkets = new Set(['h2h', 'spreads', 'totals']);
const approvedNFLMarkets = new Set(['player_pass_yds', 'player_pass_attempts', 'player_pass_completions',
  'player_pass_tds', 'player_pass_interceptions', 'player_rush_yds', 'player_rush_attempts', 'player_rush_tds',
  'player_reception_yds', 'player_receptions', 'player_reception_tds', 'player_field_goals', 'player_kicking_points']);

function exactKeys(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function canonicalList(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100
    || value.some((entry, index) => typeof entry !== 'string' || !TOKEN.test(entry)
      || (index > 0 && value[index - 1] >= entry))) throw new Error('Invalid canonical list');
  return Object.freeze([...value]);
}

function canonicalScope(input: unknown): ManualResearchScope {
  if (!exactKeys(input, ['runId', 'expires', 'maxCredits', 'maxRequests', 'requests'])
    || typeof input.runId !== 'string' || !UUID_V4.test(input.runId)
    || typeof input.expires !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(input.expires)
    || !Number.isFinite(Date.parse(input.expires)) || new Date(input.expires).toISOString() !== input.expires
    || !Number.isSafeInteger(input.maxCredits) || (input.maxCredits as number) < 1 || (input.maxCredits as number) > 97
    || !Number.isSafeInteger(input.maxRequests) || (input.maxRequests as number) < 1 || (input.maxRequests as number) > 15
    || !Array.isArray(input.requests) || input.requests.length < 1 || input.requests.length > (input.maxRequests as number)) {
    throw new Error('Invalid experiment scope');
  }
  let credits = 0;
  let previous = '';
  const scopes = new Set<string>();
  const requests = input.requests.map((request: unknown): ManualResearchRequest => {
    if (!exactKeys(request, ['sport', 'event', 'date', 'markets', 'regions', 'estimatedCredits'])
      || (request.sport !== 'nba' && request.sport !== 'nfl')
      || typeof request.event !== 'string' || !TOKEN.test(request.event)
      || request.date !== '2026-11-30'
      || !Number.isSafeInteger(request.estimatedCredits) || (request.estimatedCredits as number) < 1
      || (request.estimatedCredits as number) > 97) throw new Error('Invalid experiment request');
    const result = Object.freeze({ sport: request.sport, event: request.event, date: request.date,
      markets: canonicalList(request.markets), regions: canonicalList(request.regions), estimatedCredits: request.estimatedCredits as number });
      const isNBA = result.sport === 'nba';
      if (isNBA ? !approvedNBAEvents.has(result.event)
        || JSON.stringify(result.regions) !== JSON.stringify(['us', 'us2'])
        || !(result.markets.every(market => approvedNBAPlayerMarkets.has(market))
          || result.markets.every(market => approvedNBAGameMarkets.has(market)))
        : result.event !== '2cdaecba7c0bff9b58a48a82e6ee17a7'
          || JSON.stringify(result.regions) !== JSON.stringify(['us'])
          || !result.markets.every(market => approvedNFLMarkets.has(market))) throw new Error('Request outside approved scope');
      if (result.estimatedCredits !== result.markets.length * result.regions.length) throw new Error('Invalid credit estimate');
      const category = isNBA && result.markets.every(market => approvedNBAGameMarkets.has(market)) ? 'game' : 'player';
      const requestGroup = `${result.sport}:${result.event}:${category}`;
      if (scopes.has(requestGroup)) throw new Error('Duplicate experiment event scope');
      scopes.add(requestGroup);
    const identity = JSON.stringify([result.sport, result.event, result.date, result.markets, result.regions]);
    if (previous && previous >= identity) throw new Error('Requests must be unique and canonical');
    previous = identity;
    credits += result.estimatedCredits;
    return result;
  });
  if (credits > (input.maxCredits as number)) throw new Error('Experiment credit limit exceeded');
  return Object.freeze({ runId: input.runId, expires: input.expires, maxCredits: input.maxCredits as number,
    maxRequests: input.maxRequests as number, requests: Object.freeze(requests) });
}

function mac(scope: ManualResearchScope, secret: string): Buffer {
  if (typeof secret !== 'string' || Buffer.byteLength(secret, 'utf8') < 32) throw new Error('Invalid signer secret');
  return createHmac('sha256', secret).update(DOMAIN).update(JSON.stringify(scope)).digest();
}

export function signManualResearchScope(scope: ManualResearchScope, secret: string): ManualResearchApproval {
  const snapshot = canonicalScope(scope);
  if (Date.parse(snapshot.expires) <= Date.now()) throw new Error('Experiment approval expired');
  return Object.freeze({ scope: snapshot, signature: mac(snapshot, secret).toString('hex') });
}

export function verifyManualResearchApproval(approval: ManualResearchApproval, secret: string): ManualResearchScope {
  if (!exactKeys(approval, ['scope', 'signature']) || typeof approval.signature !== 'string'
    || !/^[0-9a-f]{64}$/.test(approval.signature)) throw new Error('Invalid experiment approval');
  const scope = canonicalScope(approval.scope);
  const expected = mac(scope, secret);
  if (!timingSafeEqual(expected, Buffer.from(approval.signature, 'hex'))) throw new Error('Invalid experiment approval');
  if (Date.parse(scope.expires) <= Date.now()) throw new Error('Experiment approval expired');
  return scope;
}

const CREATE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'EXISTS' end
local now = redis.call('TIME')
if tonumber(ARGV[2]) <= tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000) then return 'EXPIRED' end
redis.call('HSET', KEYS[1], 'scope', ARGV[1], 'expires', ARGV[2], 'maxCredits', ARGV[3], 'maxRequests', ARGV[4], 'credits', '0', 'requests', '0', 'size', ARGV[5])
for index = 1, tonumber(ARGV[5]) do redis.call('HSET', KEYS[1], 'cost:' .. index, ARGV[5 + index]) end
return 'CREATED'
`;

const CLAIM_SCRIPT = `
if redis.call('TYPE', KEYS[1]).ok ~= 'hash' or redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_RUN' end
local values = redis.call('HMGET', KEYS[1], 'scope', 'expires', 'maxCredits', 'maxRequests', 'credits', 'requests', 'size', 'cost:' .. ARGV[2], 'claim:' .. ARGV[2])
if values[1] ~= ARGV[1] or values[2] ~= ARGV[3] or values[3] ~= ARGV[4] or values[4] ~= ARGV[5] or values[7] ~= ARGV[6] or values[8] ~= ARGV[7] then return 'INVALID_RUN' end
if values[9] then return 'ALREADY_CLAIMED' end
local now = redis.call('TIME')
if tonumber(values[2]) <= tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000) then return 'EXPIRED' end
local credits = tonumber(values[5])
local requests = tonumber(values[6])
if not credits or not requests or credits < 0 or requests < 0 or credits ~= math.floor(credits) or requests ~= math.floor(requests) then return 'INVALID_RUN' end
if credits + tonumber(values[8]) > tonumber(values[3]) or requests + 1 > tonumber(values[4]) then return 'LIMIT' end
redis.call('HSET', KEYS[1], 'claim:' .. ARGV[2], '1', 'credits', credits + tonumber(values[8]), 'requests', requests + 1)
return 'CLAIMED'
`;

function scopeHash(scope: ManualResearchScope): string {
  return createHash('sha256').update(DOMAIN).update(JSON.stringify(scope)).digest('hex');
}

async function evaluate(redis: ManualResearchRedis, script: string, key: string, args: string[], expected: string): Promise<void> {
  let result: unknown;
  try { result = await redis.eval(script, [key], args); }
  catch { throw new Error('Experiment storage outcome unknown; do not retry'); }
  if (result !== expected) throw new Error('Experiment operation denied; do not retry');
}

export async function createManualResearchRun(redis: ManualResearchRedis, approval: ManualResearchApproval, secret: string): Promise<void> {
  const scope = verifyManualResearchApproval(approval, secret);
  await evaluate(redis, CREATE_SCRIPT, KEY_PREFIX + scope.runId, [scopeHash(scope), String(Date.parse(scope.expires)),
    String(scope.maxCredits), String(scope.maxRequests), String(scope.requests.length), ...scope.requests.map(request => String(request.estimatedCredits))], 'CREATED');
}

export async function claimManualResearchRequest(redis: ManualResearchRedis, approval: ManualResearchApproval, secret: string, requestIndex: number): Promise<void> {
  const scope = verifyManualResearchApproval(approval, secret);
  if (!Number.isSafeInteger(requestIndex) || requestIndex < 0 || requestIndex >= scope.requests.length) throw new Error('Invalid experiment request index');
  await evaluate(redis, CLAIM_SCRIPT, KEY_PREFIX + scope.runId, [scopeHash(scope), String(requestIndex + 1), String(Date.parse(scope.expires)),
    String(scope.maxCredits), String(scope.maxRequests), String(scope.requests.length), String(scope.requests[requestIndex].estimatedCredits)], 'CLAIMED');
}