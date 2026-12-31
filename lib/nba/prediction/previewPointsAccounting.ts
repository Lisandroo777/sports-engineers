export class NBAPreviewPointsAccountingError extends Error {
  constructor(readonly reportedCredits: number | null) {
    super('NBA_PREVIEW_POINTS_ACCOUNTING_FAILURE_NO_RETRY');
    this.name = 'NBAPreviewPointsAccountingError';
  }
}

export function requirePreviewPointsCharge(raw: string | null): number {
  const parsed = raw != null && /^(0|[1-9]\d*)$/.test(raw) ? Number(raw) : null;
  if (parsed == null || !Number.isSafeInteger(parsed) || parsed > 2) {
    throw new NBAPreviewPointsAccountingError(parsed != null && Number.isSafeInteger(parsed) ? parsed : null);
  }
  return parsed;
}