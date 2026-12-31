export const NBA_MANUAL_ACQUISITION_LEAD_MS = 0;

export function nbaManualAcquisitionDeadline(tipoffMs: number): number {
  if (!Number.isSafeInteger(tipoffMs)) throw new Error('NBA_MANUAL_ACQUISITION_TIPOFF_INVALID');
  return tipoffMs - NBA_MANUAL_ACQUISITION_LEAD_MS;
}

export function isNBAManualAcquisitionOpen(tipoffMs: number, nowMs = Date.now()) : boolean {
  if (!Number.isSafeInteger(nowMs) || !Number.isSafeInteger(tipoffMs)) return false;
  return nowMs < nbaManualAcquisitionDeadline(tipoffMs);
}

export function requireNBAManualAcquisitionOpen(tipoffMs: number, nowMs = Date.now()): void {
  if (!isNBAManualAcquisitionOpen(tipoffMs, nowMs)) throw new Error('NBA_MANUAL_ACQUISITION_WINDOW_CLOSED');
}
