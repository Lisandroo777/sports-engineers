import { createHash } from 'node:crypto';
import type { NBAIntelligenceSnapshot } from '../../intelligence/types';

export function gameIntelligenceSourceRevision(intelligence: NBAIntelligenceSnapshot | null): string {
  const claims = (intelligence?.claims ?? [])
    .filter(record => record.claim.topic === 'LINEUP'
      && ['CURRENT', 'STALE', 'UNKNOWN', 'CONFLICTED'].includes(record.state))
    .map(record => ({
      claim: { ...record.claim, playerIds: [...record.claim.playerIds].sort((a, b) => a - b) },
      document: {
        revisionId: record.document.revisionId,
        documentId: record.document.documentId,
        contentHash: record.document.contentHash,
        sourceId: record.document.sourceId,
        url: record.document.url,
        publishedAt: record.document.publishedAt,
        updatedAt: record.document.updatedAt,
        statementAt: record.document.statementAt,
        issues: [...record.document.issues].sort(),
      },
      state: record.state,
      verification: record.verification,
      reasons: [...record.reasons].sort(),
    }))
    .sort((first, second) => first.claim.id.localeCompare(second.claim.id)
      || first.document.revisionId.localeCompare(second.document.revisionId));
  return createHash('sha256').update(JSON.stringify(claims)).digest('hex');
}
