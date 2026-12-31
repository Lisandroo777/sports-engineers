export interface NBAReviewMetrics {
  qualifyingBets: number;
  roi95Lower: number | null;
  gameClusterBootstrapResamples: number;
  calibrationUniverse: 'ALL_TWO_SIDED_REAL_CONTRACTS' | 'OTHER';
  ece: number | null;
  brierDisadvantage: number | null;
  marketResults: Array<{ market: 'points' | 'rebounds' | 'assists'; bets: number; roi: number }>;
  chronologicalHalfRoi: [number, number] | null;
  maximumPlayerShare: number | null;
  roiWithoutTopTenPlayers: number | null;
  leakageViolations: number;
}

export function reviewNBAEvidence(input: { metrics: NBAReviewMetrics | null; exactProvenanceVerified: boolean;
  untouchedWindowAttested: boolean; frozenHashesMatch: boolean; evaluationPolicyParityReviewed: boolean }) {
  const blockers: string[] = [];
  if (!input.exactProvenanceVerified) blockers.push('EXACT_CONTRACT_PREDICTION_OUTCOME_PROVENANCE_REQUIRED');
  if (!input.untouchedWindowAttested) blockers.push('INDEPENDENT_UNTOUCHED_WINDOW_ATTESTATION_REQUIRED');
  if (!input.frozenHashesMatch) blockers.push('FROZEN_MODEL_HASHES_MUST_MATCH');
  if (!input.evaluationPolicyParityReviewed) blockers.push('EVALUATOR_PUBLICATION_POLICY_PARITY_REVIEW_REQUIRED');
  const metrics = input.metrics;
  const finite = (value: number | null): value is number => value != null && Number.isFinite(value);
  if (!metrics) blockers.push('REAL_CONTRACT_EVALUATION_MISSING');
  else {
    if (!Number.isInteger(metrics.qualifyingBets) || metrics.qualifyingBets < 1000) blockers.push('MINIMUM_1000_QUALIFYING_BETS_REQUIRED');
    if (!finite(metrics.roi95Lower) || metrics.roi95Lower <= 0) blockers.push('POSITIVE_ROI_95_LOWER_BOUND_REQUIRED');
    if (!Number.isInteger(metrics.gameClusterBootstrapResamples) || metrics.gameClusterBootstrapResamples < 10000)
      blockers.push('TEN_THOUSAND_GAME_CLUSTER_RESAMPLES_REQUIRED');
    if (metrics.calibrationUniverse !== 'ALL_TWO_SIDED_REAL_CONTRACTS') blockers.push('COMPLETE_REAL_CONTRACT_CALIBRATION_UNIVERSE_REQUIRED');
    if (!finite(metrics.ece) || metrics.ece < 0 || metrics.ece > 0.03) blockers.push('CALIBRATION_ECE_GATE_FAILED_OR_MISSING');
    if (!finite(metrics.brierDisadvantage) || metrics.brierDisadvantage > 0.005)
      blockers.push('NO_VIG_BRIER_COMPARISON_FAILED_OR_MISSING');
    const markets = metrics.marketResults;
    if (new Set(markets.map(row => row.market)).size !== 3 || markets.length !== 3
      || markets.reduce((total, row) => total + row.bets, 0) !== metrics.qualifyingBets
      || markets.some(row => !['points', 'rebounds', 'assists'].includes(row.market)
        || !Number.isInteger(row.bets) || row.bets < 0 || !Number.isFinite(row.roi)
        || row.bets >= 200 && row.roi <= 0)) blockers.push('MARKET_STABILITY_FAILED_OR_MISSING');
    if (!metrics.chronologicalHalfRoi || !metrics.chronologicalHalfRoi.every(value => finite(value) && value > 0))
      blockers.push('BOTH_CHRONOLOGICAL_HALVES_MUST_BE_POSITIVE');
    if (!finite(metrics.maximumPlayerShare) || metrics.maximumPlayerShare < 0 || metrics.maximumPlayerShare > 0.05)
      blockers.push('PLAYER_CONCENTRATION_GATE_FAILED_OR_MISSING');
    if (!finite(metrics.roiWithoutTopTenPlayers) || metrics.roiWithoutTopTenPlayers <= 0)
      blockers.push('TOP_TEN_PROFIT_PLAYER_REMOVAL_GATE_FAILED_OR_MISSING');
    if (metrics.leakageViolations !== 0) blockers.push('ZERO_LEAKAGE_VIOLATIONS_REQUIRED');
  }
  return { schemaVersion: 'nba-publication-review/1', status: blockers.length ? 'BLOCKED' : 'READY_FOR_INDEPENDENT_REVIEW',
    publishable: false, independentReviewRequired: true, authorizationGranted: false, blockers };
}