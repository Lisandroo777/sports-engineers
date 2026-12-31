import { projectNBAEarlySeason, type NBAV2Input, type NBAV2Projection } from './earlySeason';

export function projectNBAResearchEarlySeason(input: NBAV2Input): NBAV2Projection {
  const rows = [...input.priorSeason, ...input.currentSeason];
  const ids = rows.map(row => row.gameId);
  const invalid = new Set(ids).size !== ids.length || rows.some(row => !row.gameId.trim()
    || row.value != null && (!Number.isFinite(row.value) || row.value < 0));
  if (invalid) return { ...projectNBAEarlySeason({ ...input, targetTipoff: '' }),
    reasons: ['Duplicate, overlapping, missing game identities or invalid counting stats require source reconciliation.'] };
  return projectNBAEarlySeason(input);
}