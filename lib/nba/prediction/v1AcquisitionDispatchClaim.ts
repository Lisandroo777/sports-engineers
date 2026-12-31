import { createHash } from 'node:crypto';

export type V1ExternallyVerifiedDispatch = Readonly<{
  planHash: string;
  eventId: string;
  requestPath: string;
  expiresAtMs: number;
}>;

export interface V1DispatchClaimRedis {
  execute(script: string, keys: string[], args: string[]): Promise<unknown>;
}

export const V1_DISPATCH_CLAIM_LIMITATIONS = 'Claim storage only: the caller must independently verify a trusted approval binding the plan hash, event, exact sanitized request path and expiry. This API does not verify approval or authorize dispatch. Redis persistence, non-eviction, access controls and no external deletion or expiry are required.';

const script = `-- nba-v1-acquisition-dispatch-claim
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'ALREADY_CLAIMED' end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if now >= tonumber(ARGV[2]) then return 'APPROVAL_EXPIRED' end
if not redis.call('SET', KEYS[1], ARGV[1], 'NX') then return 'ALREADY_CLAIMED' end
return 'CLAIMED'`;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function claimV1AcquisitionDispatch(redis: V1DispatchClaimRedis, verified: V1ExternallyVerifiedDispatch): Promise<void> {
  if (!verified || !/^[a-f0-9]{64}$/.test(verified.planHash) || !/^[a-f0-9]{32}$/.test(verified.eventId)
    || !Number.isSafeInteger(verified.expiresAtMs) || verified.expiresAtMs <= 0
    || typeof verified.requestPath !== 'string' || verified.requestPath.length > 4096) throw new Error('V1_DISPATCH_CLAIM_INVALID');
  const prefix = `/v4/sports/basketball_nba/events/${verified.eventId}/odds?`;
  if (!verified.requestPath.startsWith(prefix)) throw new Error('V1_DISPATCH_CLAIM_INVALID');
  const query = verified.requestPath.slice(prefix.length);
  const parts = query.split('&');
  if (parts.length !== 3 || new Set(parts.map(part => part.split('=')[0])).size !== 3
    || parts.some(part => !/^(regions|markets|oddsFormat)=[a-zA-Z0-9_,%.-]{1,2048}$/.test(part))) {
    throw new Error('V1_DISPATCH_CLAIM_INVALID');
  }
  const parameters = new URLSearchParams(query);
  if (parameters.toString() !== query || [...parameters.values()].some(value => !/^[a-zA-Z0-9_,.-]+$/.test(value))) {
    throw new Error('V1_DISPATCH_CLAIM_INVALID');
  }
  const pathHash = hash(verified.requestPath);
  const key = `nba:prediction:v1:acquisition-dispatch:${hash(JSON.stringify([verified.planHash, verified.eventId, pathHash]))}`;
  const record = JSON.stringify({ version: 1, planHash: verified.planHash, eventId: verified.eventId, pathHash });
  const result = await redis.execute(script, [key], [record, String(verified.expiresAtMs)]);
  if (result !== 'CLAIMED') throw new Error(result === 'ALREADY_CLAIMED' || result === 'APPROVAL_EXPIRED'
    ? `V1_DISPATCH_${result}` : 'V1_DISPATCH_CLAIM_UNCERTAIN');
}