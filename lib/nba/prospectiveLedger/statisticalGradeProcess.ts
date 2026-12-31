import { isDeepStrictEqual } from 'node:util';
import { validateNBAProspectiveSnapshot } from './core';
import { redisNBAProspectiveLedgerRepository } from './redisStore';
import { NBAStatisticalGradeFilesystemRepository } from './statisticalGradeFilesystem';
import { linkNBAStatisticalGrade, type NBAStatisticalGradeRepository } from './statisticalGrading';
import type { NBAProspectiveLedgerRepository } from './types';

export async function gradeStoredNBAProspectivePrediction(input: {
  predictionId: string;
  gradeDirectory: string;
  snapshotPath: string;
  snapshotSha256: string;
}): Promise<'CREATED' | 'UNCHANGED' | 'CONFLICT'> {
  return gradeNBAProspectivePrediction({ predictionId: input.predictionId, ledger: redisNBAProspectiveLedgerRepository,
    grades: new NBAStatisticalGradeFilesystemRepository(input.gradeDirectory, input.snapshotPath, input.snapshotSha256),
    fetchSummary: fetch });
}

export async function gradeNBAProspectivePrediction(input: {
  predictionId: string;
  ledger: Pick<NBAProspectiveLedgerRepository, 'get'>;
  grades: NBAStatisticalGradeRepository;
  fetchSummary: typeof fetch;
}): Promise<'CREATED' | 'UNCHANGED' | 'CONFLICT'> {
  const verifiedSnapshot = async (predictionId: string) => {
    const [record, saved] = await Promise.all([input.ledger.get(predictionId), input.grades.getSnapshot(predictionId)]);
    if (!record || !saved) throw new Error('Ledger prediction or pinned snapshot not found.');
    validateNBAProspectiveSnapshot(record.snapshot);
    validateNBAProspectiveSnapshot(saved);
    if (record.snapshot.predictionId !== predictionId || !isDeepStrictEqual(record.snapshot, saved)) {
      throw new Error('Pinned snapshot does not match the ledger prediction.');
    }
    const created = Date.parse(saved.createdAt);
    if (!Number.isFinite(created) || saved.inputs.receipts.some(receipt => Date.parse(receipt.observedAt) > created)) {
      throw new Error('Snapshot capture chronology is invalid.');
    }
    const quote = saved.inputs.quote as { cacheObservedAt?: unknown; quoteUpdatedAt?: unknown; line?: unknown;
      sportsbook?: unknown; americanOdds?: unknown; oppositeAmericanOdds?: unknown } | null;
    const cacheAt = typeof quote?.cacheObservedAt === 'string' ? Date.parse(quote.cacheObservedAt) : NaN;
    const updatedAt = typeof quote?.quoteUpdatedAt === 'string' ? Date.parse(quote.quoteUpdatedAt) : NaN;
    const oddsReceipts = saved.inputs.receipts.filter(receipt => receipt.source === 'THE_ODDS_API');
    if (!Number.isFinite(cacheAt) || !Number.isFinite(updatedAt) || updatedAt > cacheAt || cacheAt > created
      || created - cacheAt > 300000 || created - updatedAt > 300000
      || quote?.line !== saved.line || quote.sportsbook !== saved.sportsbook || quote.americanOdds !== saved.americanOdds
      || quote.oppositeAmericanOdds !== saved.oppositeAmericanOdds
      || !oddsReceipts.some(receipt => Date.parse(receipt.sourceUpdatedAt) === updatedAt)) {
      throw new Error('Snapshot quote freshness or provenance is unverified.');
    }
    return saved;
  };
  const repository: NBAStatisticalGradeRepository = {
    getSnapshot: verifiedSnapshot,
    revisions: predictionId => input.grades.revisions(predictionId),
    appendIfCurrent: async (revision, evidence) => {
      await verifiedSnapshot(revision.predictionId);
      return input.grades.appendIfCurrent(revision, evidence);
    },
  };
  return linkNBAStatisticalGrade(input.predictionId, repository, input.fetchSummary);
}