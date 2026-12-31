import type { NBAProjectionInput, NBAProjectionResult } from './types';

export interface IndependentBaselineRow {
  playerId: number;
  teamId: number;
  opponentTeamId: number;
  gameId: string;
  market: string;
  expectedStat: number | null;
  statStandardDeviation: number | null;
  sampleSize: number;
  modelVersion: string;
}

export function resolveIndependentBaseline(rows: readonly IndependentBaselineRow[], input: NBAProjectionInput): IndependentBaselineRow | null {
  const matches = rows.filter(row => row.playerId === input.playerId && row.teamId === input.teamId
    && row.gameId === input.targetGameId && row.market === input.market);
  return matches.length === 1 ? matches[0] : null;
}

export function mergeIndependentBaselinePrediction(output: NBAProjectionResult, baseline: IndependentBaselineRow | null): NBAProjectionResult {
  if (!baseline) return output;
  return {
    ...output,
    researchContextVersion: output.researchContextVersion,
    intelligenceSnapshotId: output.intelligenceSnapshotId,
    contextEvidence: output.contextEvidence,
    intelligenceEvidence: output.intelligenceEvidence,
    contextMissing: [
      ...output.contextMissing,
      `Independent ESPN baseline: ${baseline.sampleSize} observations; model evidence is research-only.`,
    ],
  };
}
