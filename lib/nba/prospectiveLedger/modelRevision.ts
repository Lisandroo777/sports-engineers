import { createHash } from 'node:crypto';

export type NBAProspectiveModelRevision = Readonly<{
  revisionId: 'nba-v2-legacy-v1' | 'nba-v2-calibrated-v2-75pct';
  modelVersion: 'NBA_MODEL_V2_EARLY_SEASON';
  frozenFingerprint: string;
  freezeHash: string;
  calibrationBlend: number;
  trainingCutoff: string;
  holdoutRole: 'LEGACY_DIAGNOSTIC' | 'NEW_UNTOCHED_HOLDOUT' | 'PROSPECTIVE_PENDING';
  publishable: false;
}>;

export const NBA_LEGACY_V2_REVISION: NBAProspectiveModelRevision = Object.freeze({
  revisionId: 'nba-v2-legacy-v1',
  modelVersion: 'NBA_MODEL_V2_EARLY_SEASON',
  frozenFingerprint: 'sha256:7ef116fc0238897c9637b811f43103d71bb28cb1b4c6b4c4cdc3397da7d701f7:0d82ab763958d3ce678b591023bcaa7cdcd44241cf4d7a2949a4fb8ab7a528b5:38b5a53753266d33d2aaab746f0cbc1770f87eac6925c4b01e96b1ba5dfe161a:6a988e05e2ae5b9c856cc4eab00d4296ef31b7f023ffb5f4be9cd741fb7801',
  freezeHash: 'sha256:reports/nba-v2/prospective-freeze-v1.json',
  calibrationBlend: 0,
  trainingCutoff: '2026-10-28T00:00:00.000Z',
  holdoutRole: 'LEGACY_DIAGNOSTIC',
  publishable: false,
});

export const NBA_CALIBRATED_V2_REVISION: NBAProspectiveModelRevision = Object.freeze({
  revisionId: 'nba-v2-calibrated-v2-75pct',
  modelVersion: 'NBA_MODEL_V2_EARLY_SEASON',
  frozenFingerprint: 'sha256:7f18d333cd5ec38bab011c91790ccd5af892597950fa6078b8c0fd9f36f50aed',
  freezeHash: 'sha256:reports/nba-v2/independent-holdout-methodology-2026-12-30.json',
  calibrationBlend: 0.75,
  trainingCutoff: '2025-10-20T00:00:00.000Z',
  holdoutRole: 'PROSPECTIVE_PENDING',
  publishable: false,
});

export function freezeNBAModelRevision(revision: NBAProspectiveModelRevision): NBAProspectiveModelRevision {
  const canonical = JSON.stringify({ revisionId: revision.revisionId, modelVersion: revision.modelVersion,
    frozenFingerprint: revision.frozenFingerprint, freezeHash: revision.freezeHash, calibrationBlend: revision.calibrationBlend,
    trainingCutoff: revision.trainingCutoff, holdoutRole: revision.holdoutRole, publishable: revision.publishable });
  const digest = createHash('sha256').update(canonical).digest('hex');
  if (!['nba-v2-legacy-v1', 'nba-v2-calibrated-v2-75pct'].includes(revision.revisionId) || revision.calibrationBlend < 0
    || revision.calibrationBlend > 1 || revision.publishable !== false
    || !Number.isFinite(Date.parse(revision.trainingCutoff)) || !/^[a-f0-9]{64}$/.test(digest)) {
    throw new Error('NBA_MODEL_REVISION_INVALID');
  }
  return Object.freeze({ ...revision, frozenFingerprint: revision.frozenFingerprint.startsWith('sha256:')
    ? revision.frozenFingerprint : `sha256:${revision.frozenFingerprint}` });
}

export function resolveNBAProspectiveModelRevision(revisionId?: string): NBAProspectiveModelRevision {
  if (revisionId == null || revisionId === NBA_LEGACY_V2_REVISION.revisionId) return NBA_LEGACY_V2_REVISION;
  if (revisionId === NBA_CALIBRATED_V2_REVISION.revisionId) return NBA_CALIBRATED_V2_REVISION;
  throw new Error('NBA_MODEL_REVISION_UNKNOWN');
}
