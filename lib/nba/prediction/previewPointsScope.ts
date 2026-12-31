export const PREVIEW_POINTS_EVENT_ID = 'a5d2d9c68b7446860de658aa4bc33c5b';
export const PREVIEW_POINTS_GAME_ID = '401909945';
export const PREVIEW_POINTS_DATE = '2026-11-08';
export const PREVIEW_LIVE_POINTS_EVENT_ID = '07361a8381206817e27bd2697fad7479';
export const PREVIEW_LIVE_POINTS_GAME_ID = '401909952';
export const PREVIEW_LIVE_POINTS_DATE = '2026-11-09';
export const PREVIEW_NBA_PROPS_DATE = '2026-11-13';
export const PREVIEW_NBA_PROPS_MAX_CREDITS = 144;
export const PREVIEW_NBA_PROPS_MARKETS = ['player_points', 'player_rebounds', 'player_assists', 'player_threes',
  'player_points_rebounds_assists', 'player_points_rebounds', 'player_points_assists', 'player_rebounds_assists'] as const;

export function isPreviewNBAPropsApproval(approval: {
  sport?: string; date?: string; maxCredits?: number; maxGames?: number; selectedGameIds?: readonly string[];
  marketIds?: readonly string[]; planToken?: string;
  operatorGrantGames?: readonly { gameId: string; eventId: string; refreshMarkets: readonly string[] }[];
}): boolean {
  const games = approval.operatorGrantGames;
  const markets = approval.marketIds;
  if (approval.sport !== 'nba' || approval.date !== PREVIEW_NBA_PROPS_DATE
    || !/^[a-f0-9]{64}$/.test(approval.planToken ?? '') || !Array.isArray(markets)
    || markets.length !== PREVIEW_NBA_PROPS_MARKETS.length || new Set(markets).size !== markets.length
    || markets.some(market => !(PREVIEW_NBA_PROPS_MARKETS as readonly string[]).includes(market))
    || !Array.isArray(games) || games.length < 1 || games.length > 9
    || !Array.isArray(approval.selectedGameIds) || approval.selectedGameIds.length !== games.length
    || approval.maxGames !== games.length || new Set(approval.selectedGameIds).size !== games.length
    || new Set(games.map(game => game?.eventId)).size !== games.length
    || new Set(games.map(game => game?.gameId)).size !== games.length) return false;
  if (!games.every(game => game && /^[A-Za-z0-9_-]{1,80}$/.test(game.gameId)
    && /^[a-f0-9]{32}$/.test(game.eventId) && approval.selectedGameIds!.includes(game.gameId)
    && Array.isArray(game.refreshMarkets) && new Set(game.refreshMarkets).size === game.refreshMarkets.length
    && game.refreshMarkets.every((market: string) => markets.includes(market)))) return false;
  const credits = games.reduce((sum, game) => sum + game.refreshMarkets.length * 2, 0);
  return credits > 0 && credits <= PREVIEW_NBA_PROPS_MAX_CREDITS && approval.maxCredits === credits;
}

const previewPointsScopes = [
  { date: PREVIEW_POINTS_DATE, gameId: PREVIEW_POINTS_GAME_ID, eventId: PREVIEW_POINTS_EVENT_ID },
  { date: PREVIEW_LIVE_POINTS_DATE, gameId: PREVIEW_LIVE_POINTS_GAME_ID, eventId: PREVIEW_LIVE_POINTS_EVENT_ID },
] as const;

export function isPreviewPointsGame(date: string, gameId: string, eventId: string): boolean {
  return previewPointsScopes.some(scope => scope.date === date && scope.gameId === gameId && scope.eventId === eventId);
}

export function isPreviewPointsApproval(approval: {
  sport?: string; date?: string; maxCredits?: number; maxGames?: number; selectedGameIds?: readonly string[];
  eventId?: string; marketIds?: readonly string[]; refreshMarkets?: readonly string[]; planToken?: string;
  operatorGrantGames?: unknown;
}): boolean {
  return approval.sport === 'nba' && previewPointsScopes.some(scope => scope.date === approval.date
    && scope.gameId === approval.selectedGameIds?.[0] && scope.eventId === approval.eventId)
    && approval.maxCredits === 2 && approval.maxGames === 1 && approval.selectedGameIds?.length === 1
    && approval.marketIds?.length === 1 && approval.marketIds[0] === 'player_points'
    && approval.refreshMarkets?.length === 1 && approval.refreshMarkets[0] === 'player_points'
    && /^[a-f0-9]{64}$/.test(approval.planToken ?? '') && approval.operatorGrantGames == null;
}

export function isExactPreviewPointsRequest(path: string, params: Record<string, string>, approval?: {
  maxRequests: number; maxCredits: number; allowedRequestKeys?: readonly string[];
}): boolean {
  const eventId = path.match(/^\/sports\/basketball_nba\/events\/([a-f0-9]{32})\/odds$/)?.[1];
  if (!eventId || !previewPointsScopes.some(scope => scope.eventId === eventId)
    || params.markets !== 'player_points' || params.regions !== 'us,us2' || params.oddsFormat !== 'american'
    || Object.keys(params).sort().join('|') !== 'markets|oddsFormat|regions'
    || approval?.maxRequests !== 1 || approval.maxCredits !== 2) return false;
  const url = new URL(`https://api.the-odds-api.com/v4${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  return approval.allowedRequestKeys?.length === 1 && approval.allowedRequestKeys[0] === url.toString();
}