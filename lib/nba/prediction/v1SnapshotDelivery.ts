import type { ResearchSession } from '../../ai/agent/session';
import { prepareNBAStrictPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { recoverV1UnindexedAcquisitions } from './v1AcquisitionRecovery';
import { assembleV1SnapshotRankings, captureV1RankingSnapshot, readV1RankingSnapshot, revalidateV1SnapshotEvidence,
  verifyV1SnapshotBindings } from './v1RankingSnapshot';
import { PICK_PRESENTATION_SCHEMA_VERSION, type PresentationSort } from '../presentation/types';
import type { NBAResearchPresentation } from './gameLines/presentationBridge';
import { readV1WebsitePublicationForDiscovery, reviseV1WebsiteFramedEvidence } from './v1WebsiteResearch';
import { preparedNBAGameIntelligence } from './gameLines/preparedGameIntelligence';
import { gameIntelligenceSourceRevision } from './gameLines/gameIntelligenceRevision';
import { withV1ResearchReadConsistency } from './v1ResearchReadConsistency';

function matchesPublicationReference(snapshot: NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>,
  reference: NonNullable<ResearchSession['nbaV1Discovery']>['publications'][number]) {
  if (snapshot.runId !== reference.runId || snapshot.date !== reference.slateDate
    || snapshot.game.gameId !== reference.gameId || snapshot.game.eventId !== reference.eventId) return false;
  if (snapshot.manifestHash === reference.manifestHash && snapshot.candidateHash === reference.candidateHash) return true;
  if (!snapshot.registryHead || snapshot.registryHead !== snapshot.manifestHash) return false;
  try {
    const root = JSON.parse(snapshot.publication);
    return root.runId === reference.runId && root.manifestHash === reference.manifestHash
      && root.candidateHash === reference.candidateHash;
  } catch {
    return false;
  }
}

async function revalidateSnapshots(snapshots: Array<NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>>,
  date: string) {
  const refreshed: Array<ReturnType<typeof revalidateV1SnapshotEvidence>> = [];
  for (let offset = 0; offset < snapshots.length; offset += 2) {
    const batch = await Promise.all(snapshots.slice(offset, offset + 2).map(async snapshot => {
      const playerIds = new Set<number>();
      for (const record of snapshot.records) {
        if (record.validity.playerId != null) playerIds.add(record.validity.playerId);
      }
      for (const market of snapshot.marketCoverage ?? []) {
        for (const playerId of market.playerIds) playerIds.add(playerId);
      }
      const playersByGame = playerIds.size
        ? { [snapshot.game.gameId]: [...playerIds].sort((a, b) => a - b).map(String) } : {};
      const evidence = await prepareNBAStrictPublicEvidence(date, playersByGame, [snapshot.game.gameId], true, [snapshot.game.gameId]);
      const needsLineupRevision = snapshot.records.some(record => record.validity.playerId == null)
        || snapshot.marketCoverage?.some(record => ['h2h', 'spreads', 'totals', 'team_totals'].includes(record.market));
      const gameIntelligence = needsLineupRevision
        ? await preparedNBAGameIntelligence(evidence, date, snapshot.game.gameId, new Date().toISOString()) : null;
      return revalidateV1SnapshotEvidence(snapshot, evidence,
        needsLineupRevision ? gameIntelligenceSourceRevision(gameIntelligence) : undefined);
    }));
    refreshed.push(...batch);
  }
  return refreshed;
}

function needsEvidenceOnlyRefresh(snapshot: ReturnType<typeof revalidateV1SnapshotEvidence>, now: number) {
  if (!snapshot.game?.scheduledStart || !Array.isArray(snapshot.records) || !Array.isArray(snapshot.excluded)) return false;
  const gameStartsAt = Date.parse(snapshot.game.scheduledStart);
  if (!Number.isFinite(gameStartsAt) || gameStartsAt <= now) return false;
  const marketCoverage = snapshot.marketCoverage ?? [];
  const quoteExpired = snapshot.records.some(record => record.validity.quoteExpiresAt <= now)
    || marketCoverage.some(record => record.state !== 'NOT_POSTED'
      && (record.quoteExpired === true || record.quoteExpiresAt !== undefined && record.quoteExpiresAt <= now))
    || snapshot.excluded.some(record => 'quoteExpired' in record && record.quoteExpired === true);
  if (quoteExpired) return false;
  return marketCoverage.some(record => record.state === 'INCOMPLETE' && record.reason === 'MARKET_EVIDENCE_EXPIRED')
    || snapshot.excluded.some(record => record.reason === 'EVIDENCE_OR_QUOTE_EXPIRED'
      && (!('quoteExpired' in record) || record.quoteExpired === false));
}

export async function buildV1SnapshotDelivery(session: ResearchSession, sort: PresentationSort, lowThreshold: boolean,
  preloaded?: Array<NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>>,
  options?: { includeAllRankings?: boolean }) {
  return withV1ResearchReadConsistency(session.date, () => buildSnapshotDelivery(session, sort, lowThreshold, preloaded, options));
}

async function buildSnapshotDelivery(session: ResearchSession, sort: PresentationSort, lowThreshold: boolean,
  preloaded?: Array<NonNullable<Awaited<ReturnType<typeof readV1RankingSnapshot>>>>,
  options?: { includeAllRankings?: boolean }) {
  const started = performance.now();
  const discovery = session.nbaV1Discovery;
  if (!discovery?.publications.length || !discovery.candidateIds.length
    || !discovery.markets?.length
    || new Set(discovery.candidateIds).size !== discovery.candidateIds.length
    || new Set(discovery.publications.map(reference => reference.gameId)).size !== discovery.publications.length
    || discovery.publications.some(reference => reference.synthetic || reference.slateDate !== session.date)) {
    throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
  }
  const requestedMarkets = discovery.markets;
  const reconciliation = await recoverV1UnindexedAcquisitions(session.date);
  const reconciliationMs = performance.now() - started;
  if (discovery.publications.some(reference => reconciliation.failedGames.includes(reference.gameId))) {
    throw new Error('NBA_ACQUISITION_RECONCILIATION_FAILED');
  }
  if (discovery.publications.some(reference => reconciliation.pendingGames.includes(reference.gameId))) {
    throw new Error('NBA_ACQUISITION_RECONCILIATION_REQUIRED');
  }
  const loadingStarted = performance.now();
  if (preloaded && (preloaded.length !== discovery.publications.length
    || new Set(preloaded.map(snapshot => snapshot.runId)).size !== preloaded.length)) throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
  const snapshots = await Promise.all(discovery.publications.map(async reference => {
    let snapshot = preloaded?.find(row => row.runId === reference.runId) ?? null;
    if (!preloaded) {
      try {
        snapshot = await readV1RankingSnapshot(reference.runId);
      } catch (error) {
        if (!(error instanceof Error) || error.message !== 'V1_SNAPSHOT_BINDING_CHANGED') throw error;
        await captureV1RankingSnapshot(reference.runId);
        snapshot = await readV1RankingSnapshot(reference.runId);
      }
      if (!snapshot) {
        await captureV1RankingSnapshot(reference.runId);
        snapshot = await readV1RankingSnapshot(reference.runId);
      }
    }
    if (!snapshot || !matchesPublicationReference(snapshot, reference)) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
    return snapshot;
  }));
  const snapshotReadMs = performance.now() - loadingStarted;
  const evidenceStarted = performance.now();
  let refreshed = await revalidateSnapshots(snapshots, session.date);
  const evidenceMs = performance.now() - evidenceStarted;
  const evidenceRefreshStarted = performance.now();
  const evidenceRefreshes = refreshed.filter(snapshot => needsEvidenceOnlyRefresh(snapshot, Date.now()));
  if (evidenceRefreshes.length) {
    const refreshedRunIds = new Set(evidenceRefreshes.map(snapshot => snapshot.runId));
    await Promise.all(evidenceRefreshes.map(async snapshot => {
      let publication = await readV1WebsitePublicationForDiscovery(snapshot.runId);
      if (publication && 'format' in publication && publication.manifestHash === snapshot.manifestHash
        && publication.candidateHash === snapshot.candidateHash) {
        publication = await reviseV1WebsiteFramedEvidence(snapshot.runId);
      }
      if (!publication || publication.synthetic || publication.runId !== snapshot.runId
        || publication.slateDate !== session.date || publication.game.gameId !== snapshot.game.gameId
        || publication.game.eventId !== snapshot.game.eventId) throw new Error('V1_SLATE_EVIDENCE_REFRESH_FAILED');
    }));
    const renewedSnapshots = await Promise.all(snapshots.map(async snapshot => {
      if (!refreshedRunIds.has(snapshot.runId)) return snapshot;
      const renewed = await readV1RankingSnapshot(snapshot.runId);
      const reference = discovery.publications.find(row => row.runId === snapshot.runId);
      if (!renewed || !reference || !matchesPublicationReference(renewed, reference)) {
        throw new Error('V1_SLATE_EVIDENCE_REFRESH_FAILED');
      }
      return renewed;
    }));
    refreshed = await revalidateSnapshots(renewedSnapshots, session.date);
  }
  const evidenceRefreshMs = performance.now() - evidenceRefreshStarted;
  const rankingStarted = performance.now();
  const result = assembleV1SnapshotRankings({ date: session.date, gameIds: discovery.publications.map(reference => reference.gameId),
    markets: requestedMarkets, snapshots: refreshed, sort, lowThreshold, candidateIds: new Set(discovery.candidateIds),
    ...(options?.includeAllRankings ? { includeAllRankings: true } : {}) });
  const rankingMs = performance.now() - rankingStarted;
  const picks = result.rankings.map(row => row.pick);
  const deliveredCandidateIds = new Set(picks.map(pick => pick.candidateId));
  await verifyV1SnapshotBindings(refreshed, deliveredCandidateIds);
  const presentation: NBAResearchPresentation = { schemaVersion: PICK_PRESENTATION_SCHEMA_VERSION, outcome: 'RESEARCH_ONLY',
    requestedSort: sort, sortStatus: 'SOURCE_ORDER', picks, recommendedCandidateIds: [], researchRankings: [],
    recommendations: [], researchedCandidates: picks };
  const marketCoverage = refreshed.flatMap(snapshot => (snapshot.marketCoverage ?? [])
    .filter(record => requestedMarkets.includes(record.market)).map(record => ({ ...record, gameId: snapshot.game.gameId })));
  return { presentation, exclusions: result.exclusions, marketCoverage, publicationComplete: result.publicationComplete,
    researchComplete: result.researchComplete, currentCoverageComplete: result.currentCoverageComplete,
    quoteRefreshRequired: result.quoteRefreshRequired === true
      || result.exclusions.some(exclusion => exclusion.quoteExpired === true),
    timings: { reconciliationMs, snapshotReadMs, evidenceMs, evidenceRefreshMs, rankingMs },
    verifyCurrent: () => withV1ResearchReadConsistency(session.date, async () => {
      const current = await recoverV1UnindexedAcquisitions(session.date);
      if (discovery.publications.some(reference => current.failedGames.includes(reference.gameId))) {
        throw new Error('NBA_ACQUISITION_RECONCILIATION_FAILED');
      }
      if (discovery.publications.some(reference => current.pendingGames.includes(reference.gameId))) {
        throw new Error('NBA_ACQUISITION_RECONCILIATION_REQUIRED');
      }
      await verifyV1SnapshotBindings(refreshed, deliveredCandidateIds);
    }) };
}
