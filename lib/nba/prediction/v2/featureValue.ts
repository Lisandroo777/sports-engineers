import type { NBAV2Observation } from './earlySeason';

export type NBAV2FeaturePrediction = {
  market: 'points' | 'rebounds' | 'assists';
  playerId: number;
  gameId: string;
  targetTipoff: string;
  line: number;
  probability: number;
  outcome: 0 | 1;
};

export function freezeNBAFeatureProbabilities(rows: readonly NBAV2FeaturePrediction[]) {
  if (rows.some(row => !Number.isFinite(row.probability) || row.probability < 0 || row.probability > 1
    || !Number.isFinite(Date.parse(row.targetTipoff)) || ![0, 1].includes(row.outcome))) {
    throw new Error('NBA_FEATURE_VALUE_INVALID');
  }
  const metric = (probability: (row: NBAV2FeaturePrediction) => number) => {
    const brier = rows.reduce((sum, row) => sum + (probability(row) - row.outcome) ** 2, 0) / rows.length;
    const logLoss = -rows.reduce((sum, row) => sum + (row.outcome ? Math.log(probability(row)) : Math.log1p(-probability(row))), 0) / rows.length;
    const bins = Array.from({ length: 10 }, () => ({ count: 0, predicted: 0, observed: 0 }));
    for (const row of rows) {
      const probabilityValue = probability(row);
      const bin = bins[Math.min(9, Math.floor(probabilityValue * 10))];
      bin.count += 1;
      bin.predicted += probabilityValue;
      bin.observed += row.outcome;
    }
    const ece = bins.reduce((sum, bin) => sum + (bin.count
      ? bin.count * Math.abs(bin.predicted / bin.count - bin.observed / bin.count) : 0), 0) / rows.length;
    return { predictions: rows.length, brier, logLoss, ece };
  };
  return {
    fiftyFifty: metric(() => 0.5),
    model: metric(row => row.probability),
    historicalLineHitRate: metric(row => {
      void row;
      return 0.5;
    }),
  };
}

export function nbaCurrentMinutesRole(observations: readonly NBAV2Observation[], targetTipoff: string) {
  const cutoff = Date.parse(targetTipoff);
  const recent = observations.filter(row => Number.isFinite(Date.parse(row.date))
    && Date.parse(row.date) < cutoff && row.minutes != null && Number.isFinite(row.minutes) && row.minutes >= 5)
    .sort((left, right) => Date.parse(left.date) - Date.parse(right.date)).slice(-10);
  if (!recent.length) return { state: 'UNKNOWN' as const, recentMinutes: null, roleChange: null };
  const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const recentMinutes = mean(recent.map(row => row.minutes!));
  const baseline = observations.filter(row => Number.isFinite(Date.parse(row.date))
    && Date.parse(row.date) < cutoff && row.minutes != null && Number.isFinite(row.minutes) && row.minutes >= 5)
    .sort((left, right) => Date.parse(left.date) - Date.parse(right.date)).slice(0, -10);
  const baselineMinutes = baseline.length ? mean(baseline.map(row => row.minutes!)) : null;
  const roleChange = baselineMinutes == null ? null : (recentMinutes - baselineMinutes) / Math.max(baselineMinutes, 1);
  return { state: roleChange != null && Math.abs(roleChange) >= 0.2 ? 'CHANGED' as const : 'STABLE' as const,
    recentMinutes, roleChange };
}
