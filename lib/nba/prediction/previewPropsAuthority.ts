import { AsyncLocalStorage } from 'node:async_hooks';
import type { VerifiedNBAOperatorGrant } from '../operatorGrant';
import { isPreviewNBAPropsApproval } from './previewPointsScope';

const authority = new AsyncLocalStorage<{ grant: VerifiedNBAOperatorGrant; active: boolean }>();

export function withPreviewNBAPropsAuthority<T>(grant: VerifiedNBAOperatorGrant, operation: () => Promise<T>): Promise<T> {
  const games = grant.games;
  if (!games || !isPreviewNBAPropsApproval({ sport: 'nba', date: grant.date, maxCredits: grant.maxCredits,
    maxGames: games.length, selectedGameIds: games.map(game => game.gameId), marketIds: grant.markets,
    planToken: grant.planToken, operatorGrantGames: games })) throw new Error('NBA_PREVIEW_PROPS_SCOPE_INVALID');
  const scope = { grant, active: true };
  return authority.run(scope, async () => {
    try { return await operation(); } finally { scope.active = false; }
  });
}

export function hasPreviewNBAPropsAuthority(): boolean {
  return authority.getStore()?.active === true;
}

export function isAuthorizedPreviewNBAPropsRequest(path: string, params: Record<string, string>): boolean {
  const scope = authority.getStore();
  if (!scope?.active || Object.keys(params).sort().join('|') !== 'markets|oddsFormat|regions'
    || params.regions !== 'us,us2' || params.oddsFormat !== 'american') return false;
  const eventId = path.match(/^\/sports\/basketball_nba\/events\/([a-f0-9]{32})\/odds$/)?.[1];
  const game = scope.grant.games?.find(entry => entry.eventId === eventId);
  const markets = params.markets?.split(',') ?? [];
  return !!game && markets.length > 0 && new Set(markets).size === markets.length
    && markets.every(market => game.refreshMarkets.includes(market));
}