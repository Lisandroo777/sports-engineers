export function resolveV1BoundedFreshCapture(): boolean {
  if (process.env.NBA_V1_BOUNDED_FRESH_CAPTURE !== 'true') return false;
  if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT !== 'true') {
    throw new Error('V1_BOUNDED_FRESH_SNAPSHOT_REQUIRED');
  }
  return true;
}

export function assertV1BoundedFreshAcquisitionScope(date: string, gameId: string): void {
  const scope = process.env.NBA_V1_BOUNDED_FRESH_GAME_SCOPE;
  if (scope === undefined) return;
  if (!resolveV1BoundedFreshCapture() || !/^\d{4}-\d{2}-\d{2}:\d+$/.test(scope)
    || scope !== `${date}:${gameId}`) throw new Error('V1_BOUNDED_FRESH_GAME_SCOPE_MISMATCH');
}
