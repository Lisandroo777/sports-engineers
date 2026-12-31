import type { Deepside2GameResearchPrice } from './gameResearchPricing';

const hash = /^[a-f0-9]{64}$/;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function validDeepside2GameResearchPrice(
  value: unknown, tipoff: string, capturedAt: string,
): value is Deepside2GameResearchPrice {
  if (!object(value) || !['h2h', 'spreads', 'totals', 'team_totals'].includes(String(value.marketId))
    || !['HOME', 'AWAY', 'OVER', 'UNDER'].includes(String(value.selection))
    || value.team !== null && value.team !== 'HOME' && value.team !== 'AWAY'
    || !(value.line === null || finite(value.line))
    || !Number.isInteger(value.americanOdds) || !finite(value.americanOdds) || value.americanOdds < -600
    || value.americanOdds > -100 && value.americanOdds < 100
    || typeof value.sportsbook !== 'string' || !value.sportsbook.trim()
    || typeof value.sportsbookKey !== 'string' || !value.sportsbookKey.trim()
    || typeof value.quoteTimestamp !== 'string' || typeof value.observedAt !== 'string'
    || typeof value.providerTipoff !== 'string' || typeof value.expiresAt !== 'string'
    || typeof value.receiptHash !== 'string' || !hash.test(value.receiptHash)
    || !finite(value.projection) || !finite(value.uncertainty) || value.uncertainty < 0
    || !Number.isSafeInteger(value.sampleSize) || Number(value.sampleSize) < 10
    || !finite(value.winProbability) || !finite(value.lossProbability) || !finite(value.pushProbability)
    || [value.winProbability, value.lossProbability, value.pushProbability].some(item => item < 0 || item > 1)
    || Math.abs(value.winProbability + value.lossProbability + value.pushProbability - 1) > 1e-8
    || !finite(value.expectedValuePercent) || value.modelVersion !== 'NBA_GAME_LINES_V1'
    || value.modelRevisionBinding !== 'UNVERIFIED' || value.sourceStatus !== 'VERIFIED_AT_CAPTURE'
    || value.validationStatus !== 'UNVALIDATED') return false;
  const teamSelection = value.selection === 'HOME' || value.selection === 'AWAY';
  if ((value.marketId === 'h2h' || value.marketId === 'spreads') !== teamSelection
    || value.marketId === 'h2h' && (value.line !== null || value.team !== value.selection)
    || value.marketId === 'spreads' && (value.line === null || value.team !== value.selection)
    || value.marketId === 'totals' && (value.line === null || value.line < 0 || value.team !== null)
    || value.marketId === 'team_totals' && (value.line === null || value.line < 0 || value.team === null)
    || value.line !== null && !Number.isInteger(value.line * 2)) return false;
  const updated = Date.parse(value.quoteTimestamp), observed = Date.parse(value.observedAt);
  const captured = Date.parse(capturedAt), start = Date.parse(tipoff), providerStart = Date.parse(value.providerTipoff);
  const expires = Date.parse(value.expiresAt);
  if (![updated, observed, captured, start, providerStart, expires].every(Number.isFinite)
    || Math.abs(start - providerStart) > 900_000
    || updated > observed || observed > captured || expires !== Math.min(updated + 300_000, start, providerStart)
    || expires <= captured) return false;
  const payout = value.americanOdds > 0 ? value.americanOdds / 100 : 100 / -value.americanOdds;
  return Math.abs(value.expectedValuePercent - (value.winProbability * payout - value.lossProbability) * 100) < 1e-8;
}
