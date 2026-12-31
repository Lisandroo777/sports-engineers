export interface ProspectiveReviewDraftInput {
  startsAt: string;
  endsAt: string;
  now: string;
  frozenFingerprint: string;
  remainingCredits: number;
}

export function prepareNBAReviewWindow(input: ProspectiveReviewDraftInput) {
  const now = Date.parse(input.now);
  const start = Date.parse(input.startsAt);
  const end = Date.parse(input.endsAt);
  if (![now, start, end].every(Number.isFinite) || start <= now || end <= start
    || end - start > 30 * 86400000) throw new Error('FUTURE_WINDOW_UP_TO_THIRTY_DAYS_REQUIRED');
  if (!/^sha256:(?:[a-f0-9]{64}:){3}[a-f0-9]{64}$/.test(input.frozenFingerprint)) throw new Error('FROZEN_MODEL_FINGERPRINT_REQUIRED');
  if (!Number.isSafeInteger(input.remainingCredits) || input.remainingCredits < 0 || input.remainingCredits > 58)
    throw new Error('REMAINING_AUTHORIZATION_MUST_NOT_INCREASE');
  return {
    schemaVersion: 'nba-model-review-window/1', status: 'DRAFT_REQUIRES_INDEPENDENT_PREREGISTRATION',
    preparedAt: input.now, startsAt: input.startsAt, endsAt: input.endsAt,
    modelVersion: 'NBA_MODEL_V2_EARLY_SEASON', frozenFingerprint: input.frozenFingerprint,
    publishable: false, collectionEnabled: false, paidRequestsAuthorized: 0,
    remainingResearchAuthorization: input.remainingCredits,
    untouchedStatus: 'UNATTESTED_FUTURE_WINDOW', independentReviewRequired: true,
    prospectiveCutoffMinutes: 60,
    universe: { phase: 'REGULAR', markets: ['points', 'rebounds', 'assists'],
      prices: 'Exact same-book two-sided contracts with original request/snapshot/update receipts.',
      selection: 'All eligible games and candidates in the independently registered scope; retain exclusions and missing data.',
      currentSeasonHistoryMinimumV1: 8, priorSeasonDoesNotSatisfyV1: true },
    captureRules: [
      'Independent reviewer signs scope, policy, code hashes and untouched status before window start or any holdout access.',
      'Capture immutable prediction bytes and actual creation time at or before T-60; never backdate or regenerate as original.',
      'Capture begins no earlier than registered startsAt. Exclude games whose T-60 cutoff precedes startsAt; finish captures before endsAt.',
      'Record exact player/game/team/market/line/book/side, overtime and settlement rules, source hashes and feature availability.',
      'A cached quote is eligible only with its original receipt and freshness; expired purchased quotes cannot become new predictions.',
      'Retain the complete scored universe, rejected records, failures and game clusters; do not select evaluation dates after results.',
      'Settle from final authoritative game evidence observed after the game; append corrections without overwriting original revisions.',
      'Use predeclared terminal analysis only; no repeated significance peeking or outcome-driven extension of the window.',
    ],
    activationBlockers: ['INDEPENDENT_WINDOW_AND_UNTOUCHED_ATTESTATION', 'EXACT_CONTRACT_SETTLEMENT_POLICY_REVIEW',
      'CAPTURE_AND_EVALUATOR_PARITY_REVIEW', 'EXPLICIT_NEW_COLLECTION_BUDGET_APPROVAL',
      'TRUSTWORTHY_TIMESTAMP_AND_IMMUTABLE_RETENTION_REVIEW'],
    limitations: ['A future draft is not proof of an untouched holdout, operator approval, publication approval or a forecast of passing results.',
      'The window may not produce the required sample. Any later window must be independently preregistered before access.',
      'The remaining 58 credits do not authorize any request in this draft and do not guarantee sufficient evaluation volume.'],
  };
}