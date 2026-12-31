import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync, gunzipSync } from 'node:zlib';
import { kvEval } from '../../storage/kv';
import type { PresentedPick } from '../presentation/types';
import { buildNBAResearchPresentation } from './gameLines/presentationBridge';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1HostedRegistry } from './v1HostedRegistry';
import { readV1WebsitePublication, v1WebsiteSessionFromPublication, withV1WebsiteFramedPublication } from './v1WebsiteResearch';
import { prepareV1FramedSnapshotPresentation } from './v1FramedSnapshotPresentation';
import type { V1CandidateValidity } from './v1EvidenceValidity';
import { readNBAPreparedGameStatuses, readNBAStrictPublicEvidence,
  type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { preparedNBAEvidenceRevision, withAdditionalSharedRevision } from './evidenceRefreshComparison';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { freeze } from '../intelligence/documents';
import { rankNBAResearchCandidates } from '../researchRankings';
import { isLowThresholdNBAMarket } from '../researchMarkets';
import type { NBAEvidenceResearchSort } from '../evidenceCandidates';
import type { ResearchCandidateRecord } from '../../ai/agent/session';
import type { V1MarketCoverageRecord } from './v1MarketCoverage';

type Snapshot = {
  version: 2;
  runId: string;
  date: string;
  game: { gameId: string; eventId: string; home: string; away: string; scheduledStart: string };
  manifestHash: string;
  candidateHash: string;
  registryHead: string | null;
  publication: string;
  scopeCandidates?: Array<Pick<ResearchCandidateRecord, 'candidateId' | 'player' | 'marketKey' | 'gameId'>>;
  marketCoverage?: V1MarketCoverageRecord[];
  records: Array<{ pick: PresentedPick; validity: V1CandidateValidity }>;
  excluded: Array<{ candidateId: string; reason: string; quoteExpired?: boolean }>;
};

const HASH = /^[a-f0-9]{64}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MAX_TIME = 253402300799999;
const validTimestamp = (value: unknown): value is number => typeof value === 'number'
  && Number.isSafeInteger(value) && value > 0 && value <= MAX_TIME;
const loadedSnapshots = new WeakSet<object>();
const revalidatedSnapshots = new WeakSet<object>();
const snapshotBindings = new WeakMap<object, string>();
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const registryKey = (id: string) => `nba:prediction:v1:hosted-registry:run:${id}`;
const publicationKey = (id: string) => `nba:prediction:v1:durable-publication:run:${id}`;
const snapshotKey = (id: string) => `nba:prediction:v1:ranking-snapshot:v2:run:${id}`;
const readPublication = `-- nba-v1-ranking-snapshot:publication
return redis.call('GET', KEYS[1]) or false`;
const install = `-- nba-v1-ranking-snapshot:install
if redis.call('HGET', KEYS[1], 'manifest') ~= ARGV[1]
  or (redis.call('HGET', KEYS[1], 'head') or '') ~= ARGV[2]
  or redis.call('GET', KEYS[2]) ~= ARGV[3] or redis.call('PTTL', KEYS[2]) ~= -1 then return 'BINDING_CHANGED' end
local existing = redis.call('GET', KEYS[3])
if existing then
  local envelopeOk, envelope = pcall(cjson.decode, existing)
  local payloadOk, pointer = false, nil
  if envelopeOk and type(envelope) == 'table' and type(envelope.payload) == 'string' then
    payloadOk, pointer = pcall(cjson.decode, envelope.payload)
  end
  if payloadOk and type(pointer) == 'table' and pointer.manifestHash == ARGV[1]
    and (pointer.registryHead or '') == ARGV[2] and pointer.publication == ARGV[3]
    and (pointer.revisionManifestHash or pointer.manifestHash) == ARGV[5] then return existing end
end
redis.call('SET', KEYS[3], ARGV[4])
return ARGV[4]`;
const readBound = `-- nba-v1-ranking-snapshot:read
local value = redis.call('GET', KEYS[3])
if not value then return false end
if redis.call('PTTL', KEYS[3]) ~= -1 then return 'INVALID_STATE' end
return {value, redis.call('HGET', KEYS[1], 'manifest') or '', redis.call('HGET', KEYS[1], 'head') or '',
  redis.call('GET', KEYS[2]) or '', redis.call('PTTL', KEYS[2])}`;

function signingKey() {
  const key = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!key || key.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(key)) throw new Error('V1_SNAPSHOT_NOT_CONFIGURED');
  return key;
}

function sign(payload: string) {
  return createHmac('sha256', signingKey()).update(`nba-v1-ranking-snapshot:v2:${payload}`).digest('hex');
}

function keySet(runId: string) {
  if (!UUID.test(runId)) throw new Error('V1_SNAPSHOT_INVALID');
  return [registryKey(runId), publicationKey(runId), snapshotKey(runId)];
}

export async function captureV1RankingSnapshot(runId: string) {
  const keys = keySet(runId);
  const registry = createV1HostedRegistry();
  const before = await registry.read(runId);
  if (!before) throw new Error('V1_SNAPSHOT_PUBLICATION_MISSING');
  const effectiveManifestHash = before.headHash ?? before.manifestHash;
  try {
    const existing = await readV1RankingSnapshot(runId);
    if (existing?.manifestHash === effectiveManifestHash) {
      return { records: existing.records.length, excluded: existing.excluded.length };
    }
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_SNAPSHOT_BINDING_CHANGED') throw error;
  }
  let legacy: Awaited<ReturnType<typeof readV1WebsitePublication>> = null;
  let framed: Awaited<ReturnType<typeof prepareFramed>> = null;
  async function prepareFramed() {
    return withV1WebsiteFramedPublication(runId, async read => {
      const prepared = await prepareV1FramedSnapshotPresentation(read, Date.now());
      const game = read.plan.games[0];
      return { ...prepared, binding: read.binding, rootBinding: read.rootBinding, runId: read.runId, synthetic: false as const,
        slateDate: read.plan.slateDate, manifestHash: read.manifestHash, candidateHash: read.binding.candidateHash,
        game: { gameId: game.gameId, eventId: game.eventId, home: game.home, away: game.away,
          scheduledStart: game.scheduledStart }, result: { marketCoverage: read.document.result.marketCoverage },
        validity: read.validity };
    });
  }
  try {
    legacy = await readV1WebsitePublication(runId);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_FRAMED_PUBLICATION_USE_SCOPED_READER') throw error;
    framed = await prepareFramed();
  }
  const publication = framed ?? legacy;
  const current = await registry.read(runId);
  if (!current || current.manifestHash !== before.manifestHash) {
    throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  }
  const currentManifestHash = current.headHash ?? current.manifestHash;
  if (!publication || publication.synthetic || !('validity' in publication) || !publication.validity
    || publication.manifestHash !== currentManifestHash || !Array.isArray(publication.result.marketCoverage)) {
    throw new Error('V1_SNAPSHOT_APPROVAL_REQUIRED');
  }
  const raw = await kvEval<unknown>(readPublication, [keys[1]], []);
  if (typeof raw !== 'string') throw new Error('V1_SNAPSHOT_PUBLICATION_MISSING');
  const binding: unknown = JSON.parse(raw);
  if (framed && !isDeepStrictEqual(binding, framed.rootBinding)) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  const now = Date.now();
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)
    || !('version' in binding) || binding.version !== 1
    || !('candidateName' in binding) || typeof binding.candidateName !== 'string' || !NAME.test(binding.candidateName)
    || !('runId' in binding) || binding.runId !== runId
    || !('manifestHash' in binding) || binding.manifestHash !== before.manifestHash
    || !('candidateHash' in binding) || typeof binding.candidateHash !== 'string' || !HASH.test(binding.candidateHash)
    || !('quoteExpiresAtMs' in binding) || !validTimestamp(binding.quoteExpiresAtMs)
    || !('scheduledTipoffMs' in binding) || !validTimestamp(binding.scheduledTipoffMs)
    || !('pregameCutoffMs' in binding) || !validTimestamp(binding.pregameCutoffMs)
    || binding.pregameCutoffMs > binding.scheduledTipoffMs
    || !('deadlineMs' in binding) || !validTimestamp(binding.deadlineMs)
    || binding.deadlineMs !== Math.min(binding.pregameCutoffMs, binding.quoteExpiresAtMs - 1,
      binding.scheduledTipoffMs - 1)) {
    throw new Error('V1_SNAPSHOT_PUBLICATION_INVALID');
  }
  const originalEvidenceCutoffMs = binding.pregameCutoffMs;
  if (typeof originalEvidenceCutoffMs !== 'number') throw new Error('V1_SNAPSHOT_PUBLICATION_INVALID');
  if (binding.quoteExpiresAtMs <= now) throw new Error('V1_SNAPSHOT_QUOTE_EXPIRED');
  if (binding.scheduledTipoffMs <= now) throw new Error('V1_SNAPSHOT_PUBLICATION_INVALID');
  const refreshedEvidence = current.headHash !== null && publication.manifestHash === current.headHash
    && publication.validity.records.some(record => record.sourceObservedAt > originalEvidenceCutoffMs
      && record.expiresAt > now);
  if (binding.deadlineMs <= now && !refreshedEvidence) throw new Error('V1_PUBLICATION_EVIDENCE_EXPIRED');
  const publicationDeadline = refreshedEvidence
    ? Math.min(binding.quoteExpiresAtMs - 1, binding.scheduledTipoffMs - 1)
    : binding.deadlineMs;
  if (publicationDeadline <= now) throw new Error('V1_SNAPSHOT_PUBLICATION_INVALID');
  const bounds = new Map(publication.validity.records.map(record => [record.candidateId, record]));
  if (bounds.size !== publication.validity.records.length) throw new Error('V1_SNAPSHOT_DUPLICATE');
  const session = legacy ? v1WebsiteSessionFromPublication(legacy, 'Best NBA research') : null;
  const presentation = framed ?? (session && buildNBAResearchPresentation(session, 'Best NBA research', [], Date.now(), undefined,
    { summarizeRankings: false, summarizeExclusions: false, preserveBooks: true }));
  if (!presentation) throw new Error('V1_SNAPSHOT_APPROVAL_REQUIRED');
  const excluded: Snapshot['excluded'] = [...publication.validity.excluded];
  const excludedIds = new Set(excluded.map(record => record.candidateId));
  const exclude = (candidateId: string, reason: string, quoteExpired = false) => {
    if (!excludedIds.has(candidateId)) {
      excluded.push({ candidateId, reason, ...(quoteExpired ? { quoteExpired: true } : {}) });
      excludedIds.add(candidateId);
    }
  };
  const records = presentation.picks.flatMap(pick => {
    const validity = bounds.get(pick.candidateId);
    if (!validity) {
      exclude(pick.candidateId, 'EVIDENCE_BOUND_UNAVAILABLE');
      return [];
    }
    const expiresAt = Math.min(validity.expiresAt, publicationDeadline + 1);
    if (validity.gameId !== publication.game.gameId) throw new Error('V1_SNAPSHOT_GAME_MISMATCH');
    if (expiresAt <= Date.now()) {
      exclude(pick.candidateId, 'EVIDENCE_OR_QUOTE_EXPIRED', validity.quoteExpiresAt <= Date.now());
      return [];
    }
    return [{ pick, validity: { ...validity, expiresAt } }];
  });
  const snapshot: Snapshot = { version: 2, runId, date: publication.slateDate, game: publication.game,
    manifestHash: publication.manifestHash, candidateHash: publication.candidateHash,
    registryHead: current.headHash, publication: raw,
    marketCoverage: publication.result.marketCoverage,
    scopeCandidates: framed ? framed.scopeCandidates : session!.candidates.map(({ candidateId, player, marketKey, gameId }) =>
      ({ candidateId, player, marketKey, gameId })), records, excluded };
  const uncompressed = Buffer.from(JSON.stringify(snapshot));
  if (uncompressed.byteLength > 64 * 1024 * 1024) throw new Error('V1_SNAPSHOT_SIZE_LIMIT');
  const bytes = gzipSync(uncompressed);
  const blob = createNBAV1PrivateBlob();
  const saved = await blob.save(bytes);
  const payload = JSON.stringify({ version: 2, runId, sha256: saved.sha256, manifestHash: before.manifestHash,
    revisionManifestHash: publication.manifestHash, registryHead: current.headHash, publication: raw });
  const envelope = JSON.stringify({ payload, signature: sign(payload) });
  const result = await kvEval<unknown>(install, keys, [current.manifestHash, current.headHash ?? '', raw, envelope,
    publication.manifestHash]);
  if (result === 'BINDING_CHANGED') throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  if (result !== envelope) {
    const installed = await readV1RankingSnapshot(runId);
    if (!installed) throw new Error('V1_SNAPSHOT_CONFLICT');
    return { records: installed.records.length, excluded: installed.excluded.length };
  }
  return { records: records.length, excluded: snapshot.excluded.length };
}

export async function readV1RankingSnapshot(runId: string) {
  const result = await kvEval<unknown>(readBound, keySet(runId), []);
  if (result === null || result === false) return null;
  if (!Array.isArray(result) || result.length !== 5 || result.slice(0, 4).some(value => typeof value !== 'string')
    || result[4] !== -1) throw new Error('V1_SNAPSHOT_INVALID');
  const [raw, manifest, head, publication] = result as [string, string, string, string, number];
  const envelope: unknown = JSON.parse(raw);
  if (!envelope || typeof envelope !== 'object' || !('payload' in envelope) || typeof envelope.payload !== 'string'
    || !('signature' in envelope) || typeof envelope.signature !== 'string' || !HASH.test(envelope.signature)
    || !timingSafeEqual(Buffer.from(envelope.signature, 'hex'), Buffer.from(sign(envelope.payload), 'hex'))) {
    throw new Error('V1_SNAPSHOT_INVALID');
  }
  const pointer: unknown = JSON.parse(envelope.payload);
  const revisionManifestHash = pointer && typeof pointer === 'object' && 'revisionManifestHash' in pointer
    ? pointer.revisionManifestHash : manifest;
  const effectiveManifestHash = head || manifest;
  if (!pointer || typeof pointer !== 'object' || !('version' in pointer) || pointer.version !== 2
    || !('runId' in pointer) || pointer.runId !== runId || !('sha256' in pointer)
    || typeof pointer.sha256 !== 'string' || !HASH.test(pointer.sha256)
    || !('manifestHash' in pointer) || pointer.manifestHash !== manifest
    || revisionManifestHash !== effectiveManifestHash
    || !('registryHead' in pointer) || (pointer.registryHead ?? '') !== head
    || !('publication' in pointer) || pointer.publication !== publication) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  const compressed = await createNBAV1PrivateBlob().load(pointer.sha256);
  if (createHash('sha256').update(compressed).digest('hex') !== pointer.sha256) throw new Error('V1_SNAPSHOT_INVALID');
  const snapshot: unknown = JSON.parse(gunzipSync(compressed, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8'));
  if (!snapshot || typeof snapshot !== 'object' || !('version' in snapshot) || snapshot.version !== 2
    || !('runId' in snapshot) || snapshot.runId !== runId || !('manifestHash' in snapshot)
    || snapshot.manifestHash !== revisionManifestHash
    || !('registryHead' in snapshot) || (snapshot.registryHead ?? '') !== head
    || !('publication' in snapshot) || snapshot.publication !== publication
    || !('records' in snapshot) || !Array.isArray(snapshot.records)) throw new Error('V1_SNAPSHOT_INVALID');
  const checked = await kvEval<unknown>(readBound, keySet(runId), []);
  if (JSON.stringify(checked) !== JSON.stringify(result)) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  const parsed = snapshot as Snapshot;
  if (!parsed.game || typeof parsed.date !== 'string' || !Array.isArray(parsed.excluded)
    || parsed.scopeCandidates !== undefined && (!Array.isArray(parsed.scopeCandidates)
      || parsed.scopeCandidates.some(candidate => !candidate || typeof candidate.candidateId !== 'string' || !candidate.candidateId
        || typeof candidate.player !== 'string' || !candidate.player || typeof candidate.marketKey !== 'string'
        || !candidate.marketKey || candidate.gameId !== undefined && candidate.gameId !== parsed.game.gameId))
    || parsed.marketCoverage !== undefined && (!Array.isArray(parsed.marketCoverage)
      || new Set(parsed.marketCoverage.map(record => record?.market)).size !== parsed.marketCoverage.length
      || parsed.marketCoverage.some(record => !record || typeof record.market !== 'string' || !record.market
        || !['RESEARCHED', 'NOT_POSTED', 'INCOMPLETE'].includes(record.state)
        || !Number.isSafeInteger(record.quoteCount) || record.quoteCount < 0
        || !Number.isSafeInteger(record.eligibleQuoteCount) || record.eligibleQuoteCount < 0
        || !Number.isSafeInteger(record.candidateCount) || record.candidateCount < 0
        || !Number.isSafeInteger(record.sourceObservedAt) || !Number.isSafeInteger(record.expiresAt)
        || record.quoteExpiresAt !== undefined && !Number.isSafeInteger(record.quoteExpiresAt)
        || record.quoteExpired !== undefined && typeof record.quoteExpired !== 'boolean'
        || !HASH.test(record.receiptHash) || !HASH.test(record.evidenceHash)
        || !Array.isArray(record.playerIds) || record.playerIds.some(id => !Number.isSafeInteger(id) || id < 1)
        || record.playerCoverage !== undefined && (!Array.isArray(record.playerCoverage)
          || record.playerCoverage.some(player => !player
            || !(player.playerId === null || Number.isSafeInteger(player.playerId) && player.playerId > 0)
            || typeof player.playerName !== 'string' || !player.playerName.trim()
            || !Number.isSafeInteger(player.quoteCount) || player.quoteCount < 1
            || !Number.isSafeInteger(player.candidateCount) || player.candidateCount < 0
            || !['RESEARCHED', 'INCOMPLETE'].includes(player.state)
            || player.reason !== undefined && !['PLAYER_ID_UNVERIFIED', 'NO_CANDIDATES_EMITTED'].includes(player.reason)
            || player.state === 'RESEARCHED' && (player.playerId === null || player.candidateCount < 1)))
        || record.state === 'NOT_POSTED' && record.quoteCount !== 0
        || !record.sourceRevision || !HASH.test(record.sourceRevision.shared) || !HASH.test(record.sourceRevision.players)))
    || parsed.records.some(record => !record || !record.pick || !record.validity
      || record.pick.candidateId !== record.validity.candidateId || record.validity.gameId !== parsed.game.gameId
      || !(record.validity.playerId === null || Number.isSafeInteger(record.validity.playerId) && record.validity.playerId > 0)
      || !record.validity.sourceRevision || !HASH.test(record.validity.sourceRevision.shared)
      || typeof record.validity.sourceRevision.player !== 'string' || !HASH.test(record.validity.sourceRevision.player)
      || !Number.isSafeInteger(record.validity.sourceObservedAt)
      || !Number.isSafeInteger(record.validity.expiresAt) || !Number.isSafeInteger(record.validity.quoteExpiresAt)
      || !Number.isSafeInteger(record.validity.evidenceExpiresAt) || !Number.isSafeInteger(record.validity.gameStartsAt)
      || record.validity.expiresAt > Math.min(record.validity.quoteExpiresAt, record.validity.evidenceExpiresAt,
        record.validity.gameStartsAt))) throw new Error('V1_SNAPSHOT_INVALID');
  const now = Date.now();
  const expired = parsed.records.filter(record => record.validity.expiresAt <= now)
    .map(record => ({ candidateId: record.pick.candidateId, reason: 'EVIDENCE_OR_QUOTE_EXPIRED',
      quoteExpired: record.validity.quoteExpiresAt <= now }));
  const current = freeze({ ...parsed, records: parsed.records.filter(record => record.validity.expiresAt > now),
    excluded: [...parsed.excluded, ...expired] });
  loadedSnapshots.add(current);
  snapshotBindings.set(current, JSON.stringify(result));
  return current;
}

export function revalidateV1SnapshotEvidence(snapshot: NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>,
  token: NBAPreparedPublicEvidence, gameIntelligenceRevision?: string) {
  if (!loadedSnapshots.has(snapshot)) throw new Error('V1_SNAPSHOT_UNVERIFIED');
  const prepared = readNBAStrictPublicEvidence(token, snapshot.date);
  const game = prepared.schedule.find(row => row.id === snapshot.game.gameId);
  if (!game || game.completed || readNBAPreparedGameStatuses(token, snapshot.date).get(game.id) !== 'SCHEDULED'
    || Date.parse(game.gameTime) !== Date.parse(snapshot.game.scheduledStart)
    || Date.parse(game.gameTime) <= Date.now() || !sameLocalSlateTeam(game.homeTeam.displayName, snapshot.game.home)
    || !sameLocalSlateTeam(game.awayTeam.displayName, snapshot.game.away)) {
    throw new Error('V1_SNAPSHOT_GAME_UNAVAILABLE');
  }
  const revision = preparedNBAEvidenceRevision(token, snapshot.date);
  const now = Date.now();
  const excluded = [...snapshot.excluded];
  const marketCoverage = snapshot.marketCoverage?.map(record => {
    const additionalSharedRevision = ['h2h', 'spreads', 'totals', 'team_totals'].includes(record.market)
      ? gameIntelligenceRevision : undefined;
    const playerRevision = [...record.playerIds].sort((a, b) => a - b)
      .map(id => `${id}:${revision.players.get(id) ?? ''}`).join('|');
    const changed = record.sourceRevision.shared !== withAdditionalSharedRevision(revision.shared, additionalSharedRevision)
      || record.sourceRevision.players !== createHash('sha256').update(playerRevision).digest('hex');
    const refreshed = prepared.observedAt > record.sourceObservedAt;
    const quoteExpired = !changed && refreshed && record.quoteExpiresAt !== undefined && record.quoteExpiresAt <= now;
    return { ...record,
      state: !changed && refreshed && record.expiresAt > now
        ? record.state : 'INCOMPLETE' as const,
      quoteExpired,
      ...(changed ? { reason: 'SOURCE_REVISION_CHANGED' } : !refreshed
        ? { reason: 'EVIDENCE_REFRESH_REQUIRED' } : quoteExpired
          ? { reason: 'MARKET_QUOTE_EXPIRED' } : record.expiresAt <= now
            ? { reason: 'MARKET_EVIDENCE_EXPIRED' } : {}) };
  });
  const records = snapshot.records.filter(record => {
    const validity = record.validity;
    const playerRevision = validity.playerId == null ? revision.allPlayers : revision.players.get(validity.playerId);
    const additionalSharedRevision = validity.playerId == null ? gameIntelligenceRevision : undefined;
    const refreshed = prepared.observedAt > validity.sourceObservedAt;
    const changed = validity.sourceRevision.shared !== withAdditionalSharedRevision(revision.shared, additionalSharedRevision)
      || !playerRevision || validity.sourceRevision.player !== playerRevision;
    if (!refreshed || changed || validity.expiresAt <= now) {
      excluded.push({ candidateId: record.pick.candidateId,
        reason: !refreshed ? 'EVIDENCE_REFRESH_REQUIRED' : changed ? 'SOURCE_REVISION_CHANGED' : 'EVIDENCE_OR_QUOTE_EXPIRED',
        ...(validity.quoteExpiresAt <= now ? { quoteExpired: true } : {}) });
      return false;
    }
    return true;
  });
  const revalidated = freeze({ ...snapshot, records, excluded, ...(marketCoverage ? { marketCoverage } : {}) });
  revalidatedSnapshots.add(revalidated);
  const binding = snapshotBindings.get(snapshot);
  if (!binding) throw new Error('V1_SNAPSHOT_UNVERIFIED');
  snapshotBindings.set(revalidated, binding);
  return revalidated;
}

export async function verifyV1SnapshotPublicationBinding(snapshot: NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>) {
  const binding = snapshotBindings.get(snapshot);
  if (!loadedSnapshots.has(snapshot) || !binding
    || JSON.stringify(await kvEval<unknown>(readBound, keySet(snapshot.runId), [])) !== binding) {
    throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
  }
}

export async function verifyV1SnapshotBindings(snapshots: readonly ReturnType<typeof revalidateV1SnapshotEvidence>[],
  deliveredCandidateIds?: ReadonlySet<string>) {
  await Promise.all(snapshots.map(async snapshot => {
    const binding = snapshotBindings.get(snapshot);
    if (!revalidatedSnapshots.has(snapshot) || !binding
      || JSON.stringify(await kvEval<unknown>(readBound, keySet(snapshot.runId), [])) !== binding) {
      throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
    }
  }));
  const now = Date.now();
  if (deliveredCandidateIds) {
    const availableIds = new Set(snapshots.flatMap(snapshot => snapshot.records.map(record => record.pick.candidateId)));
    if ([...deliveredCandidateIds].some(id => !availableIds.has(id))) throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
  }
  const expired = snapshots.flatMap(snapshot => snapshot.records).filter(record =>
    (!deliveredCandidateIds || deliveredCandidateIds.has(record.pick.candidateId)) && record.validity.expiresAt <= now);
  if (expired.some(record => record.validity.quoteExpiresAt <= now)) throw new Error('V1_SNAPSHOT_QUOTE_EXPIRED');
  if (expired.length) throw new Error('V1_SNAPSHOT_EVIDENCE_EXPIRED');
}

export function assembleV1SnapshotRankings(input: {
  date: string;
  gameIds: readonly string[];
  markets?: readonly string[];
  snapshots: readonly ReturnType<typeof revalidateV1SnapshotEvidence>[];
  sort: NBAEvidenceResearchSort;
  lowThreshold: boolean;
  candidateIds?: ReadonlySet<string>;
  includeAllRankings?: boolean;
}) {
  const expected = new Set(input.gameIds);
  if (!expected.size || expected.size !== input.gameIds.length
    || input.gameIds.some(gameId => !gameId) || !['BEST', 'MOST_LIKELY', 'BEST_VALUE'].includes(input.sort)) {
    throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
  }
  const games = new Set<string>();
  const ids = new Set<string>();
  const now = Date.now();
  const picks: PresentedPick[] = [];
  const exclusions: Array<{ gameId: string; candidateId: string; reason: string; quoteExpired?: boolean }> = [];
  for (const snapshot of input.snapshots) {
    if (!revalidatedSnapshots.has(snapshot) || snapshot.date !== input.date || !expected.has(snapshot.game.gameId)
      || games.has(snapshot.game.gameId)) throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    games.add(snapshot.game.gameId);
    exclusions.push(...snapshot.excluded.map(row => ({ ...row, gameId: snapshot.game.gameId })));
    for (const record of snapshot.records) {
      if (ids.has(record.pick.candidateId)) throw new Error('V1_SNAPSHOT_DUPLICATE');
      ids.add(record.pick.candidateId);
      if (record.validity.expiresAt <= now) {
        exclusions.push({ gameId: snapshot.game.gameId, candidateId: record.pick.candidateId, reason: 'EVIDENCE_OR_QUOTE_EXPIRED',
          quoteExpired: record.validity.quoteExpiresAt <= now });
        continue;
      }
      if (input.candidateIds && !input.candidateIds.has(record.pick.candidateId)) continue;
      if (!input.lowThreshold || record.pick.subject.kind === 'PLAYER_PROP'
        && isLowThresholdNBAMarket(record.pick.subject.market.key, record.pick.subject.market.line)) picks.push(record.pick);
    }
  }
  const missingGames = input.gameIds.filter(gameId => !games.has(gameId));
  const expectedMarkets = new Set(input.markets ?? []);
  const coverageComplete = expectedMarkets.size > 0 && missingGames.length === 0
    && input.snapshots.every(snapshot => {
      const byMarket = new Map((snapshot.marketCoverage ?? []).map(record => [record.market, record]));
      return [...expectedMarkets].every(market => {
        const record = byMarket.get(market);
        return Boolean(record && (record.state === 'RESEARCHED' || record.state === 'NOT_POSTED')
          && record.expiresAt > now);
      });
    });
  const quoteRefreshRequired = input.snapshots.some(snapshot => snapshot.marketCoverage?.some(record =>
    expectedMarkets.has(record.market) && (record.quoteExpired === true
      || record.state !== 'INCOMPLETE' && record.quoteExpiresAt !== undefined
        && record.quoteExpiresAt <= now && record.expiresAt === record.quoteExpiresAt)));
  const rankings = rankNBAResearchCandidates(picks, now, input.sort);
  return { rankings: input.includeAllRankings ? rankings : rankings.slice(0, 25),
    publicationComplete: missingGames.length === 0, researchComplete: missingGames.length === 0 && expectedMarkets.size > 0
      && input.snapshots.every(snapshot => {
        const byMarket = new Map((snapshot.marketCoverage ?? []).map(record => [record.market, record]));
        return [...expectedMarkets].every(market => {
          const record = byMarket.get(market);
          return Boolean(record && (record.state === 'RESEARCHED' || record.state === 'NOT_POSTED'));
        });
      }),       currentCoverageComplete: coverageComplete, quoteRefreshRequired,
    missingGames, exclusions };
}
