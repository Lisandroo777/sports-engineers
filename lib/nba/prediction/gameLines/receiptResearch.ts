import type { NBAContextSnapshot } from '../../context/types';
import { expiredNBAResearchMarkets, nbaResearchMarketCoverage, normalizeNBAResearchReceipt, type NBAResearchReceipt } from '../researchReceipt';
import { sameLocalSlateTeam } from '../localSlateTeamIdentity';
import { assessNBAGameAvailability } from './availability';
import { projectNBAGame } from './model';
import { buildGameRecommendation, withoutScenarios, type GameRecommendation, type ModeledGameResearch } from './recommendations';
import type { GameQuote } from './types';
import type { NBAIntelligenceSnapshot } from '../../intelligence/types';
import type { PreparedFinderHistory } from '../preparedFinderHistory';

const GAME_MARKETS = ['h2h', 'spreads', 'totals', 'team_totals'] as const;
type Expected = { id: string; tipoff: string; homeTeam: string; awayTeam: string };

export function researchV1ReceiptGameLines(input: { snapshot: NBAContextSnapshot; receipt: NBAResearchReceipt;
  expected: Expected; gameId: string; homeTeamId: number; awayTeamId: number; scheduledStart: string; predictionAt: string;
  intelligence?: NBAIntelligenceSnapshot | null; participationEvidence?: readonly PreparedFinderHistory[];
  omitExpiredMarkets?: boolean }) {
  const { snapshot, receipt, expected, predictionAt } = input;
  const predictionTime = Date.parse(predictionAt);
  const target = snapshot.target;
  if (!Number.isFinite(predictionTime) || !Number.isFinite(Date.parse(snapshot.asOf))
    || Date.parse(snapshot.asOf) > predictionTime || target.gameId !== input.gameId
    || target.homeTeamId !== input.homeTeamId || target.awayTeamId !== input.awayTeamId
    || Date.parse(target.startsAt) !== Date.parse(input.scheduledStart)
    || Math.abs(Date.parse(expected.tipoff) - Date.parse(input.scheduledStart)) > 900000
    || target.completed || predictionTime >= Date.parse(target.startsAt)) throw new Error('V1_GAME_LINE_EVIDENCE_INVALID');
  const markets = GAME_MARKETS.filter(market => receipt.requestedMarkets.includes(market));
  if (!markets.length) throw new Error('V1_GAME_LINE_SCOPE_INVALID');
  const coverage = nbaResearchMarketCoverage(receipt, expected, [...markets], predictionTime);
  const stale = coverage.filter(market => market.needsRefresh).map(market => market.id);
  const expired = input.omitExpiredMarkets ? new Set(expiredNBAResearchMarkets(receipt, expected, stale, predictionTime)) : new Set<string>();
  if (stale.some(market => !expired.has(market))) throw new Error('V1_GAME_LINE_RECEIPT_INVALID');
  const quotes: GameQuote[] = normalizeNBAResearchReceipt(receipt, expected, undefined, predictionTime).flatMap(quote => {
    if (!markets.some(market => market === quote.sourceMarket) || expired.has(quote.sourceMarket) || quote.player) return [];
    const side = (name: string | null) => name === expected.homeTeam ? 'HOME' as const
      : name === expected.awayTeam ? 'AWAY' as const : null;
    const market = quote.sourceMarket === 'h2h' ? 'MONEYLINE' : quote.sourceMarket === 'spreads' ? 'SPREAD'
      : quote.sourceMarket === 'totals' ? 'TOTAL' : 'TEAM_TOTAL';
    const team = side(quote.team);
    const selection = market === 'MONEYLINE' || market === 'SPREAD' ? side(quote.selection)
      : quote.selection === 'Over' ? 'OVER' : quote.selection === 'Under' ? 'UNDER' : null;
    if (!selection || market === 'TEAM_TOTAL' && !team) return [];
    return [{ provider: 'THE_ODDS_API', eventId: quote.eventId, homeTeam: quote.homeTeam, awayTeam: quote.awayTeam,
      commenceTime: quote.tipoff, sportsbookKey: quote.bookKey, sportsbook: quote.book, market, selection,
      team, line: quote.line, americanOdds: quote.odds, updatedAt: quote.updatedAt, observedAt: quote.observedAt,
      period: 'FULL_GAME' } satisfies GameQuote];
  });
  if (!sameLocalSlateTeam(receipt.data.home_team, expected.homeTeam)
    || !sameLocalSlateTeam(receipt.data.away_team, expected.awayTeam)) throw new Error('V1_GAME_LINE_EVIDENCE_INVALID');
  const projection = projectNBAGame({ snapshot, predictionAt });
  const availability = assessNBAGameAvailability(snapshot, input.intelligence ?? null, predictionAt,
    input.participationEvidence ?? []);
  const binding = { sourceGameId: input.gameId, eventId: expected.id, homeTeam: expected.homeTeam, awayTeam: expected.awayTeam };
  const home = { id: input.homeTeamId, name: expected.homeTeam };
  const away = { id: input.awayTeamId, name: expected.awayTeam };
  const recommendations: GameRecommendation[] = quotes.map(quote =>
    buildGameRecommendation(projection, quote, binding, { ...availability, assessment: availability }, new Date(predictionTime)))
    .filter(row => row.assessment.status === 'PRICED').map(row => ({ ...row, home, away }));
  const modeled: ModeledGameResearch = { recommendationType: 'GAME', gameId: input.gameId, home, away,
    projection: withoutScenarios(projection), availability, quotes,
    status: quotes.length ? 'QUOTE_AVAILABLE' : projection.status === 'AVAILABLE' ? 'MODELED_NOT_BETTABLE' : 'RESEARCH_UNAVAILABLE',
    reason: quotes.length ? `Receipt-bound game-line research; model ${projection.status} and unvalidated. ${availability.blockers.join(' ')}`
      : expired.size ? 'Expired game-line markets are excluded; no price or EV invented.'
        : 'Requested game-line markets have no posted verified quote; no price or EV invented.' };
  return { recommendations, modeled, coverage };
}
