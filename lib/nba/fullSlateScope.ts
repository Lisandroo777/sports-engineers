import { getIsolatedSyntheticCreditLimit } from './isolatedSyntheticBudget.ts';

export const NBA_SUPPORTED_PLAYER_PROP_MARKETS = ['player_points', 'player_rebounds', 'player_assists', 'player_threes',
  'player_blocks', 'player_steals', 'player_turnovers', 'player_points_rebounds_assists', 'player_points_rebounds',
  'player_points_assists', 'player_rebounds_assists'] as const;
export const NBA_FULL_SLATE_MARKETS = ['h2h', 'spreads', 'totals', 'team_totals',
  ...NBA_SUPPORTED_PLAYER_PROP_MARKETS] as const;
export const NBA_DAILY_PROVIDER_CREDIT_LIMIT = 1000;
export const NBA_PRIORITY_ACQUISITION_MARKETS = ['player_points', 'player_rebounds', 'player_assists'] as const;
export const NBA_FULL_SLATE_MAX_INPUT_GAMES = 100;
export const NBA_FULL_SLATE_BATCH_CREDIT_CAP = 300;
export function getNBAFullSlateBatchCreditCap(): number {
  return getIsolatedSyntheticCreditLimit() ?? NBA_FULL_SLATE_BATCH_CREDIT_CAP;
}
export function getNBAFullSlateApprovalCreditCap(): number {
  return getIsolatedSyntheticCreditLimit() ?? NBA_DAILY_PROVIDER_CREDIT_LIMIT;
}

export type NBAResearchPlanBlockReason = 'UNMATCHED_EVENTS' | 'NO_GAMES' | 'RUN_BOUND' | 'PAID_RESEARCH_DISABLED'
  | 'PAID_RESEARCH_UNAUTHORIZED' | 'BUDGET_UNKNOWN' | 'DAILY_CAP' | 'PLAN_CAP' | 'PROVIDER_RESERVE' | 'GAME_STATUS_UNVERIFIED' | null;

export interface NBAResearchPlanBudget {
  dailyCredits: number;
  dailySpent: number;
  pendingCredits: number;
  dailyAvailable: number;
  providerRemaining: number | null;
  minProviderRemaining: number;
  providerAvailable: number | null;
}

export interface NBAResearchPlan {
  date: string;
  planToken: string;
  markets: string[];
  regions: string[];
  scheduledGames: number;
  matchedGames: number;
  estimatedRequests: number;
  estimatedCredits: number;
  batches: number;
  requestsPerMinute: number;
  blockReason: NBAResearchPlanBlockReason;
  budget: NBAResearchPlanBudget | null;
  maxCredits: number;
  maxGames: number;
  complete: boolean;
  requiresConfirmation: boolean;
  unmatched: Array<{ gameId: string; matchup: string; reason?: 'AMBIGUOUS_SCHEDULE' | 'START_TIME_OR_DATE_MISMATCH'
    | 'AMBIGUOUS_OR_INVALID_EVENT_IDENTITY' | 'TEAM_OR_MATCHUP_MISMATCH' | 'NO_TEAM_MATCH_IN_EVENT_LIST' }>;
  unverifiedGames?: Array<{ gameId: string; matchup: string }>;
  eventSource?: 'ODDS_EVENTS' | 'RETAINED_EVENTS';
  estimateCoversRequestedScope?: boolean;
  games: Array<{ gameId: string; eventId: string; matchup: string; estimatedCredits: number;
    refreshMarkets: string[]; markets: Array<{ id: string; state: string; needsRefresh: boolean }> }>;
}

export function nbaResearchPlanBlockMessage(plan: Pick<NBAResearchPlan, 'blockReason' | 'estimatedCredits' | 'budget' | 'unmatched'>): string | null {
  switch (plan.blockReason) {
    case 'PAID_RESEARCH_DISABLED': return 'Paid sportsbook refresh is disabled on this server. No quote request was made.';
    case 'PAID_RESEARCH_UNAUTHORIZED': return 'This request lacks server-side paid-refresh authorization. Confirmation cannot override that policy; no quote request was made.';
    case 'BUDGET_UNKNOWN': return 'The spend ledger could not be verified, so paid refresh is blocked. No quote request was made.';
    case 'DAILY_CAP': return `The ${plan.estimatedCredits}-credit estimate exceeds today’s ${plan.budget?.dailyAvailable ?? 0}-credit allowance. No quote request was made.`;
    case 'PLAN_CAP': return `The ${plan.estimatedCredits}-credit estimate exceeds the ${NBA_FULL_SLATE_BATCH_CREDIT_CAP}-credit per-plan cap. No quote request was made.`;
    case 'PROVIDER_RESERVE': return `The estimate would cross the provider reserve of ${plan.budget?.minProviderRemaining ?? 'the configured'} credits. No quote request was made.`;
    case 'UNMATCHED_EVENTS': return `No unique sportsbook event is available for ${plan.unmatched.length} scheduled game(s). Those games will not be substituted.`;
    case 'GAME_STATUS_UNVERIFIED': return 'One or more games have an unverified official status or start time. No full-slate acquisition was approved.';
    case 'NO_GAMES': return 'No eligible upcoming games were found for this slate.';
    case 'RUN_BOUND': return 'The selected scope exceeds the bounded NBA research plan.';
    default: return null;
  }
}

export function isNBAFullSlateMarketScope(markets: readonly string[] | null | undefined): boolean {
  return Array.isArray(markets) && markets.length > 0 && markets.length <= NBA_FULL_SLATE_MARKETS.length
    && new Set(markets).size === markets.length
    && markets.every(market => (NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market));
}

export function isNBAFullSlateApprovalScope(approval: { maxCredits: number; maxGames?: number; selectedGameIds?: string[]; marketIds?: string[] }): approval is { maxCredits: number; maxGames: number; selectedGameIds: string[]; marketIds: string[] } {
  const ids = approval.selectedGameIds;
  return Number.isSafeInteger(approval.maxCredits) && approval.maxCredits >= 0
    && Array.isArray(ids) && ids.length > 0 && ids.length <= NBA_FULL_SLATE_MAX_INPUT_GAMES
    && approval.maxGames === ids.length && new Set(ids).size === ids.length
    && ids.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id))
    && Array.isArray(approval.marketIds) && isNBAFullSlateMarketScope(approval.marketIds)
    && approval.maxCredits <= NBA_FULL_SLATE_BATCH_CREDIT_CAP
    && approval.maxCredits <= ids.length * approval.marketIds.length * 2;
}

export function assertNBAInteractiveAcquisitionOpen(commenceTime: string, now = Date.now()): void {
  if (!Number.isFinite(Date.parse(commenceTime)) || Date.parse(commenceTime) <= now) {
    throw new Error('NBA game has tipped off or its tipoff is invalid; no quote request made.');
  }
}