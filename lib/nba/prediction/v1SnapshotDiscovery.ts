import { saveResearchSession } from '../../ai/agent/sessionStore';
import type { ResearchSession } from '../../ai/agent/session';
import { interpretBettingIntent } from '../../../communication/intent';
import { readNBAEligibilitySnapshot, withNBAEligibilitySnapshot } from '../gameEligibility';
import { matchesNBAResearchCandidate, type NBAResearchFilter } from '../researchMarkets';
import { matchesNBARequestScope, parseNBARequestScope, requiresNBAPlayerClarification } from './gameLines/requestScope';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { recoverV1UnindexedAcquisitions } from './v1AcquisitionRecovery';
import { readV1CompletedSlatePublications } from './v1FullSlateExecutionCoordinator';
import { captureV1RankingSnapshot, readV1RankingSnapshot } from './v1RankingSnapshot';
import { NBA_FULL_SLATE_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { withV1ResearchReadConsistency } from './v1ResearchReadConsistency';
import type { V1MarketCoverageRecord } from './v1MarketCoverage';

function coverageIsSufficient(record: V1MarketCoverageRecord | undefined,
  market: string, playerNames: ReadonlySet<string>, now: number): boolean {
  if (!record || !Number.isSafeInteger(record.expiresAt) || record.expiresAt <= now) return false;
  if (record.state === 'NOT_POSTED') return true;
  if (!(NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market)) return record.state === 'RESEARCHED';
  const players = record.playerCoverage;
  if (!Array.isArray(players) || players.length === 0) return false;
  if (playerNames.size) {
    return [...playerNames].every(name => players.some(player => player.playerName.trim().replace(/\s+/g, ' ')
      .toLocaleLowerCase('en-US') === name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US')
      && player.state === 'RESEARCHED' && player.playerId !== null && player.candidateCount > 0));
  }
  return record.state === 'RESEARCHED' && players.every(player => player.state === 'RESEARCHED'
    && player.playerId !== null && player.candidateCount > 0);
}

export function discoverV1CompletedSnapshotSlate(input: {
  executionId: string; date: string; query: string; markets: string[]; filter: NBAResearchFilter; selectedGameIds?: string[];
}) {
  return withV1ResearchReadConsistency(input.date, () => withNBAEligibilitySnapshot(async () => {
    const scope = parseNBARequestScope(input.query);
    if (scope.clarification) return { status: 'CLARIFY' as const, message: scope.clarification };
    const executions = await readV1CompletedSlatePublications(input);
    return discoverV1SnapshotPublications({ ...input, executions });
  }));
}

export function discoverV1SnapshotPublications(input: {
  date: string; query: string; markets: string[]; filter: NBAResearchFilter;
  executions: Array<{ runId: string; gameId: string; eventId: string }>;
  captureMissing?: boolean;
}) {
  return withV1ResearchReadConsistency(input.date, () => withNBAEligibilitySnapshot(async () => {
    const scope = parseNBARequestScope(input.query);
    if (scope.clarification) return { status: 'CLARIFY' as const, message: scope.clarification };
    const executions = input.executions;
    if (new Set(executions.map(game => game.gameId)).size !== executions.length
      || new Set(executions.map(game => game.runId)).size !== executions.length) throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    const [reconciliation, eligibility] = await Promise.all([
      recoverV1UnindexedAcquisitions(input.date),
      readNBAEligibilitySnapshot(input.date),
    ]);
    if (executions.some(game => reconciliation.failedGames.includes(game.gameId))) {
      throw new Error('NBA_ACQUISITION_RECONCILIATION_FAILED');
    }
    if (executions.some(game => reconciliation.pendingGames.includes(game.gameId))) {
      throw new Error('NBA_ACQUISITION_RECONCILIATION_REQUIRED');
    }
    if (!input.markets.length || new Set(input.markets).size !== input.markets.length
      || input.markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))) {
      throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    }
    const snapshots = await Promise.all(executions.map(async execution => {
      let snapshot = await readV1RankingSnapshot(execution.runId);
      if (!snapshot && input.captureMissing) {
        await captureV1RankingSnapshot(execution.runId);
        snapshot = await readV1RankingSnapshot(execution.runId);
      }
      if (!snapshot || snapshot.date !== input.date || snapshot.game.gameId !== execution.gameId
        || snapshot.game.eventId !== execution.eventId) throw new Error('V1_SNAPSHOT_BINDING_CHANGED');
      return snapshot;
    }));
    if (snapshots.some(snapshot => snapshot.scopeCandidates === undefined || snapshot.marketCoverage === undefined)) {
      return { status: 'LEGACY_SNAPSHOT' as const };
    }
    const candidates = snapshots.flatMap(snapshot => snapshot.scopeCandidates ?? []);
    const intent = interpretBettingIntent(input.query, candidates, null, 'nba');
    if (intent.clarification) return { status: 'CLARIFY' as const, message: intent.clarification };
    if (requiresNBAPlayerClarification(input.query, intent.players, scope.includedTeams)) {
      return { status: 'CLARIFY' as const, message: 'Which player or matchup would you like to research?' };
    }
    const playerNames = new Set(intent.players.map(player => player.toLowerCase()));
    const now = Date.now();
    const eligible = eligibility.schedule.filter(game => matchesNBARequestScope(scope,
      [game.homeTeam.displayName, game.awayTeam.displayName]) && !game.completed
      && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > now));
    const byGame = new Map(snapshots.map(snapshot => [snapshot.game.gameId, snapshot]));
    const matched = eligible.flatMap(game => {
      const snapshot = byGame.get(game.id);
      if (!snapshot || eligibility.statuses.get(game.id) !== 'SCHEDULED'
        || Date.parse(game.gameTime) !== Date.parse(snapshot.game.scheduledStart)
        || !sameLocalSlateTeam(game.homeTeam.displayName, snapshot.game.home)
        || !sameLocalSlateTeam(game.awayTeam.displayName, snapshot.game.away)) return [];
      if (playerNames.size && !snapshot.scopeCandidates?.some(candidate => playerNames.has(candidate.player.toLowerCase()))) return [];
      return [snapshot];
    });
    const ids = new Set<string>();
    for (const snapshot of matched) for (const { pick } of snapshot.records) {
      if (pick.subject.kind === 'PLAYER_PROP' && playerNames.size && !playerNames.has(pick.subject.player.name.toLowerCase())
        || pick.subject.kind === 'GAME_LINE' && playerNames.size) continue;
      const side = pick.subject.kind === 'PLAYER_PROP' ? pick.subject.market.side : pick.subject.market.selection;
      if (!matchesNBAResearchCandidate(input.filter, pick.subject.market.key, side,
        { player: pick.subject.kind === 'PLAYER_PROP' ? pick.subject.player.name : null, odds: pick.pricing.americanOdds })) continue;
      if (ids.has(pick.candidateId)) throw new Error('CURRENT_PUBLICATION_CANDIDATE_CONFLICT');
      ids.add(pick.candidateId);
    }
    if (!matched.length) return null;
    if (!ids.size) {
      const expired = matched.some(snapshot => snapshot.scopeCandidates?.some(candidate =>
        (!playerNames.size || playerNames.has(candidate.player.toLowerCase()))
        && matchesNBAResearchCandidate({ ...input.filter, minOdds: undefined, maxOdds: undefined },
          candidate.marketKey, '', { player: candidate.player })
        && snapshot.excluded.some(row => row.candidateId === candidate.candidateId && 'quoteExpired' in row && row.quoteExpired === true)));
      return expired ? { status: 'QUOTE_REFRESH_REQUIRED' as const } : null;
    }
    const matchedGames = new Map(matched.map(snapshot => [snapshot.game.gameId, snapshot]));
    const coverage = eligible.filter(game => !playerNames.size || matchedGames.has(game.id)).flatMap(game => {
      const status = Number.isFinite(Date.parse(game.gameTime)) ? eligibility.statuses.get(game.id) ?? 'UNKNOWN' : 'UNKNOWN';
      if (status === 'NOT_SCHEDULED') return [];
      const snapshot = matchedGames.get(game.id);
      const marketCoverage = snapshot?.marketCoverage ?? [];
      const missingMarkets = input.markets.filter(market => !marketCoverage.some(row => row.market === market
        && coverageIsSufficient(row, market, playerNames, now)));
      return [{ gameId: game.id, eventId: snapshot?.game.eventId ?? null,
        state: snapshot ? missingMarkets.length ? 'INCOMPLETE_RESEARCH' as const : 'RESEARCHED' as const : 'NOT_FETCHED' as const,
        reason: `${game.awayTeam.displayName} at ${game.homeTeam.displayName}: ${snapshot && !missingMarkets.length
          ? 'publication snapshot and requested market coverage are verified.'
          : snapshot ? `market coverage is unverified for ${missingMarkets.join(', ')}.`
          : 'current game eligibility or publication snapshot could not be verified.'}` }];
    });
    const researchComplete = eligible.length > 0 && matched.length === eligible.length
      && coverage.length === eligible.length && coverage.every(game => game.state === 'RESEARCHED');
    const marketCoverage = matched.flatMap(snapshot => (snapshot.marketCoverage ?? [])
      .filter(row => input.markets.includes(row.market)).map(row => ({ ...row, gameId: snapshot.game.gameId })));
    const session: ResearchSession = { sport: 'nba', date: input.date, queryIntent: input.query,
      generatedAt: new Date().toISOString(), candidates: [], scopeGameIds: matched.map(snapshot => snapshot.game.gameId),
      toolMeta: { gamesFound: matched.length, gamesScheduled: coverage.length, propsFound: 0, booksFound: 0,
        candidatesFound: ids.size, eliteFound: 0, cached: true, dataFreshnessSeconds: null, budgetLimited: false,
        partialCoverage: !researchComplete, researchComplete, nbaGameCoverage: coverage, nbaMarketCoverage: marketCoverage },
      nbaV1Discovery: { snapshotOnly: true, candidateIds: [...ids], markets: [...input.markets], publications: matched.map(snapshot => ({
        runId: snapshot.runId, manifestHash: snapshot.manifestHash, candidateHash: snapshot.candidateHash,
        gameId: snapshot.game.gameId, eventId: snapshot.game.eventId, slateDate: snapshot.date, synthetic: false,
      })) } };
    const id = await saveResearchSession(session);
    return { status: 'CURRENT' as const, id, intent, games: matched.length, candidates: ids.size, session, snapshots: matched };
  }));
}
