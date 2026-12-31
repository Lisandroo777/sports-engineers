import type { ResearchSession, NBAV1PublicationReference } from '../../ai/agent/session';
import { getResearchSession, saveResearchSession } from '../../ai/agent/sessionStore';
import type { PickPresentationInput, PresentedPick } from '../presentation/types';
import { DEFAULT_NBA_RESEARCH_FILTER, matchesNBAResearchCandidate } from '../researchMarkets';
import { readV1CompletedSlatePublications } from './v1FullSlateExecutionCoordinator';
import { captureV1RankingSnapshot, readV1RankingSnapshot } from './v1RankingSnapshot';

type Scope = {
  executionId: string;
  date: string;
  query: string;
  markets: string[];
  selectedGameIds?: string[];
};

function presentationInput(pick: PresentedPick): PickPresentationInput {
  return {
    candidateId: pick.candidateId,
    subject: pick.subject,
    matchup: pick.matchup,
    provisionalModel: pick.provisionalModel,
    researchCandidate: pick.researchCandidate,
    researchQuality: pick.researchQuality,
    scoreSource: pick.scoreSource,
    quoteTimestamp: pick.pricing.quoteTimestamp ?? null,
    sportsbook: pick.pricing.sportsbook,
    americanOdds: pick.pricing.americanOdds,
    quoteStatus: pick.pricing.quoteStatus,
    trueProbability: pick.metrics.trueProbability,
    modelProbability: pick.metrics.modelProbability,
    evPercent: pick.metrics.evPercent,
    researchScore: pick.metrics.researchScore,
    seasonPhase: pick.season.phase,
    seasonPhaseCertainty: pick.season.certainty,
    seasonPhaseReason: pick.season.reason,
    researchEvidence: pick.researchEvidence,
    missing: pick.missing,
  };
}

function candidateInScope(pick: PresentedPick, scope: Scope) {
  const side = pick.subject.kind === 'PLAYER_PROP'
    ? pick.subject.market.side : pick.subject.market.selection;
  const player = pick.subject.kind === 'PLAYER_PROP' ? pick.subject.player.name : null;
  return matchesNBAResearchCandidate({ ...DEFAULT_NBA_RESEARCH_FILTER, marketIds: scope.markets },
    pick.subject.market.key, side, { player, odds: pick.pricing.americanOdds });
}

async function snapshotsFor(references: NBAV1PublicationReference[]) {
  const snapshots = await Promise.all(references.map(reference => readV1RankingSnapshot(reference.runId)));
  return snapshots.map((snapshot, index) => {
    const reference = references[index];
    if (!snapshot || snapshot.runId !== reference.runId || snapshot.date !== reference.slateDate
      || snapshot.game.gameId !== reference.gameId || snapshot.game.eventId !== reference.eventId
      || snapshot.manifestHash !== reference.manifestHash || snapshot.candidateHash !== reference.candidateHash) {
      throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
    }
    return snapshot;
  });
}

function sessionMatchesScope(session: ResearchSession, scope: Scope): boolean {
  const discovery = session.nbaV1Discovery;
  const gameIds = discovery?.publications.map(reference => reference.gameId) ?? [];
  return session.sport === 'nba' && session.date === scope.date && session.queryIntent === scope.query
    && discovery?.snapshotOnly === true
    && JSON.stringify(discovery.markets) === JSON.stringify(scope.markets)
    && discovery.publications.length > 0 && new Set(gameIds).size === gameIds.length
    && JSON.stringify(session.scopeGameIds) === JSON.stringify(gameIds)
    && (scope.selectedGameIds === undefined
      || JSON.stringify(scope.selectedGameIds) === JSON.stringify(gameIds));
}

export async function ensureV1WorkerResultSession(scope: Scope): Promise<string> {
  if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(scope.executionId)
    || !/^\d{4}-\d{2}-\d{2}$/.test(scope.date) || !scope.query.trim()
    || !scope.markets.length || new Set(scope.markets).size !== scope.markets.length) {
    throw new Error('V1_SLATE_WORKER_INVALID');
  }

  const existing = await getResearchSession(scope.executionId);
  if (existing) {
    if (!sessionMatchesScope(existing, scope)) throw new Error('V1_SLATE_WORKER_CONFLICT');
    const snapshots = await snapshotsFor(existing.nbaV1Discovery!.publications);
    const expected = new Set(snapshots.flatMap(snapshot => snapshot.records
      .map(record => record.pick).filter(pick => candidateInScope(pick, scope)).map(pick => pick.candidateId)));
    if (expected.size !== existing.nbaV1Discovery!.candidateIds.length
      || existing.nbaV1Discovery!.candidateIds.some(id => !expected.has(id))) {
      throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    }
    return scope.executionId;
  }

  const publications = await readV1CompletedSlatePublications(scope, { revalidateEvidence: false });
  const references: NBAV1PublicationReference[] = [];
  for (const publication of publications) {
    let snapshot = await readV1RankingSnapshot(publication.runId);
    if (!snapshot) {
      await captureV1RankingSnapshot(publication.runId);
      snapshot = await readV1RankingSnapshot(publication.runId);
    }
    if (!snapshot || snapshot.date !== scope.date || snapshot.game.gameId !== publication.gameId
      || snapshot.game.eventId !== publication.eventId) {
      throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
    }
    references.push({
      runId: snapshot.runId,
      manifestHash: snapshot.manifestHash,
      candidateHash: snapshot.candidateHash,
      gameId: snapshot.game.gameId,
      eventId: snapshot.game.eventId,
      slateDate: snapshot.date,
      synthetic: false,
    });
  }
  if (!references.length) throw new Error('V1_SLATE_EXECUTION_INCOMPLETE');

  const snapshots = await snapshotsFor(references);
  const selected = snapshots.flatMap(snapshot => snapshot.records.map(record => record.pick))
    .filter(pick => candidateInScope(pick, scope));
  const candidateIds = selected.map(pick => pick.candidateId);
  if (new Set(candidateIds).size !== candidateIds.length) throw new Error('CURRENT_PUBLICATION_CANDIDATE_CONFLICT');

  const session: ResearchSession = {
    sport: 'nba',
    date: scope.date,
    queryIntent: scope.query,
    generatedAt: new Date().toISOString(),
    candidates: [],
    scopeGameIds: references.map(reference => reference.gameId),
    toolMeta: {
      gamesFound: references.length,
      gamesScheduled: references.length,
      propsFound: candidateIds.length,
      booksFound: 0,
      candidatesFound: candidateIds.length,
      eliteFound: 0,
      cached: true,
      dataFreshnessSeconds: null,
      budgetLimited: false,
      researchComplete: false,
      partialCoverage: true,
    },
    nbaV1ResearchFilter: { ...DEFAULT_NBA_RESEARCH_FILTER, marketIds: [...scope.markets] },
    nbaV1Discovery: {
      snapshotOnly: true,
      publications: references,
      candidateIds,
      markets: [...scope.markets],
    },
    nbaPresentationResearch: selected.map(presentationInput),
  };
  return saveResearchSession(session, scope.executionId);
}
