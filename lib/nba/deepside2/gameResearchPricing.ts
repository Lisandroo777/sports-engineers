import { assessGameMarket } from '../prediction/gameLines/markets';
import type { QuoteBinding, GameProjection, GameQuote } from '../prediction/gameLines/types';
import type { NBAResearchQuote } from '../prediction/researchReceipt';

export type Deepside2GameResearchPrice = Readonly<{
  marketId: 'h2h' | 'spreads' | 'totals' | 'team_totals';
  selection: 'HOME' | 'AWAY' | 'OVER' | 'UNDER';
  team: 'HOME' | 'AWAY' | null;
  line: number | null;
  americanOdds: number;
  sportsbook: string;
  sportsbookKey: string;
  quoteTimestamp: string;
  observedAt: string;
  providerTipoff: string;
  expiresAt: string;
  receiptHash: string;
  projection: number;
  uncertainty: number;
  sampleSize: number;
  winProbability: number;
  lossProbability: number;
  pushProbability: number;
  expectedValuePercent: number;
  modelVersion: string;
  modelRevisionBinding: 'UNVERIFIED';
  sourceStatus: 'VERIFIED_AT_CAPTURE';
  validationStatus: 'UNVALIDATED';
}>;

export function priceDeepside2GameResearch(
  model: GameProjection, quotes: readonly NBAResearchQuote[], receiptHash: string, binding: QuoteBinding,
): Deepside2GameResearchPrice[] {
  if (!model.means || !model.profiles || !model.uncertainty || model.status !== 'AVAILABLE') return [];
  if (!/^[a-f0-9]{64}$/.test(receiptHash)) throw new Error('DEEPSIDE2_GAME_RECEIPT_INVALID');
  const prices: Deepside2GameResearchPrice[] = [];
  for (const quote of quotes) {
    if (quote.odds < -600 || quote.player !== null || quote.period !== 'FULL_GAME'
      || (quote.sourceMarket !== 'h2h' && quote.sourceMarket !== 'spreads'
        && quote.sourceMarket !== 'totals' && quote.sourceMarket !== 'team_totals')) continue;
    const side = quote.selection === quote.homeTeam ? 'HOME' : quote.selection === quote.awayTeam ? 'AWAY'
      : quote.selection === 'Over' ? 'OVER' : quote.selection === 'Under' ? 'UNDER' : null;
    const team = quote.team === quote.homeTeam ? 'HOME' : quote.team === quote.awayTeam ? 'AWAY' : null;
    const market = quote.sourceMarket === 'h2h' ? 'MONEYLINE' : quote.sourceMarket === 'spreads' ? 'SPREAD'
      : quote.sourceMarket === 'totals' ? 'TOTAL' : 'TEAM_TOTAL';
    if (!side) continue;
    const normalized: GameQuote = {
      provider: 'THE_ODDS_API', eventId: quote.eventId, homeTeam: quote.homeTeam, awayTeam: quote.awayTeam,
      commenceTime: quote.tipoff, sportsbookKey: quote.bookKey, sportsbook: quote.book, market,
      selection: side, team, line: quote.line, americanOdds: quote.odds,
      updatedAt: quote.updatedAt, observedAt: quote.observedAt, period: 'FULL_GAME',
    };
    const assessment = assessGameMarket(model, normalized, binding);
    const expiry = Math.min(Date.parse(quote.updatedAt) + 300_000, Date.parse(model.startsAt), Date.parse(quote.tipoff));
    if (assessment.status !== 'PRICED' || assessment.winProbability === null || assessment.lossProbability === null
      || assessment.pushProbability === null || assessment.evPercent === null
      || !Number.isFinite(expiry) || expiry <= Date.parse(model.predictionAt)) continue;
    const projection = market === 'MONEYLINE' || market === 'SPREAD'
      ? (side === 'HOME' ? model.means.margin : -model.means.margin)
      : market === 'TOTAL' ? model.means.total
        : team === 'HOME' ? model.means.homeScore : model.means.awayScore;
    const uncertainty = market === 'MONEYLINE' || market === 'SPREAD' ? model.uncertainty.margin
      : market === 'TOTAL' ? model.uncertainty.total
        : team === 'HOME' ? model.uncertainty.homeScore : model.uncertainty.awayScore;
    prices.push({
      marketId: quote.sourceMarket, selection: side, team,
      line: quote.line, americanOdds: quote.odds, sportsbook: quote.book, sportsbookKey: quote.bookKey,
      quoteTimestamp: quote.updatedAt, observedAt: quote.observedAt, providerTipoff: quote.tipoff, expiresAt: new Date(expiry).toISOString(),
      receiptHash, projection, uncertainty, sampleSize: Math.min(model.profiles.home.sampleSize, model.profiles.away.sampleSize),
      winProbability: assessment.winProbability, lossProbability: assessment.lossProbability,
      pushProbability: assessment.pushProbability, expectedValuePercent: assessment.evPercent,
      modelVersion: model.modelVersion, modelRevisionBinding: 'UNVERIFIED',
      sourceStatus: 'VERIFIED_AT_CAPTURE', validationStatus: 'UNVALIDATED',
    });
  }
  return prices;
}
