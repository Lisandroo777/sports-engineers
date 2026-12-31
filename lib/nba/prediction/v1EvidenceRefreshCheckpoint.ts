import type { V1ArchivedBatchCheckpoint, V1ArchivedBatchScope } from './v1ArchivedBatchCheckpoint';
import type { V1RunLeaseOwnership } from './v1RunLease';

type RefreshScope = { runId: string; gameId: string; eventId: string; planKey: string; receiptKey: string; originalEvidenceKey: string };
export type V1EvidenceRefreshRevision = { version: 1; scope: RefreshScope; previousEvidenceKey: string;
  evidenceKey: string; previousAsOf: number; refreshedAt: number };
const HASH = /^[a-f0-9]{64}$/;

function key(scope: RefreshScope, index: number): V1ArchivedBatchScope {
  return { runId: scope.runId, planKey: scope.planKey, receiptKey: scope.receiptKey, evidenceKey: scope.originalEvidenceKey,
    player: `__EVIDENCE_REFRESH_${index}__`, modelVersion: 'strict-evidence-refresh-v1' };
}

function validate(revision: V1EvidenceRefreshRevision, scope: RefreshScope, previousKey: string) {
  if (!revision || revision.version !== 1 || JSON.stringify(revision.scope) !== JSON.stringify(scope)
    || revision.previousEvidenceKey !== previousKey || !HASH.test(revision.evidenceKey)
    || !Number.isSafeInteger(revision.previousAsOf) || !Number.isSafeInteger(revision.refreshedAt)
    || revision.previousAsOf < 0 || revision.refreshedAt < revision.previousAsOf) throw new Error('V1_EVIDENCE_REFRESH_CHECKPOINT_INVALID');
}

export async function readV1EvidenceRefreshRevisions(scope: RefreshScope, checkpoint: V1ArchivedBatchCheckpoint) {
  const revisions: V1EvidenceRefreshRevision[] = [];
  let previousKey = scope.originalEvidenceKey;
  for (let index = 0; index < 1250; index += 1) {
    const bytes = await checkpoint.read(key(scope, index));
    if (!bytes) return revisions;
    const revision = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as V1EvidenceRefreshRevision;
    validate(revision, scope, previousKey);
    revisions.push(revision);
    previousKey = revision.evidenceKey;
  }
  if (await checkpoint.read(key(scope, 1250))) throw new Error('V1_EVIDENCE_REFRESH_CHECKPOINT_LIMIT');
  return revisions;
}

export async function appendV1EvidenceRefreshRevision(revision: V1EvidenceRefreshRevision,
  checkpoint: V1ArchivedBatchCheckpoint, lease: V1RunLeaseOwnership) {
  const revisions = await readV1EvidenceRefreshRevisions(revision.scope, checkpoint);
  if (revisions.length >= 1250) throw new Error('V1_EVIDENCE_REFRESH_CHECKPOINT_LIMIT');
  const previousKey = revisions.at(-1)?.evidenceKey ?? revision.scope.originalEvidenceKey;
  validate(revision, revision.scope, previousKey);
  await checkpoint.save(key(revision.scope, revisions.length), Buffer.from(JSON.stringify(revision)), lease);
}