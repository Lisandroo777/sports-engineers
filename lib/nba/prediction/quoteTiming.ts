export const NBA_V1_QUOTE_MAX_AGE_MS = 5 * 60 * 1000;

export function nbaV1QuoteStatus(input: { quoteTimestamp?: string | null; targetTipoff: string;
  evaluatedAt: number; americanOdds?: number | null; sportsbook?: string | null;
  targetGameId: string; gameCompleted?: boolean }): 'CURRENT' | 'STALE' | 'AFTER_PREDICTION' | 'UNAVAILABLE' {
  const quote = Date.parse(input.quoteTimestamp ?? '');
  const tipoff = Date.parse(input.targetTipoff);
  if (!input.targetGameId || input.gameCompleted || !Number.isFinite(input.evaluatedAt)
    || !Number.isFinite(tipoff) || input.evaluatedAt >= tipoff || !Number.isFinite(quote)
    || !input.sportsbook?.trim() || !Number.isInteger(input.americanOdds) || Math.abs(input.americanOdds ?? 0) < 100) return 'UNAVAILABLE';
  if (quote > input.evaluatedAt || quote >= tipoff) return 'AFTER_PREDICTION';
  return input.evaluatedAt - quote > NBA_V1_QUOTE_MAX_AGE_MS ? 'STALE' : 'CURRENT';
}