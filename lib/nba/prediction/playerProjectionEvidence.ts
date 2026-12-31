import { predictNBAMarket } from './engine';
import { nbaPlayerProjectionBindingReasons, playerModelDigest } from './playerModelRevision';
import { nbaV1QuoteStatus } from './quoteTiming';
import type { NBAProjectionInput, NBAProjectionResult } from './types';
export type NBAPlayerRevisionUsePurpose = 'RESEARCH' | 'RANKING' | 'PUBLICATION';

/**
 * Contract for shared ranking/publication owners. Never interpret a matching family
 * label or self-reported digest as admission. R2 has no admitted action policy.
 */
export function inspectNBAPlayerRevisionUse(input: NBAProjectionInput, output: NBAProjectionResult,
  purpose: NBAPlayerRevisionUsePurpose, now: number): { reasons: string[]; replayVerified: boolean } {
  const reasons = nbaPlayerProjectionBindingReasons(input, output);
  let replayVerified = false;
  if (!reasons.length) {
    try {
      replayVerified = playerModelDigest(predictNBAMarket({ ...input, evaluatedAt: output.evaluatedAt })) === playerModelDigest(output);
      if (!replayVerified) reasons.push('PLAYER_MODEL_EXACT_REPLAY_MISMATCH');
    } catch { reasons.push('PLAYER_MODEL_EXACT_REPLAY_UNAVAILABLE'); }
  }
  const evaluated = Date.parse(output.evaluatedAt ?? '');
  if (!Number.isFinite(now) || !Number.isFinite(evaluated) || evaluated > now
    || nbaV1QuoteStatus({ ...input, evaluatedAt: now }) !== 'CURRENT' || output.quoteStatus !== 'CURRENT') {
    reasons.push('PLAYER_MODEL_CURRENT_BOUND_QUOTE_REQUIRED');
  }
  if (purpose !== 'RESEARCH') reasons.push('PLAYER_MODEL_REVISION_NOT_ADMITTED');
  return { reasons: [...new Set(reasons)], replayVerified };
}

export function nbaPlayerRevisionUseReasons(input: NBAProjectionInput, output: NBAProjectionResult,
  purpose: NBAPlayerRevisionUsePurpose, now: number): string[] {
  return inspectNBAPlayerRevisionUse(input, output, purpose, now).reasons;
}
