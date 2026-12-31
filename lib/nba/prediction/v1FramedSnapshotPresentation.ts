import { buildResearchSessionFromCandidates, type ResearchCandidateRecord } from '../../ai/agent/session';
import { nbaFinderCandidateToGeneric } from '../../ai/agent/tools';
import { unclassifiedNBAPropResearch } from './gameLines/presentationBridge';
import type { V1FramedPublishedFinderRead } from './v1SingleGameResearchBundle';
import { createV1StreamingRanking } from './v1StreamingRanking';

type Scope = Pick<ResearchCandidateRecord, 'candidateId' | 'player' | 'marketKey' | 'gameId'>;

// Only call inside the scoped verified reader. Its result remains provisional
// until that reader has completed all post-visit binding checks.
export async function prepareV1FramedSnapshotPresentation(read: V1FramedPublishedFinderRead, now: number) {
  const game = read.plan.games[0];
  if (!game || read.plan.games.length !== 1) throw new Error('V1_SNAPSHOT_GAME_MISMATCH');
  const finder = read.document.result;
  const bounds = new Map(read.validity.records.map(record => [record.candidateId, record]));
  if (bounds.size !== read.validity.records.length) throw new Error('V1_SNAPSHOT_DUPLICATE');
  const modeled = finder.modeledGames ?? [];
  const games = finder.gameCandidates ?? [];
  if (modeled.length > 1 || modeled.some(row => row.gameId !== game.gameId)
    || games.some(row => row.gameId !== game.gameId)) throw new Error('V1_SNAPSHOT_GAME_MISMATCH');
  const modeledGame = modeled[0] ?? null;
  const stream = createV1StreamingRanking({ date: read.plan.slateDate, query: 'Best NBA research', now,
    maxInputs: 50000, maxInputBytes: 16 * 1024 * 1024, maxRetainedBytes: 48 * 1024 * 1024,
    preserveBooks: true, candidateOrder: 'RESEARCH_SCORE' });
  const scope: Array<{ value: Scope; score: number; order: number }> = [];
  let scopeBytes = 0;
  await read.visitCandidates(candidate => {
    if (candidate.gameId !== game.gameId || candidate.eventId !== game.eventId) throw new Error('V1_SNAPSHOT_GAME_MISMATCH');
    const validity = bounds.get(candidate.id) ?? null;
    if (candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null) {
      const session = buildResearchSessionFromCandidates({ sport: 'nba', date: read.plan.slateDate,
        queryIntent: 'Best NBA research', candidates: [nbaFinderCandidateToGeneric(candidate)],
        toolMeta: { gamesFound: 1, gamesScheduled: 1, propsFound: 1, booksFound: 1,
          candidatesFound: 1, cached: false, dataFreshnessSeconds: null, budgetLimited: false } });
      const record = session.candidates[0];
      if (!record) throw new Error('V1_SNAPSHOT_CANDIDATE_INVALID');
      const value = { candidateId: record.candidateId, player: record.player, marketKey: record.marketKey, gameId: record.gameId };
      scopeBytes += Buffer.byteLength(JSON.stringify(value));
      if (scopeBytes > 8 * 1024 * 1024) throw new Error('V1_SNAPSHOT_SCOPE_LIMIT');
      scope.push({ value, score: record.researchScore, order: scope.length });
      const matchup = candidate.teamId != null && candidate.playerId != null
        ? read.document.matchupProofsByPlayer[`${candidate.teamId}:${candidate.playerId}`] : undefined;
      const stored = matchup ? { candidateId: record.candidateId, matchup,
        subject: { kind: 'PLAYER_PROP' as const, gameId: record.gameId ?? '',
          player: { id: record.playerId, name: record.player, team: record.team },
          market: { key: record.marketKey, label: record.market, line: record.line, side: record.direction } },
        seasonPhase: record.nbaPrediction?.targetPhase ?? null, seasonPhaseCertainty: 'VERIFIED' as const } : undefined;
      stream.addCandidate(record, validity, { stored, matchup, gameContext: modeledGame });
    } else {
      const input = unclassifiedNBAPropResearch([candidate])[0];
      if (!input) throw new Error('V1_SNAPSHOT_CANDIDATE_INVALID');
      const stamp = candidate.priceTimestamp == null ? NaN : Date.parse(candidate.priceTimestamp);
      const current = Number.isFinite(stamp) && stamp <= now && now - stamp <= 3600000;
      if ((input.quoteStatus === 'CURRENT') !== current) throw new Error('V1_SNAPSHOT_CLOCK_TRANSITION');
      stream.addResearch(input, validity, modeledGame);
    }
  });
  const gameBounds = new Map(games.flatMap(candidate => {
    const validity = bounds.get(candidate.candidateId);
    return validity ? [[candidate.candidateId, validity] as const] : [];
  }));
  stream.addGame(game.gameId, games, modeledGame, gameBounds);
  const presentation = stream.finish();
  scope.sort((a, b) => b.score - a.score || a.order - b.order);
  return { picks: presentation.picks, scopeCandidates: scope.map(row => row.value) };
}
