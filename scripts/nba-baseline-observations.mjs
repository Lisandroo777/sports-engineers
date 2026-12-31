export const COMBINATION_MARKETS = Object.freeze({
  pr: ['points', 'totalRebounds'],
  pa: ['points', 'assists'],
  ra: ['totalRebounds', 'assists'],
  pra: ['points', 'totalRebounds', 'assists'],
});

export function summarizeCombination(rows, market) {
  const components = COMBINATION_MARKETS[market];
  if (!components) throw new Error('NBA_COMBINATION_MARKET_INVALID');
  const counts = new Map();
  for (const row of rows) {
    if (typeof row.gameId === 'string' && row.gameId) counts.set(row.gameId, (counts.get(row.gameId) ?? 0) + 1);
  }
  const aligned = rows.filter(row => typeof row.gameId === 'string' && row.gameId
    && counts.get(row.gameId) === 1 && components.every(component => Number.isFinite(row[component])));
  const totals = aligned.map(row => ({ gameId: row.gameId, total: components.reduce((sum, component) => sum + row[component], 0) }));
  const mean = totals.length ? totals.reduce((sum, row) => sum + row.total, 0) / totals.length : null;
  const variance = totals.length > 1 ? totals.reduce((sum, row) => sum + (row.total - mean) ** 2, 0) / (totals.length - 1) : null;
  return { sampleSize: totals.length, mean, variance, totals };
}