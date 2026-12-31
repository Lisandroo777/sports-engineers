import { NBA_MODEL_VALIDATION_STATUS, NBA_MODEL_VERSION } from './version';
import { currentNBAPlayerModelIdentity, type NBAPlayerModelIdentity } from './playerModelRevision';

export interface NBAValidationObservation {
  modelIdentity?: NBAPlayerModelIdentity;
  manifestHash?: string;
  calibratorHash?: string;
  selectionPolicyHash?: string;
  predictionHash?: string;
  slateId: string;
  modelVersion: string;
  origin: 'FORWARD_SETTLED' | 'SYNTHETIC_FIXTURE' | 'RECONSTRUCTED';
  predictedAt: string;
  settledAt: string;
  probability: number;
  grade: 'WIN' | 'LOSS' | 'PUSH' | 'VOID' | 'UNGRADABLE';
}

export interface NBAValidationRevisionScope {
  modelIdentity: NBAPlayerModelIdentity;
  manifestHash: string;
  calibratorHash: string;
  selectionPolicyHash: string;
  /** External admission verifier, not caller labels or local hashes alone. */
  verifyAdmission: (row: NBAValidationObservation) => boolean;
}

export function evaluateNBAForwardValidation(observations: NBAValidationObservation[], scope?: NBAValidationRevisionScope) {
  const excluded = { wrongModel: 0, nonForwardOrigin: 0, unresolvedOutcome: 0, invalidChronology: 0, invalidProbability: 0 };
  const revisionExcluded = { unscoped: 0, wrongRevision: 0, wrongFrozenScope: 0, admissionUnverified: 0 };
  let scopeValid = false;
  try {
    const current = currentNBAPlayerModelIdentity();
    scopeValid = !!scope && scope.modelIdentity.revision === current.revision
      && scope.modelIdentity.sourceHash === current.sourceHash && scope.modelIdentity.runtimeHash === current.runtimeHash
      && [scope.manifestHash, scope.calibratorHash, scope.selectionPolicyHash].every(value => /^[a-f0-9]{64}$/.test(value))
      && typeof scope.verifyAdmission === 'function';
  } catch { /* Missing frozen sources must not admit observations. */ }
  const genuine = observations.filter((row) => {
    if (row.modelVersion !== NBA_MODEL_VERSION) { excluded.wrongModel += 1; return false; }
    if (!scopeValid || !scope || !row.modelIdentity) { revisionExcluded.unscoped += 1; return false; }
    if (row.modelIdentity.revision !== scope.modelIdentity.revision
      || row.modelIdentity.sourceHash !== scope.modelIdentity.sourceHash
      || row.modelIdentity.runtimeHash !== scope.modelIdentity.runtimeHash) { revisionExcluded.wrongRevision += 1; return false; }
    if (row.manifestHash !== scope.manifestHash || row.calibratorHash !== scope.calibratorHash
      || row.selectionPolicyHash !== scope.selectionPolicyHash || !/^[a-f0-9]{64}$/.test(row.predictionHash ?? '')) {
      revisionExcluded.wrongFrozenScope += 1; return false;
    }
    try {
      if (!scope.verifyAdmission(row)) { revisionExcluded.admissionUnverified += 1; return false; }
    } catch { revisionExcluded.admissionUnverified += 1; return false; }
    if (row.origin !== 'FORWARD_SETTLED') { excluded.nonForwardOrigin += 1; return false; }
    if (row.grade !== 'WIN' && row.grade !== 'LOSS') { excluded.unresolvedOutcome += 1; return false; }
    const predictedAt = Date.parse(row.predictedAt);
    const settledAt = Date.parse(row.settledAt);
    if (!Number.isFinite(predictedAt) || !Number.isFinite(settledAt) || predictedAt >= settledAt) {
      excluded.invalidChronology += 1;
      return false;
    }
    if (!Number.isFinite(row.probability) || row.probability < 0 || row.probability > 1) {
      excluded.invalidProbability += 1;
      return false;
    }
    return true;
  }).sort((a, b) => Date.parse(a.predictedAt) - Date.parse(b.predictedAt));
  const bySlate = new Map<string, NBAValidationObservation[]>();
  for (const row of genuine) bySlate.set(row.slateId, [...(bySlate.get(row.slateId) ?? []), row]);
  const chronologicalSlates = [...bySlate].sort(([, first], [, second]) => Date.parse(first[0].predictedAt) - Date.parse(second[0].predictedAt));
  const split = chronologicalSlates.length < 2 ? 0 : Math.min(chronologicalSlates.length - 1,
    Math.max(1, Math.floor(chronologicalSlates.length * 0.7)));
  const development = chronologicalSlates.slice(0, split).flatMap(([, rows]) => rows);
  const holdout = chronologicalSlates.slice(split).flatMap(([, rows]) => rows);
  const brier = holdout.length ? holdout.reduce((sum, row) => sum + (row.probability - Number(row.grade === 'WIN')) ** 2, 0) / holdout.length : null;
  const logLoss = holdout.length ? holdout.reduce((sum, row) => {
    const probability = Math.max(1e-12, Math.min(1 - 1e-12, row.probability));
    return sum - (row.grade === 'WIN' ? Math.log(probability) : Math.log(1 - probability));
  }, 0) / holdout.length : null;
  return {
    modelVersion: NBA_MODEL_VERSION,
    modelIdentity: scopeValid ? scope!.modelIdentity : null,
    revisionScopeStatus: scopeValid ? 'EXPLICIT_REVISION_SCOPE' as const : 'BLOCKED_UNSCOPED' as const,
    revisionExcludedRows: revisionExcluded,
    validationStatus: NBA_MODEL_VALIDATION_STATUS,
    fittingAllowed: false as const,
    eligibleForwardSample: genuine.length,
    chronologicalDevelopmentSample: development.length,
    chronologicalDevelopmentSlates: split,
    chronologicalHoldoutSlates: holdout.length ? chronologicalSlates.length - split : 0,
    chronologicalHoldoutSample: holdout.length,
    brierScore: brier,
    logLoss,
    calibrationBuckets: Array.from({ length: 10 }, (_, index) => {
      const lower = index / 10;
      const upper = (index + 1) / 10;
      const bucket = holdout.filter((row) => row.probability >= lower
        && (index === 9 ? row.probability <= 1 : row.probability < upper));
      return { range: `${Math.round(lower * 100)}-${Math.round(Math.min(upper, 1) * 100)}%`, sampleSize: bucket.length,
        meanProbability: bucket.length ? bucket.reduce((sum, row) => sum + row.probability, 0) / bucket.length : null,
        hitRate: bucket.length ? bucket.filter((row) => row.grade === 'WIN').length / bucket.length : null };
    }),
    holdoutAdequacy: {
      status: holdout.length >= 1000 && chronologicalSlates.length - split >= 30
        ? 'DIAGNOSTIC_SAMPLE_FLOORS_MET_REVIEW_REQUIRED' as const : 'INSUFFICIENT_FOR_INDEPENDENT_VALIDATION' as const,
      proposedMinimums: { holdoutSettledPredictions: 1000, chronologicalHoldoutSlates: 30 },
      observedHoldoutPredictions: holdout.length,
      observedChronologicalHoldoutSlates: holdout.length ? chronologicalSlates.length - split : 0,
      limitations: ['Sample floors are unapproved proposals, not publication gates.',
        'This observation schema lacks player/game/market identifiers needed to verify unique contracts, game clusters, or per-market sample floors.',
        'A future holdout still requires independent admission, provenance, source, and selection-policy review.'],
    },
    excludedRows: excluded,
    claim: 'UNVALIDATED: synthetic and reconstructed rows are excluded; calibration bins cover the complete 0-100% range; genuine forward outcomes require independent review before calibration claims or fitting.',
  };
}
