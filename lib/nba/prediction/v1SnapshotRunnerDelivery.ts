import type { ResearchSession } from '../../ai/agent/session';
import type { AgentTurnResult } from '../../ai/agent/runner';
import { saveResearchSession } from '../../ai/agent/sessionStore';
import { NBA_FULL_SLATE_MARKETS } from '../fullSlateScope';
import { type NBAResearchFilter } from '../researchMarkets';
import { discoverV1SnapshotPublications } from './v1SnapshotDiscovery';
import { buildV1SnapshotDelivery } from './v1SnapshotDelivery';

type Reference = NonNullable<ResearchSession['nbaV1Discovery']>['publications'][number];

/** Re-scope compact verified picks, never rebuilding a stripped model session. */
export async function buildV1SnapshotRunnerDelivery(input: {
  date: string; query: string; filter: NBAResearchFilter; publications: Reference[]; saved?: ResearchSession;
}): Promise<AgentTurnResult> {
  if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
  const prior = input.saved ? await buildV1SnapshotDelivery(input.saved, 'BEST', false) : null;
  if (prior && prior.exclusions.some(row => input.saved!.nbaV1Discovery!.candidateIds.includes(row.candidateId))) {
    throw new Error('V1_SNAPSHOT_SCOPE_INVALIDATED');
  }
  const markets = input.filter.marketIds ?? [...NBA_FULL_SLATE_MARKETS];
  const query = input.query.trim() || 'Best NBA plays';
  const found = await discoverV1SnapshotPublications({ date: input.date, query, filter: input.filter, markets,
    executions: input.publications.map(({ runId, gameId, eventId }) => ({ runId, gameId, eventId })), captureMissing: true });
  if (found?.status === 'CLARIFY') return { reply: found.message, results: [], closestMisses: [], toolTrace: [],
    researchSessionId: null, meta: { sport: 'nba', date: input.date, researchComplete: false } };
  if (!found || found.status !== 'CURRENT') throw new Error(found?.status === 'QUOTE_REFRESH_REQUIRED'
    ? 'V1_SNAPSHOT_QUOTE_EXPIRED' : 'V1_SNAPSHOT_SCOPE_INVALID');
  const allowed = input.saved ? new Set(input.saved.nbaV1Discovery!.candidateIds) : null;
  const discovery = found.session.nbaV1Discovery!;
  const candidateIds = allowed ? discovery.candidateIds.filter(id => allowed.has(id)) : discovery.candidateIds;
  if (!candidateIds.length) return { reply: 'No current selections match the previously researched scope. No quote purchase was started.',
    results: [], closestMisses: [], toolTrace: [], researchSessionId: null,
    meta: { sport: 'nba', date: input.date, researchComplete: false } };
  const references = input.saved
    ? discovery.publications.map(ref => input.publications.find(old => old.runId === ref.runId && old.gameId === ref.gameId
      && old.eventId === ref.eventId) ?? (() => { throw new Error('V1_SNAPSHOT_SCOPE_INVALID'); })())
    : discovery.publications;
  const session: ResearchSession = { ...found.session, nbaV1Discovery: { ...discovery, candidateIds, publications: references } };
  const id = allowed ? await saveResearchSession(session) : found.id;
  const sort = /best\s+value|highest\s+ev/i.test(query) ? 'BEST_VALUE'
    : /most\s+likely|safest|highest\s+probability/i.test(query) ? 'MOST_LIKELY' : 'BEST';
  const delivery = await buildV1SnapshotDelivery(session, sort, found.intent.linePreference === 'LOW_THRESHOLD');
  if (prior) await prior.verifyCurrent();
  await delivery.verifyCurrent();
  return { reply: `${/\brefresh\b/i.test(query)
    ? 'Retained NBA research was revalidated; no new sportsbook quote was purchased.'
    : 'Current verified NBA research is shown below.'} Estimates are unvalidated, not betting recommendations.`,
    results: [], closestMisses: [], toolTrace: [], researchSessionId: id, nbaPresentation: delivery.presentation,
    verifyNBASnapshot: async () => { if (prior) await prior.verifyCurrent(); await delivery.verifyCurrent(); },
    meta: { sport: 'nba', date: input.date, status: 'SUCCESS', researchComplete: false,
      partialCoverage: !delivery.currentCoverageComplete, rankingSource: 'VERIFIED_RANKING_SNAPSHOT',
      quoteRefreshRequired: delivery.quoteRefreshRequired, candidatesFound: candidateIds.length,
      gamesFound: found.games, nbaMarketCoverage: delivery.marketCoverage },
  };
}
