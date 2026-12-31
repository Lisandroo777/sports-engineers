export function calculateNBAEventOddsCredits(eligibleEvents: number, marketCount: number, regionCount: number) {
  if (!Number.isSafeInteger(eligibleEvents) || eligibleEvents < 0
    || !Number.isSafeInteger(marketCount) || marketCount < 1
    || !Number.isSafeInteger(regionCount) || regionCount < 1) {
    throw new Error('NBA_CREDIT_FORMULA_INVALID');
  }
  return eligibleEvents * marketCount * regionCount;
}