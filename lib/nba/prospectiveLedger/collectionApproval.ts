import { timingSafeEqual } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { NBA_PRIORITY_ACQUISITION_MARKETS } from '../fullSlateScope';

export const COLLECTION_APPROVAL_KEY = 'nba-v2-collection:v1:approval';
export const COLLECTION_BUDGET_KEY = 'nba-v2-collection:v1:budget';
export const COLLECTION_WINDOW_MS = 30 * 86400000;
export const COLLECTION_MARKETS = NBA_PRIORITY_ACQUISITION_MARKETS;
export const COLLECTION_CREDITS_PER_GAME = COLLECTION_MARKETS.length * 2;
export interface CollectionApproval { id: string; startsAt: number; endsAt: number; }
export type CollectionApprovalStatus = { status: string; approval?: CollectionApproval; reservedCredits?: number; dailyReservedCredits?: number };

const VALIDATE = `
local raw = redis.call('GET', KEYS[1])
if not raw then return cjson.encode({status='MISSING_APPROVAL'}) end
local ok, approval = pcall(cjson.decode, raw)
if not ok or type(approval) ~= 'table' or type(approval.id) ~= 'string' or not string.match(approval.id, '^[%w_-]+$')
  or #approval.id < 8 or #approval.id > 80 or type(approval.startsAt) ~= 'number' or type(approval.endsAt) ~= 'number'
  or approval.startsAt ~= math.floor(approval.startsAt) or approval.endsAt ~= math.floor(approval.endsAt)
  or approval.endsAt <= approval.startsAt or approval.endsAt - approval.startsAt > 2592000000
  then return cjson.encode({status='INVALID_APPROVAL'}) end
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if now < approval.startsAt then return cjson.encode({status='NOT_STARTED',approval=approval}) end
if now >= approval.endsAt then return cjson.encode({status='EXPIRED',approval=approval}) end
local day = tostring(math.floor(now / 86400000))
local daily = tonumber(redis.call('HGET', KEYS[2], 'day:' .. day) or '0')
local total = tonumber(redis.call('HGET', KEYS[2], 'total') or '0')
if not daily or not total or daily < 0 or total < 0 then return cjson.encode({status='INVALID_BUDGET'}) end
`;

export const COLLECTION_STATUS_SCRIPT = `${VALIDATE}
return cjson.encode({status='ACTIVE',approval=approval,reservedCredits=total,dailyReservedCredits=daily})`;

export const COLLECTION_REVOKE_SCRIPT = `${VALIDATE}
if approval.id ~= ARGV[1] then return cjson.encode({status='APPROVAL_ID_MISMATCH'}) end
if now <= approval.startsAt then return cjson.encode({status='REVOCATION_NOT_YET_SAFE'}) end
if redis.call('EXISTS', KEYS[3]) == 1 then return cjson.encode({status='REVOCATION_ALREADY_RECORDED'}) end
local originalEndsAt = approval.endsAt
approval.endsAt = now
redis.call('SET', KEYS[3], cjson.encode({approvalId=approval.id,revokedAt=now,originalEndsAt=originalEndsAt,originalApprovalJson=raw}))
redis.call('SET', KEYS[1], cjson.encode(approval))
return cjson.encode({status='REVOKED',approvalId=approval.id,revokedAt=now,originalEndsAt=originalEndsAt})`;

export type CollectionRevocationResult = { status: 'REVOKED'; approvalId: string; revokedAt: number; originalEndsAt: number };

export async function revokeNBACollectionApproval(expectedApprovalId: string): Promise<CollectionRevocationResult> {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(expectedApprovalId)) throw new Error('Exact approval ID required for revocation.');
  const result = JSON.parse(await kvEval<string>(COLLECTION_REVOKE_SCRIPT,
    [COLLECTION_APPROVAL_KEY, COLLECTION_BUDGET_KEY, `nba-v2-collection:v1:revocation:${expectedApprovalId}`],
    [expectedApprovalId])) as { status: string } & Partial<CollectionRevocationResult>;
  if (result.status !== 'REVOKED') throw new Error(`Collection revocation rejected: ${result.status}`);
  return result as CollectionRevocationResult;
}

export const COLLECTION_RESERVE_SCRIPT = `${VALIDATE}
if approval.id ~= ARGV[1] then return cjson.encode({status='APPROVAL_CHANGED'}) end
if now >= tonumber(ARGV[3]) then return cjson.encode({status='ACQUISITION_WINDOW_CLOSED'}) end
if redis.call('HEXISTS', KEYS[2], 'game:' .. ARGV[2]) == 1 then return cjson.encode({status='GAME_ALREADY_RESERVED'}) end
if daily + ${COLLECTION_CREDITS_PER_GAME} > 90 then return cjson.encode({status='DAILY_COLLECTION_CAP'}) end
if total + ${COLLECTION_CREDITS_PER_GAME} > 2700 then return cjson.encode({status='WINDOW_COLLECTION_CAP'}) end
redis.call('HINCRBY', KEYS[2], 'day:' .. day, ${COLLECTION_CREDITS_PER_GAME})
redis.call('HINCRBY', KEYS[2], 'total', ${COLLECTION_CREDITS_PER_GAME})
redis.call('HSET', KEYS[2], 'game:' .. ARGV[2], cjson.encode({approvalId=approval.id,at=now,credits=${COLLECTION_CREDITS_PER_GAME}}))
return cjson.encode({status='RESERVED',approval=approval,reservedCredits=total+${COLLECTION_CREDITS_PER_GAME},dailyReservedCredits=daily+${COLLECTION_CREDITS_PER_GAME}})`;

export const COLLECTION_CONFIGURE_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then return 'ALREADY_CONFIGURED' end
local now = tonumber(redis.call('TIME')[1]) * 1000
if tonumber(ARGV[2]) < now or tonumber(ARGV[3]) <= tonumber(ARGV[2])
  or tonumber(ARGV[3]) - tonumber(ARGV[2]) > 2592000000 then return 'INVALID_WINDOW' end
redis.call('SET', KEYS[1], ARGV[1])
return 'CONFIGURED'`;

export async function provisionNBACollectionApproval(approval: CollectionApproval) {
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(approval.id) || !Number.isSafeInteger(approval.startsAt) || !Number.isSafeInteger(approval.endsAt)
    || approval.endsAt <= approval.startsAt || approval.endsAt - approval.startsAt > COLLECTION_WINDOW_MS)
    throw new Error('Invalid collection approval window.');
  return kvEval<string>(COLLECTION_CONFIGURE_SCRIPT, [COLLECTION_APPROVAL_KEY],
    [JSON.stringify(approval), approval.startsAt, approval.endsAt]);
}

export async function getNBACollectionApproval(): Promise<CollectionApprovalStatus> {
  try { return JSON.parse(await kvEval<string>(COLLECTION_STATUS_SCRIPT, [COLLECTION_APPROVAL_KEY, COLLECTION_BUDGET_KEY], [])); }
  catch { return { status: 'APPROVAL_STORAGE_UNAVAILABLE' }; }
}

export async function reserveNBACollectionAttempt(approvalId: string, gameId: string, latestStart: string) {
  if (!/^\d{1,20}$/.test(gameId) || !Number.isFinite(Date.parse(latestStart))) throw new Error('Invalid collection reservation identity.');
  const result = JSON.parse(await kvEval<string>(COLLECTION_RESERVE_SCRIPT, [COLLECTION_APPROVAL_KEY, COLLECTION_BUDGET_KEY],
    [approvalId, gameId, Date.parse(latestStart)])) as CollectionApprovalStatus;
  if (result.status !== 'RESERVED') throw new Error(`Collection admission blocked: ${result.status}`);
  return result;
}

export function collectionWorkerAuthorized(authorization: string | null) {
  const expected = process.env.NBA_COLLECTION_WORKER_SECRET?.trim();
  const supplied = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!expected || expected.length < 32 || !supplied) return false;
  const expectedBytes = Buffer.from(expected);
  const suppliedBytes = Buffer.from(supplied);
  return expectedBytes.length === suppliedBytes.length && timingSafeEqual(expectedBytes, suppliedBytes);
}