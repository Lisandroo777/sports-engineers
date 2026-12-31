import { isDeepStrictEqual } from 'node:util';
import { predictNBAMarket } from './prediction/engine';
import { nbaPlayerProjectionBindingReasons } from './prediction/playerModelRevision';
import type { NBAPlayerModelBinding } from './prediction/playerModelRevision';
import type { NBAProjectionInput, NBAProjectionResult } from './prediction/types';

/**
 * A decoded historical player-batch entry. Archive, receipt, and settlement
 * authentication are deliberately outside this model-only contract.
 */
export interface DeepSide2HistoricalBatchModel {
  historicalReplay?: true;
  priceFreshness: string;
  nbaProjectionInput?: NBAProjectionInput | null;
  nbaPrediction: NBAProjectionResult | null;
}

export interface DeepSide2HistoricalModelDisplay {
  schema: 'deepside2-historical-model-display/1';
  status: 'UNVALIDATED';
  historicalReplay: true;
  current: false;
  prospectivePrediction: false;
  eligibleForReview: false;
  valueQualified: false;
  quoteStatus: 'EXPIRED';
  expectedValuePercent: null;
  playerId: number;
  playerName: string;
  market: NBAProjectionResult['market'];
  /** Historical effective evaluation cutoff, not the actual replay creation time. */
  effectiveAsOf: string;
  projection: {
    expectedStat: number | null;
    statUncertainty: number | null;
    expectedMinutes: number | null;
    minutesUncertainty: number | null;
    sampleSize: number;
    availableSampleSize: number;
    probabilities: NBAProjectionResult['probabilities'];
  };
  derivation: {
    kind: 'DETERMINISTIC_REDACTION_OF_VERIFIED_RAW_OUTPUT';
    verification: 'LOCAL_CONSISTENCY_NOT_AUTHENTICITY';
    /** This binds the original raw output, not this display or the redacted batch output. */
    originalRawBinding: NBAPlayerModelBinding;
  };
}

/**
 * Verify the archived entry's unchanged original binding against a supplied
 * raw output, replay that output exactly, and check the entire historical
 * transformation before producing a smaller display object.
 *
 * Raw output is not retained in the historical batch. A caller may reconstruct
 * it with the original input and matching local revision/runtime, but this
 * function independently verifies the binding and replay. No digest is changed
 * or issued for the transformed output. It does not establish authenticity,
 * settlement, prediction timing, calibration, or publication authority.
 */
export function deriveDeepSide2HistoricalModelDisplay(
  batch: DeepSide2HistoricalBatchModel,
  rawOutput: NBAProjectionResult,
): DeepSide2HistoricalModelDisplay {
  const input = batch?.nbaProjectionInput;
  const archived = batch?.nbaPrediction;
  if (batch?.historicalReplay !== true || batch.priceFreshness !== 'STALE' || !input || !archived
    || !rawOutput || !rawOutput.modelBinding || !input.evaluatedAt
    || !Number.isFinite(Date.parse(input.evaluatedAt))
    || !Number.isFinite(Date.parse(input.targetTipoff))
    || Date.parse(input.evaluatedAt) >= Date.parse(input.targetTipoff)
    || Date.parse(input.evaluatedAt) > Date.now()) {
    throw new Error('DEEPSIDE2_HISTORICAL_SCOPE_INVALID');
  }

  // The established verifier checks the current source/runtime closure and the
  // raw input/output hashes. It is not a signature or evidence authenticator.
  if (nbaPlayerProjectionBindingReasons(input, rawOutput).length) {
    throw new Error('DEEPSIDE2_RAW_BINDING_INVALID');
  }
  let replay: NBAProjectionResult;
  try {
    replay = predictNBAMarket(input);
  } catch {
    throw new Error('DEEPSIDE2_RAW_REPLAY_UNAVAILABLE');
  }
  if (!isDeepStrictEqual(replay, rawOutput)) {
    throw new Error('DEEPSIDE2_RAW_REPLAY_MISMATCH');
  }

  // This is the precise existing Finder historical transformation, including
  // preservation of the *raw* binding. Reject added, missing, or altered fields.
  const expectedArchive: NBAProjectionResult = {
    ...rawOutput,
    eligibleForReview: false,
    valueQualified: false,
    expectedValuePercent: null,
    quoteStatus: 'UNAVAILABLE',
    reasons: [...rawOutput.reasons, 'HISTORICAL_REPLAY_NOT_PROSPECTIVE'],
  };
  if (!isDeepStrictEqual(archived, expectedArchive)) {
    throw new Error('DEEPSIDE2_ARCHIVED_TRANSFORM_MISMATCH');
  }

  return {
    schema: 'deepside2-historical-model-display/1',
    status: 'UNVALIDATED',
    historicalReplay: true,
    current: false,
    prospectivePrediction: false,
    eligibleForReview: false,
    valueQualified: false,
    quoteStatus: 'EXPIRED',
    expectedValuePercent: null,
    playerId: rawOutput.playerId,
    playerName: rawOutput.playerName,
    market: rawOutput.market,
    effectiveAsOf: rawOutput.asOf,
    projection: {
      expectedStat: rawOutput.expectedStat,
      statUncertainty: rawOutput.statUncertainty,
      expectedMinutes: rawOutput.expectedMinutes,
      minutesUncertainty: rawOutput.minutesUncertainty,
      sampleSize: rawOutput.sampleSize,
      availableSampleSize: rawOutput.availableSampleSize,
      probabilities: rawOutput.probabilities ? { ...rawOutput.probabilities } : null,
    },
    derivation: {
      kind: 'DETERMINISTIC_REDACTION_OF_VERIFIED_RAW_OUTPUT',
      verification: 'LOCAL_CONSISTENCY_NOT_AUTHENTICITY',
      originalRawBinding: { ...rawOutput.modelBinding },
    },
  };
}

/** Re-derive and compare the complete display, including rejecting extra keys. */
export function verifyDeepSide2HistoricalModelDisplay(
  batch: DeepSide2HistoricalBatchModel,
  rawOutput: NBAProjectionResult,
  display: unknown,
): boolean {
  try {
    return isDeepStrictEqual(deriveDeepSide2HistoricalModelDisplay(batch, rawOutput), display);
  } catch {
    return false;
  }
}
