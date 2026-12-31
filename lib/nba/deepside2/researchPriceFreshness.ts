import type { Deepside2LiveResearchResult } from './liveResearchPipeline';

export function expireDeepside2ResearchPrices(result: Deepside2LiveResearchResult, now: number) {
  if (!Number.isFinite(now)) throw new Error('DEEPSIDE2_RESEARCH_FRESHNESS_INVALID');
  let expiredPriceCount = 0;
  const games = result.games.map(game => ({
    ...game,
    ...(game.gamePricedResearch ? { gamePricedResearch: game.gamePricedResearch.filter(price => {
      const expires = Date.parse(price.expiresAt);
      const current = Number.isFinite(expires) && expires > now;
      if (!current) expiredPriceCount++;
      return current;
    }) } : {}),
    playerMarkets: game.playerMarkets.map(player => ({
      ...player,
      markets: player.markets.map(market => {
        if (!market.pricedResearch) return market;
        const pricedResearch = market.pricedResearch.filter(price => {
          const expires = Date.parse(price.expiresAt);
          const current = Number.isFinite(expires) && expires > now;
          if (!current) expiredPriceCount++;
          return current;
        });
        return { ...market, pricedResearch };
      }),
    })),
  }));
  return { ...result, games, expiredPriceCount };
}
