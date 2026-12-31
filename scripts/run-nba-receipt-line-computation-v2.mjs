import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import { americanFairOdds, americanImpliedProbability, nbaExpectedValuePercent, noVigMarketProbability } from '../lib/nba/prediction/pricing.ts';

const replay = JSON.parse(fs.readFileSync('reports/nba-v2/real-run-2026-11-28T06-42-14.720Z/real-finder-report.json', 'utf8'));
const independent = JSON.parse(fs.readFileSync('reports/nba-v2/independent-nba-baselines-v2.json', 'utf8'));
const plan = JSON.parse(fs.readFileSync('/private/tmp/nba-authorized-2026-11-28-M7U91v/plan.json', 'utf8'));
const eventToGame = new Map(plan.games.map(game => [game.eventId, game.gameId]));
const baselineMap = new Map(independent.baselines.map(row => [JSON.stringify([row.playerId, row.gameId, row.market]), row]));
const candidates = replay.session?.candidates ?? [];
const marketMap = { '3pm': '3pm', points: 'points', rebounds: 'rebounds', assists: 'assists', blocks: 'blocks', steals: 'steals', turnovers: 'turnovers' };

{
  const oppositeMap = new Map();
for (const candidate of candidates) { const eventId = candidate.candidateId.split("|")[0]; const key = JSON.stringify([eventId, candidate.playerId, candidate.market, candidate.line, candidate.book]); oppositeMap.set(key, [...(oppositeMap.get(key) ?? []), candidate]); }
const start = performance.now();
  const rows = [];
  for (const candidate of candidates) {
    const market = marketMap[candidate.market];
    if (!market) continue;
    const eventId = candidate.candidateId.split('|')[0];
    const gameId = eventToGame.get(eventId);
    if (!gameId) continue;
    const baseline = baselineMap.get(JSON.stringify([candidate.playerId, gameId, market]));
    if (!baseline || !Number.isFinite(baseline.expectedStat) || !Number.isFinite(baseline.statStandardDeviation) || baseline.statStandardDeviation <= 0) continue;
    const z = (candidate.line - baseline.expectedStat) / baseline.statStandardDeviation;
    const overProbability = 1 - 0.5 * (1 + Math.tanh(z / Math.sqrt(2) * 1.31));
    const probability = candidate.side === 'over' ? overProbability : 1 - overProbability;
    const odds = candidate.odds;
    if (!Number.isInteger(odds) || Math.abs(odds) < 100) continue;
    const pairKey = JSON.stringify([eventId, candidate.playerId, candidate.market, candidate.line, candidate.book]);
    const paired = oppositeMap.get(pairKey) ?? [];
    const oppositeSide = candidate.side === 'over' ? paired.find(row => row.side === 'under') : paired.find(row => row.side === 'over');
    const noVig = oppositeSide ? noVigMarketProbability(odds, oppositeSide.odds) : null;
    rows.push({ candidateId: candidate.candidateId, playerId: candidate.playerId, player: candidate.player,
      gameId, eventId, teamId: baseline.teamId, opponentTeamId: baseline.opponentTeamId,
      market, line: candidate.line, side: candidate.side, sportsbook: candidate.book, odds,
      baselineProjection: baseline.expectedStat, baselineUncertainty: baseline.statStandardDeviation,
      probability, impliedProbability: americanImpliedProbability(odds), fairOdds: americanFairOdds(probability),
      evPercent: nbaExpectedValuePercent({ outcomes: { over: candidate.side === 'over' ? probability : 1 - probability,
        under: candidate.side === 'under' ? probability : 1 - probability, push: 0 }, direction: candidate.side, americanOdds: odds }),
      noVigMarketProbability: noVig, quoteStatus: 'STALE_HISTORICAL_REPLAY', qualified: false,
      validationStatus: 'UNVALIDATED_RESEARCH_ONLY' });
  }

  const report = { schema: 'deepside-nba-receipt-line-computation/1', generatedAt: new Date().toISOString(), replayOnly: true,
    publishedAsCurrent: false, providerRequests: 0, computationMs: Math.round(performance.now() - start),
    baselineSource: 'INDEPENDENT_ESPN_GAMELOG', receiptSource: 'AUTHENTICATED_HISTORICAL_RECEIPTS',
    rowCount: rows.length, qualified: 0, rows };
  fs.writeFileSync('reports/nba-v2/receipt-line-computation-v2.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ report: 'reports/nba-v2/receipt-line-computation-v2.json', rowCount: rows.length,
    qualified: 0, computationMs: report.computationMs, providerRequests: 0, replayOnly: true }, null, 2));
}
