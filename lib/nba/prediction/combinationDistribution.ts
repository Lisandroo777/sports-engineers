import type { NBAObservedGame } from './types';
import type { NBAAnalyzableMarket } from '../market';
import { getNBAHistoricalValue } from '../market';

export interface CombinationCorrelationDiagnostic {
  sampleSize: number;
  covariance: number;
  correlations: Record<string, number>;
}

export function empiricalCombinationTotals(observations: readonly NBAObservedGame[], components: readonly NBAAnalyzableMarket[]) {
  const counts = new Map<string, number>();
  for (const observation of observations) {
    const gameId = observation.log.gameId;
    if (gameId) counts.set(gameId, (counts.get(gameId) ?? 0) + 1);
  }
  const byGame = new Map<string, number[]>();
  for (const observation of observations) {
    if (!observation.log.gameId || counts.get(observation.log.gameId) !== 1) continue;
    const values = components.map(component => getNBAHistoricalValue(component, observation.log.stats));
    if (values.every(value => value != null && Number.isFinite(value))) byGame.set(observation.log.gameId, values as number[]);
  }
  return [...byGame.entries()].map(([gameId, values]) => ({ gameId, total: values.reduce((sum, value) => sum + value, 0), components: values }));
}

export function combinationCorrelation(observations: readonly NBAObservedGame[], components: readonly NBAAnalyzableMarket[]): CombinationCorrelationDiagnostic | null {
  const rows = empiricalCombinationTotals(observations, components);
  if (rows.length < 5) return null;
  const correlations: Record<string, number> = {};
  let covarianceTotal = 0;
  for (let left = 0; left < components.length; left += 1) {
    for (let right = left + 1; right < components.length; right += 1) {
      const xs = rows.map(row => row.components[left]);
      const ys = rows.map(row => row.components[right]);
      const xMean = xs.reduce((sum, value) => sum + value, 0) / xs.length;
      const yMean = ys.reduce((sum, value) => sum + value, 0) / ys.length;
      const covariance = xs.reduce((sum, value, index) => sum + (value - xMean) * (ys[index] - yMean), 0) / (xs.length - 1);
      const xVariance = xs.reduce((sum, value) => sum + (value - xMean) ** 2, 0) / (xs.length - 1);
      const yVariance = ys.reduce((sum, value) => sum + (value - yMean) ** 2, 0) / (ys.length - 1);
      covarianceTotal += covariance;
      const denominator = Math.sqrt(Math.max(0, xVariance) * Math.max(0, yVariance));
      correlations[`${components[left]}:${components[right]}`] = denominator > 0 ? covariance / denominator : 0;
    }
  }
  return { sampleSize: rows.length, covariance: covarianceTotal, correlations };
}
