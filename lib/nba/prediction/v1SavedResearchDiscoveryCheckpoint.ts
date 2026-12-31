import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { withCachedOddsOnly } from '../../odds/client';
import { getResearchSession } from '../../ai/agent/sessionStore';
import { discoverSavedNBAResearch } from '../discoverSavedResearch';
import { nbaResearchFilterError, normalizeNBAResearchFilter, type NBAResearchFilter } from '../researchMarkets';
import { v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';
import { recoverV1UnindexedAcquisitions } from './v1AcquisitionRecovery';
import { withV1NoPaidDiscoveryTransport } from './v1DiscoveryProducerServer';
import { withV1ResearchReadConsistency } from './v1ResearchReadConsistency';

export type V1SavedDiscoveryScope = { version: 1; date: string; query: string; markets: string[];
  filter: NBAResearchFilter; selectedGameIds?: string[] };
type ResultStatus = 'NONE' | 'CLARIFY' | 'NO_MATCH' | 'FOUND' | 'CURRENT' |
  'PENDING_RECONCILIATION' | 'RECONCILIATION_FAILED' | 'QUOTE_REFRESH_REQUIRED';
type Checkpoint = { version: 1; scope: V1SavedDiscoveryScope; status: ResultStatus; resultHash: string };

const key = (id: string) => `nba:prediction:v1:slate-saved-discovery:${id}`;
const write = `-- nba-v1-saved-discovery-checkpoint
${v1RunLeaseGuardLua(2, 1, 2)}
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'EXISTS' end
redis.call('SET', KEYS[1], ARGV[3])
return 'CREATED'`;
const read = `-- nba-v1-saved-discovery-read
local value = redis.call('GET', KEYS[1])
if not value then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID' end
return value`;

function signature(id: string, payload: string) {
  const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!secret || secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) throw new Error('V1_SAVED_DISCOVERY_NOT_CONFIGURED');
  return createHmac('sha256', secret).update(`nba-v1-saved-discovery:${id}:${payload}`).digest('hex');
}

export function validV1SavedDiscoveryFilter(filter: NBAResearchFilter) {
  try {
    return !!filter && typeof filter === 'object' && !Array.isArray(filter)
      && Object.keys(filter).every(name => ['marketIds', 'sides', 'ranking', 'playerName', 'minOdds', 'maxOdds'].includes(name))
      && nbaResearchFilterError(filter) === null
      && JSON.stringify(normalizeNBAResearchFilter(filter)) === JSON.stringify(filter)
      && JSON.stringify(filter).length <= 4096;
  } catch { return false; }
}

function statusOf(result: Awaited<ReturnType<typeof discoverSavedNBAResearch>>): ResultStatus {
  if (!result) return 'NONE';
  if (['CLARIFY', 'NO_MATCH', 'FOUND', 'CURRENT', 'PENDING_RECONCILIATION', 'RECONCILIATION_FAILED',
    'QUOTE_REFRESH_REQUIRED'].includes(result.status)) return result.status as ResultStatus;
  throw new Error('V1_SAVED_DISCOVERY_RESULT_INVALID');
}

async function discover(scope: V1SavedDiscoveryScope) {
  return withCachedOddsOnly(() => withV1NoPaidDiscoveryTransport(async () => {
    const verify = async () => {
      const reconciliation = await recoverV1UnindexedAcquisitions(scope.date);
      if (reconciliation.failedGames.length) throw new Error('NBA_ACQUISITION_RECONCILIATION_FAILED');
      if (reconciliation.pendingGames.length) throw new Error('NBA_ACQUISITION_RECONCILIATION_REQUIRED');
    };
    await verify();
    const result = await discoverSavedNBAResearch(scope.query, scope.date, scope.filter);
    await verify();
    return result;
  }));
}

async function resultHash(result: Awaited<ReturnType<typeof discoverSavedNBAResearch>>) {
  let fingerprint: unknown = result;
  if (result?.status === 'FOUND' || result?.status === 'CURRENT') {
    const session = result.status === 'CURRENT' ? result.session : await getResearchSession(result.id);
    if (!session) throw new Error('V1_SAVED_DISCOVERY_RESULT_INVALID');
    fingerprint = { status: result.status, games: result.games, candidates: result.candidates,
      discovery: session.nbaV1Discovery, historical: session.nbaHistoricalCapture,
      scopeGameIds: session.scopeGameIds, coverage: session.toolMeta.nbaGameCoverage,
      candidateIds: session.candidates.map(item => item.candidateId),
      presentationIds: (session.nbaPresentationResearch ?? []).map(item => item.candidateId),
      gameCandidateIds: (session.gameCandidates ?? []).map(item => item.candidateId) };
  }
  const serialized = JSON.stringify(fingerprint);
  if (!serialized || serialized.length > 1_000_000) throw new Error('V1_SAVED_DISCOVERY_RESULT_INVALID');
  return createHash('sha256').update(serialized).digest('hex');
}

export async function readV1SavedDiscoveryCheckpoint(id: string, scope: V1SavedDiscoveryScope): Promise<Checkpoint | null> {
  const raw = await kvEval<unknown>(read, [key(id)], []);
  if (raw === null || raw === false) return null;
  if (typeof raw !== 'string' || raw.length > 12000) throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
  const envelope: unknown = JSON.parse(raw);
  if (!envelope || typeof envelope !== 'object' || !('payload' in envelope) || !('signature' in envelope)
    || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)
    || !timingSafeEqual(Buffer.from(signature(id, envelope.payload), 'hex'), Buffer.from(envelope.signature, 'hex'))) {
    throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
  }
  const checkpoint = JSON.parse(envelope.payload) as Checkpoint;
  if (!checkpoint || checkpoint.version !== 1 || JSON.stringify(checkpoint.scope) !== JSON.stringify(scope)
    || typeof checkpoint.resultHash !== 'string' || !/^[a-f0-9]{64}$/.test(checkpoint.resultHash)
    || !['NONE', 'CLARIFY', 'NO_MATCH', 'FOUND', 'CURRENT', 'PENDING_RECONCILIATION', 'RECONCILIATION_FAILED',
      'QUOTE_REFRESH_REQUIRED'].includes(checkpoint.status)) throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
  return checkpoint;
}

export async function createV1SavedDiscoveryCheckpoint(id: string, scope: V1SavedDiscoveryScope, leaseId: string,
  ownership: V1RunLeaseOwnership) {
  return withV1ResearchReadConsistency(scope.date, () => createCheckpoint(id, scope, leaseId, ownership));
}

async function createCheckpoint(id: string, scope: V1SavedDiscoveryScope, leaseId: string,
  ownership: V1RunLeaseOwnership) {
  const existing = await readV1SavedDiscoveryCheckpoint(id, scope);
  if (existing) return existing;
  const result = await discover(scope);
  const checkpoint: Checkpoint = { version: 1, scope, status: statusOf(result), resultHash: await resultHash(result) };
  const payload = JSON.stringify(checkpoint);
  if (payload.length > 10000) throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
  const resultCode = await kvEval(write, [key(id), v1RunLeaseKey(leaseId)],
    [ownership.owner, ownership.epoch, JSON.stringify({ payload, signature: signature(id, payload) })]);
  if (resultCode !== 'CREATED') throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
  return checkpoint;
}

/** Re-run current eligibility, reconciliation and quote checks; never deliver checkpoint contents. */
export async function revalidateV1SavedDiscoveryCheckpoint(id: string, scope: V1SavedDiscoveryScope) {
  return withV1ResearchReadConsistency(scope.date, async () => {
    const checkpoint = await readV1SavedDiscoveryCheckpoint(id, scope);
    if (!checkpoint) throw new Error('V1_SAVED_DISCOVERY_CHECKPOINT_INVALID');
    const result = await discover(scope);
    if (statusOf(result) !== checkpoint.status || await resultHash(result) !== checkpoint.resultHash) {
      throw new Error('V1_SAVED_DISCOVERY_CHANGED');
    }
    return result;
  });
}
