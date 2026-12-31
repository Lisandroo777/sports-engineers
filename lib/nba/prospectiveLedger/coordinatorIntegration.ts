import { captureCachedNBAProspectiveGame, type NBAProspectiveCaptureDependencies } from './capture';
import { settleNBAProspectiveRecords } from './service';
import { gradeNBAProspectivePrediction } from './statisticalGradeProcess';
import type { NBAStatisticalGradeRepository } from './statisticalGrading';
import { redisNBAProspectiveLedgerRepository, redisNBAStatisticalGradeRepository } from './redisStore';
import type { NBAProspectiveLedgerRepository } from './types';
import { getNBASchedule } from '../schedule';

export async function captureNBAProspectiveForCoordinator(
  input: { date: string; gameId: string },
  dependencies: { capture: NBAProspectiveCaptureDependencies; ledger: Pick<NBAProspectiveLedgerRepository, 'capture'> },
) {
  try {
    const summary = await captureCachedNBAProspectiveGame(input, {
      ...dependencies.capture, capture: snapshot => dependencies.ledger.capture(snapshot),
    });
    return { status: 'COMPLETED' as const, ...summary };
  } catch {
    return { status: 'UNAVAILABLE' as const, reason: 'CAPTURE_FAILED' as const };
  }
}

export async function processNBAProspectiveStatisticalOutcomes(now = new Date(),
  dependencies: {
    ledger?: NBAProspectiveLedgerRepository;
    schedule?: typeof getNBASchedule;
    grades?: (predictionId: string) => Promise<NBAStatisticalGradeRepository | null>;
    fetchSummary?: typeof fetch;
  } = {}) {
  const ledger = dependencies.ledger ?? redisNBAProspectiveLedgerRepository;
  const records = [];
  for (let offset = 0; ; offset += 250) {
    const batch = await ledger.list({ offset, limit: 250 });
    records.push(...batch);
    if (batch.length < 250) break;
  }
  const results = await trackNBAProspectiveOutcomesForCoordinator({
    predictionIds: records.map(record => record.snapshot.predictionId), now,
  }, {
    ledger,
    schedule: dependencies.schedule ?? getNBASchedule,
    grades: dependencies.grades ?? (async predictionId => {
      const record = await ledger.get(predictionId);
      return record ? redisNBAStatisticalGradeRepository : null;
    }),
    fetchSummary: dependencies.fetchSummary ?? fetch,
  });
  return { status: 'COMPLETED' as const, scanned: records.length, results };
}

export async function trackNBAProspectiveOutcomesForCoordinator(
  input: { predictionIds: string[]; now: Date },
  dependencies: {
    ledger: Pick<NBAProspectiveLedgerRepository, 'get'>;
    schedule: typeof getNBASchedule;
    grades: (predictionId: string) => Promise<NBAStatisticalGradeRepository | null>;
    fetchSummary: typeof fetch;
  },
) {
  const results: Array<{
    predictionId: string;
    sportsbook: 'PENDING' | 'AWAITING_BOOK_SETTLEMENT' | 'LEGACY_UNVERIFIED' | 'UNAVAILABLE';
    statistical: 'CREATED' | 'UNCHANGED' | 'CONFLICT' | 'NOT_READY' | 'UNAVAILABLE';
    reason: string | null;
  }> = [];
  for (const predictionId of new Set(input.predictionIds)) {
    try {
      const record = await dependencies.ledger.get(predictionId);
      if (!record || record.snapshot.predictionId !== predictionId) {
        results.push({ predictionId, sportsbook: 'UNAVAILABLE', statistical: 'UNAVAILABLE', reason: 'PREDICTION_UNAVAILABLE' });
        continue;
      }
      let scheduleUnavailable = false;
      const settlement = await settleNBAProspectiveRecords([record], input.now, {
        schedule: async date => {
          try {
            const games = await dependencies.schedule(date);
            if (games.filter(game => game.id === record.snapshot.gameId).length !== 1) scheduleUnavailable = true;
            return games;
          } catch {
            scheduleUnavailable = true;
            return [];
          }
        },
      });
      if (settlement.integrityUnverified || scheduleUnavailable) {
        results.push({ predictionId, sportsbook: 'UNAVAILABLE', statistical: 'UNAVAILABLE',
          reason: settlement.integrityUnverified ? 'SNAPSHOT_INTEGRITY_UNVERIFIED' : 'SCHEDULE_UNAVAILABLE' });
        continue;
      }
      const sportsbook = record.currentGrade !== 'PENDING' ? 'LEGACY_UNVERIFIED'
        : settlement.awaitingBookSettlement ? 'AWAITING_BOOK_SETTLEMENT' : 'PENDING';
      if (!settlement.awaitingBookSettlement && record.currentGrade === 'PENDING') {
        results.push({ predictionId, sportsbook, statistical: 'NOT_READY', reason: null });
        continue;
      }
      const grades = await dependencies.grades(predictionId);
      if (!grades) {
        results.push({ predictionId, sportsbook, statistical: 'UNAVAILABLE', reason: 'GRADE_REPOSITORY_UNAVAILABLE' });
        continue;
      }
      const statistical = await gradeNBAProspectivePrediction({ predictionId, ledger: dependencies.ledger,
        grades, fetchSummary: dependencies.fetchSummary });
      results.push({ predictionId, sportsbook, statistical, reason: statistical === 'CONFLICT' ? 'GRADE_CONFLICT' : null });
    } catch (error) {
      results.push({ predictionId, sportsbook: 'UNAVAILABLE', statistical: 'UNAVAILABLE', reason:
        error instanceof Error ? error.message : 'OUTCOME_PROCESSING_FAILED' });
    }
  }
  return { results };
}