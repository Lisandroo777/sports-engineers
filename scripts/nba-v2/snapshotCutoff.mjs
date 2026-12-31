export const SNAPSHOT_CUTOFF_LEAD_MS = 60 * 60 * 1000;

export function inspectSnapshotCutoff(snapshot, marketKeys, requestedDate, leadMs = SNAPSHOT_CUTOFF_LEAD_MS) {
  const event = snapshot?.data;
  const tipoff = Date.parse(event?.commence_time ?? '');
  const snapshotAt = Date.parse(snapshot?.timestamp ?? '');
  const requestedAt = Date.parse(requestedDate ?? '');
  const cutoffAt = tipoff - leadMs;
  const violations = [];

  if (!Number.isFinite(tipoff)) violations.push('INVALID_TIPOFF');
  if (!Number.isFinite(snapshotAt)) violations.push('INVALID_SNAPSHOT_TIMESTAMP');
  if (!Number.isFinite(requestedAt)) violations.push('INVALID_REQUESTED_DATE');
  if (Number.isFinite(tipoff) && Number.isFinite(requestedAt) && requestedAt > cutoffAt) violations.push('REQUEST_AFTER_CUTOFF');
  if (Number.isFinite(requestedAt) && Number.isFinite(snapshotAt) && snapshotAt > requestedAt) violations.push('RESPONSE_AFTER_REQUESTED_DATE');

  for (const bookmaker of event?.bookmakers ?? []) for (const market of bookmaker.markets ?? []) {
    if (!marketKeys.includes(market.key)) continue;
    const updatedAt = Date.parse(market.last_update ?? '');
    if (!Number.isFinite(updatedAt)) {
      violations.push(`INVALID_MARKET_TIMESTAMP:${market.key}`);
      continue;
    }
    if (Number.isFinite(tipoff) && updatedAt > cutoffAt) violations.push(`MARKET_AFTER_CUTOFF:${market.key}`);
    if (Number.isFinite(requestedAt) && updatedAt > requestedAt) violations.push(`MARKET_AFTER_REQUESTED_DATE:${market.key}`);
  }

  return { valid: violations.length === 0, tipoff, cutoffAt, snapshotAt, requestedAt, violations: [...new Set(violations)] };
}

export function preflightBacktestSnapshots(entries, marketKeys, leadMs = SNAPSHOT_CUTOFF_LEAD_MS) {
  return entries.map(entry => {
    const result = inspectSnapshotCutoff(entry.snapshot, marketKeys, entry.requestedDate, leadMs);
    if (!result.valid) {
      throw new Error(`Rejected historical odds snapshot ${entry.file}: ${result.violations.join(', ')}. No backtest report written.`);
    }
    return { ...entry, cutoff: result };
  });
}