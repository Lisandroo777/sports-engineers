import { nbaExpectedValuePercent } from './prediction/pricing.ts';

export type HistoricalCandidate = {
  id: string; playerName: string; playerId: number | null; team: string | null; opponent: string | null;
  market: string; marketLabel: string; line: number; side: 'over' | 'under'; book: string; oddsAmerican: number;
  priceTimestamp: string; historicalReplay: true; currentRecommendation: false; prospectivePrediction: false;
  injuryEvidence: string; howItLoses: string[];
  matchupEvidence?: Array<{ id: string; state: string; detail: string; sourceRefs: unknown[]; missingReasons: string[] }>;
  history: { windows: Record<string, { total: number; hits: number; rate: number; mean: number | null }> } | null;
  nbaPrediction: { expectedStat: number | null; expectedMinutes: number | null; sampleSize: number;
    statUncertainty: number | null; probabilities: { over: number; under: number; push: number } | null;
    expectedValuePercent: null; eligibleForReview: false; valueQualified: false; reasons: string[]; contextMissing?: string[] } | null;
};
export type HistoricalReplayReport = {
  schema: 'deepside-isolated-historical-replay/1'; status: 'UNVALIDATED'; current: false; prospectivePrediction: false;
  runId: string; receiptSha256: string; generatedAt: string; receiptObservedAt: string; outcomes: number;
  event: { homeTeam: string; awayTeam: string; commenceTime: string }; historicalCandidates: HistoricalCandidate[];
  preparation: { sourceObservations: Array<{ url: string; observedAt: string; sha256: string }> };
};

export function validateHistoricalReplay(value: unknown, maximumCandidates = 2000): HistoricalReplayReport {
  const report = value as HistoricalReplayReport;
  if (!Number.isSafeInteger(maximumCandidates) || maximumCandidates < 1 || maximumCandidates > 10_000
    || !report || report.schema !== 'deepside-isolated-historical-replay/1' || report.status !== 'UNVALIDATED'
    || report.current !== false || report.prospectivePrediction !== false || !Array.isArray(report.historicalCandidates)
    || report.historicalCandidates.length > maximumCandidates || !Array.isArray(report.preparation?.sourceObservations)
    || report.historicalCandidates.some(candidate => candidate.historicalReplay !== true || candidate.currentRecommendation !== false
      || candidate.prospectivePrediction !== false || candidate.nbaPrediction != null && (candidate.nbaPrediction.eligibleForReview !== false
      || candidate.nbaPrediction.valueQualified !== false || candidate.nbaPrediction.expectedValuePercent !== null))) {
    throw new Error('HISTORICAL_REPLAY_SCOPE_INVALID');
  }
  return report;
}

export function historicalRankings(candidates: HistoricalCandidate[], mode: 'MOST_LIKELY' | 'BEST_VALUE') {
  return candidates.map(candidate => {
    const prediction = candidate.nbaPrediction;
    const probabilities = prediction?.probabilities;
    const probability = probabilities ? probabilities[candidate.side] : null;
    const hypotheticalEv = probabilities ? nbaExpectedValuePercent({ outcomes: probabilities,
      direction: candidate.side, americanOdds: candidate.oddsAmerican }) : null;
    const lowThreshold = probability != null && probability >= 0.8 && (prediction?.sampleSize ?? 0) >= 8
      && prediction?.expectedStat != null && (candidate.side === 'over' ? candidate.line < prediction.expectedStat : candidate.line > prediction.expectedStat);
    return { candidate, probability, hypotheticalEv, lowThreshold };
  }).sort((left, right) => (mode === 'MOST_LIKELY'
    ? (right.probability ?? -Infinity) - (left.probability ?? -Infinity)
    : (right.hypotheticalEv ?? -Infinity) - (left.hypotheticalEv ?? -Infinity)) || left.candidate.id.localeCompare(right.candidate.id));
}