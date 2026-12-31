import { NBA_MINIMUM_STAT_GAMES } from '../prediction/historyCoverage';
import type { Deepside2GameResearchPrice } from './gameResearchPricing';
import { validDeepside2GameResearchPrice } from './gameResearchValidation';

export type ResearchRanking = 'BEST' | 'MOST_LIKELY' | 'BEST_VALUE' | 'LOW_THRESHOLD' | 'STRAIGHTS';

type Price = {
  line: number; direction: 'over' | 'under'; americanOdds: number; sportsbook: string;
  quoteTimestamp: string; observedAt: string; expiresAt: string; providerTipoff?: string;
  probabilities: { over: number; under: number; push: number } | null;
  expectedValuePercent: number | null;
  sourceStatus: 'VERIFIED_AT_CAPTURE'; validationStatus: 'UNVALIDATED';
};
type Market = {
  id: string; label: string; projection: number | null; usableSampleSize: number;
  reliability: string; reasons: readonly string[]; pricedResearch?: readonly Price[];
};
type Player = {
  playerId: number; playerName: string; markets: readonly Market[];
  evidence?: readonly { state: string; metric?: string; sourceRefs: readonly { sha256: string | null }[] }[];
};
type Game = { gameId: string; matchup: string; tipoff: string; playerMarkets: readonly Player[];
  sources?: readonly { provider: string; url: string; sha256: string }[];
  gameModel?: { risks: readonly string[] } | null; gamePricedResearch?: readonly Deepside2GameResearchPrice[] };
type RankedPlayerResearch = {
  kind: 'PLAYER';
  id: string; game: Game; player: Player; market: Market; price: Price;
  probability: number; lowThreshold: boolean; sourceEvidenceCount: number;
};
type RankedGameResearch = {
  kind: 'GAME';
  id: string; game: Game; price: Deepside2GameResearchPrice;
  probability: number; lowThreshold: boolean; sourceEvidenceCount: number;
};
export type RankedResearch = RankedPlayerResearch | RankedGameResearch;

export function rankDeepside2Research(
  games: readonly Game[], view: ResearchRanking, now: number, limit: number | null = 25,
): RankedResearch[] {
  if (!Number.isFinite(now)) throw new Error('DEEPSIDE2_RANKING_TIME_INVALID');
  if (limit !== null && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('DEEPSIDE2_RANKING_LIMIT_INVALID');
  const selections = new Map<string, RankedResearch>();
  const addSelection = (key: string, row: RankedResearch) => {
    const previous = selections.get(key);
    const updated = Date.parse(row.price.quoteTimestamp);
    const previousUpdated = previous ? Date.parse(previous.price.quoteTimestamp) : 0;
    const observed = Date.parse(row.price.observedAt);
    const previousObserved = previous ? Date.parse(previous.price.observedAt) : 0;
    if (!previous || row.price.americanOdds > previous.price.americanOdds
      || row.price.americanOdds === previous.price.americanOdds
        && (updated > previousUpdated || updated === previousUpdated
          && (observed > previousObserved || observed === previousObserved && row.id < previous.id))) {
      selections.set(key, row);
    }
  };
  const evidenceCounts = new Map<Player, number>();
  for (const game of games) {
    if (!Number.isFinite(Date.parse(game.tipoff)) || Date.parse(game.tipoff) <= now) continue;
    for (const player of game.playerMarkets) for (const market of player.markets) {
      if (market.projection === null || !Number.isFinite(market.projection)
        || !['HIGH', 'MEDIUM', 'LOW'].includes(market.reliability)
        || !Number.isSafeInteger(market.usableSampleSize) || market.usableSampleSize < NBA_MINIMUM_STAT_GAMES
        || !player.evidence?.some(item => item.state === 'AVAILABLE' && item.metric === 'historical_player_game_logs'
          && item.sourceRefs.some(source => typeof source.sha256 === 'string' && /^[a-f0-9]{64}$/.test(source.sha256)))) continue;
      for (const price of market.pricedResearch ?? []) {
        const probability = price.probabilities?.[price.direction];
        const updated = Date.parse(price.quoteTimestamp);
        const observed = Date.parse(price.observedAt);
        const expires = Date.parse(price.expiresAt);
        const providerStart = price.providerTipoff === undefined ? Infinity : Date.parse(price.providerTipoff);
        if (price.sourceStatus !== 'VERIFIED_AT_CAPTURE' || price.validationStatus !== 'UNVALIDATED'
          || !price.probabilities || probability == null || !Number.isFinite(probability) || probability < 0 || probability > 1
          || [price.probabilities.over, price.probabilities.under, price.probabilities.push].some(value =>
            !Number.isFinite(value) || value < 0 || value > 1)
          || Math.abs(price.probabilities.over + price.probabilities.under + price.probabilities.push - 1) > 1e-9
          || price.expectedValuePercent === null || !Number.isFinite(price.expectedValuePercent)
          || !Number.isFinite(price.line) || price.line < 0
          || typeof price.sportsbook !== 'string' || !price.sportsbook.trim()
          || !Number.isInteger(price.americanOdds) || price.americanOdds < -600
          || price.americanOdds > -100 && price.americanOdds < 100
          || ![updated, observed, expires].every(Number.isFinite) || updated > observed || observed > now
          || price.providerTipoff !== undefined && (!Number.isFinite(providerStart)
            || Math.abs(providerStart - Date.parse(game.tipoff)) > 900_000)
          || expires !== Math.min(updated + 300_000, Date.parse(game.tipoff), providerStart) || expires <= now) continue;
        const loss = price.direction === 'over' ? price.probabilities.under : price.probabilities.over;
        const payout = price.americanOdds > 0 ? price.americanOdds / 100 : 100 / -price.americanOdds;
        if (Math.abs(price.expectedValuePercent - (probability * payout - loss) * 100) > 1e-8) continue;
        const lowThreshold = probability >= 0.8 && market.usableSampleSize >= 8
          && (price.direction === 'over' ? price.line < market.projection : price.line > market.projection);
        let sourceEvidenceCount = evidenceCounts.get(player);
        if (sourceEvidenceCount === undefined) {
          sourceEvidenceCount = player.evidence?.filter(item => item.state === 'AVAILABLE'
            && item.sourceRefs.some(source => typeof source.sha256 === 'string' && /^[a-f0-9]{64}$/.test(source.sha256))).length ?? 0;
          evidenceCounts.set(player, sourceEvidenceCount);
        }
        addSelection(JSON.stringify(['PLAYER', game.gameId, player.playerId, market.id, price.direction, price.line]),
          { kind: 'PLAYER', id: [game.gameId, player.playerId, market.id, price.direction, price.line, price.sportsbook].join(':'),
            game, player, market, price, probability, lowThreshold, sourceEvidenceCount });
      }
    }
    for (const price of game.gamePricedResearch ?? []) {
      if (!validDeepside2GameResearchPrice(price, game.tipoff, price.observedAt)
        || Date.parse(price.observedAt) > now || Date.parse(price.expiresAt) <= now) continue;
      const favorable = price.line !== null && (price.marketId === 'spreads'
        ? price.projection + price.line > 0
        : price.marketId !== 'h2h' && (price.selection === 'OVER'
          ? price.projection > price.line : price.projection < price.line));
      const lowThreshold = price.winProbability >= 0.8 && price.sampleSize >= 10 && favorable;
      addSelection(JSON.stringify(['GAME', game.gameId, price.marketId, price.selection, price.team, price.line]),
        { kind: 'GAME', id: [game.gameId, price.marketId, price.selection, price.team, price.line, price.sportsbookKey].join(':'),
          game, price, probability: price.winProbability, lowThreshold, sourceEvidenceCount: 0 });
    }
  }
  const rows = [...selections.values()].filter(row =>
    (view !== 'LOW_THRESHOLD' || row.lowThreshold)
      && (view !== 'STRAIGHTS' || row.price.americanOdds >= -180));
  const sample = (row: RankedResearch) => row.kind === 'PLAYER' ? row.market.usableSampleSize : row.price.sampleSize;
  const strength = (row: RankedResearch) => {
    const value = Math.max(-1, Math.min(1, row.price.expectedValuePercent! / 100));
    return 0.5 * row.probability + 0.2 * value
      + 0.15 * Math.min(1, Math.max(0, sample(row)) / 20)
      + 0.15 * Math.min(1, row.sourceEvidenceCount / 5);
  };
  rows.sort((a, b) => (view === 'BEST' || view === 'LOW_THRESHOLD'
    ? strength(b) - strength(a)
    : view === 'MOST_LIKELY' || view === 'STRAIGHTS' ? b.probability - a.probability
      : b.price.expectedValuePercent! - a.price.expectedValuePercent!)
    || b.sourceEvidenceCount - a.sourceEvidenceCount || sample(b) - sample(a) || a.id.localeCompare(b.id));
  return limit === null ? rows : rows.slice(0, limit);
}

