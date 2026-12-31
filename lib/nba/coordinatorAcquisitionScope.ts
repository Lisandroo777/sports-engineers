import { isNBAFullSlateMarketScope, NBA_FULL_SLATE_MARKETS } from './fullSlateScope.ts';

export function resolveNBASingleGameAcquisitionMarkets(requested?: string): { markets: string[]; maxCredits: number } {
  const selected = requested === undefined ? [...NBA_FULL_SLATE_MARKETS] : requested.split(',');
  if (!isNBAFullSlateMarketScope(selected) || !selected.some(market => market.startsWith('player_'))) {
    throw new Error('COORDINATOR_MARKET_SCOPE_INVALID');
  }
  const markets = NBA_FULL_SLATE_MARKETS.filter(market => selected.includes(market));
  return { markets, maxCredits: markets.length * 2 };
}
