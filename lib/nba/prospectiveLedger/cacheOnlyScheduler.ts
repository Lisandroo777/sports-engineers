import { createHash } from 'node:crypto';
import { withCachedOddsOnly } from '../../odds/client';
import type { NBAGame } from '../types';
import type { NBAProspectiveCaptureSummary } from './capture';

export type CacheOnlySchedulerStatus = 'DISABLED' | 'INVALID_DATE' | 'INVALID_CLOCK' | 'NO_ELIGIBLE_GAME'
  | 'ALREADY_RESERVED' | 'SCHEDULE_ERROR' | 'STORE_ERROR' | 'SCHEDULE_CHANGED'
  | 'WINDOW_CLOSED' | 'CAPTURE_FAILED' | 'COMPLETED' | 'FORWARD_REVIEW_REQUIRED' | 'OUTCOME_UNCONFIRMED';

export type CacheOnlySchedulerCounts = Pick<NBAProspectiveCaptureSummary, 'evaluated' | 'captured' | 'duplicates' | 'rejected'>;
export type CacheOnlyForwardHandoff = { status: 'COMPLETED' | 'REVIEW_REQUIRED'; counts: { considered: number; captured: number; missingEvidence: number } };
export type CacheOnlySchedulerResult = { status: CacheOnlySchedulerStatus; counts: CacheOnlySchedulerCounts; forward?: CacheOnlyForwardHandoff };
export type CacheOnlySchedulerOutcome = { status: 'SCHEDULE_CHANGED' | 'WINDOW_CLOSED' | 'CAPTURE_FAILED' | 'COMPLETED' | 'FORWARD_REVIEW_REQUIRED'; counts: CacheOnlySchedulerCounts; forward?: CacheOnlyForwardHandoff };

/** reserveOnce must atomically and durably reserve the key forever, even if its response or saveOutcome fails. read and saveOutcome must never clear that reservation. */
export interface CacheOnlySchedulerStore {
  read: (key: string) => Promise<'RESERVED' | CacheOnlySchedulerOutcome | null>;
  reserveOnce: (key: string) => Promise<boolean>;
  saveOutcome: (key: string, outcome: CacheOnlySchedulerOutcome) => Promise<void>;
}

export interface CacheOnlySchedulerDependencies {
  enabled?: boolean;
  now: () => Date;
  schedule: (date: string) => Promise<NBAGame[]>;
  captureCachedNBAProspectiveGame: (input: { date: string; gameId: string }, overrides: {
    now: () => Date; schedule: (date: string) => Promise<NBAGame[]>;
  }) => Promise<NBAProspectiveCaptureSummary>;
  forwardHandoff?: (records: NBAProspectiveCaptureSummary['records']) => Promise<CacheOnlyForwardHandoff>;
  store: CacheOnlySchedulerStore;
}

const emptyCounts = (): CacheOnlySchedulerCounts => ({ evaluated: 0, captured: 0, duplicates: 0, rejected: 0 });
const result = (status: CacheOnlySchedulerStatus, counts = emptyCounts()): CacheOnlySchedulerResult => ({ status, counts });
const slateDate = (time: number) => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(time));

function validDate(date: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = Date.parse(`${date}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
}

function validGame(game: NBAGame, date: string): boolean {
  const tipoff = Date.parse(game.gameTime);
  return typeof game.id === 'string' && game.id.trim() === game.id && game.id.length > 0
    && game.completed === false && game.phase === 'REGULAR' && Number.isFinite(tipoff) && slateDate(tipoff) === date
    && Number.isSafeInteger(game.homeTeam?.id) && game.homeTeam.id > 0
    && Number.isSafeInteger(game.awayTeam?.id) && game.awayTeam.id > 0 && game.homeTeam.id !== game.awayTeam.id;
}

function uniqueGame(games: NBAGame[], game: NBAGame): boolean {
  return games.filter(row => row.id === game.id).length === 1
    && games.filter(row => row.homeTeam?.id === game.homeTeam.id || row.awayTeam?.id === game.homeTeam.id
      || row.homeTeam?.id === game.awayTeam.id || row.awayTeam?.id === game.awayTeam.id).length === 1;
}

function inWindow(now: number, tipoff: number): boolean {
  return now >= tipoff - 90 * 60000 && now < tipoff - 60 * 60000;
}

function keyFor(game: NBAGame, date: string): string {
  return createHash('sha256').update(JSON.stringify(['nba-cache-only-v1', game.id, date])).digest('hex');
}

function sanitizedCounts(summary: NBAProspectiveCaptureSummary): CacheOnlySchedulerCounts {
  const counts = { evaluated: summary.evaluated, captured: summary.captured, duplicates: summary.duplicates, rejected: summary.rejected };
  if (!Object.values(counts).every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error('Invalid capture counts');
  return counts;
}

export async function runCacheOnlyNBASchedulerTick(date: string, dependencies: CacheOnlySchedulerDependencies): Promise<CacheOnlySchedulerResult> {
  if (dependencies.enabled !== true) return result('DISABLED');
  if (!validDate(date)) return result('INVALID_DATE');
  return withCachedOddsOnly(async () => {
    try {
      const currentTime = dependencies.now().getTime();
      if (!Number.isFinite(currentTime)) return result('INVALID_CLOCK');
      let games: NBAGame[];
      try { games = await dependencies.schedule(date); } catch { return result('SCHEDULE_ERROR'); }
      if (!Array.isArray(games)) return result('SCHEDULE_ERROR');
      const eligible = games.filter(game => validGame(game, date) && uniqueGame(games, game)
        && inWindow(currentTime, Date.parse(game.gameTime)))
        .sort((first, second) => Date.parse(first.gameTime) - Date.parse(second.gameTime) || first.id.localeCompare(second.id));
      let selected: NBAGame | undefined;
      let key = '';
      for (const game of eligible) {
        const candidateKey = keyFor(game, date);
        if (await dependencies.store.read(candidateKey) === null) { selected = game; key = candidateKey; break; }
      }
      if (!selected) return result(eligible.length ? 'ALREADY_RESERVED' : 'NO_ELIGIBLE_GAME');
      if (await dependencies.store.reserveOnce(key) !== true) return result('ALREADY_RESERVED');

      let outcome: CacheOnlySchedulerOutcome;
      try {
        const refreshed = await dependencies.schedule(date);
        const matches = Array.isArray(refreshed) ? refreshed.filter(game => game.id === selected.id) : [];
        const game = matches[0];
        const now = dependencies.now().getTime();
        if (!game || matches.length !== 1 || !validGame(game, date) || !uniqueGame(refreshed, game)
          || Date.parse(game.gameTime) !== Date.parse(selected.gameTime)
          || game.homeTeam.id !== selected.homeTeam.id || game.awayTeam.id !== selected.awayTeam.id) {
          outcome = { status: 'SCHEDULE_CHANGED', counts: emptyCounts() };
        } else if (!Number.isFinite(now) || !inWindow(now, Date.parse(game.gameTime))) {
          outcome = { status: 'WINDOW_CLOSED', counts: emptyCounts() };
        } else {
          const summary = await dependencies.captureCachedNBAProspectiveGame({ date, gameId: game.id }, {
            now: dependencies.now, schedule: async () => [game],
          });
          const counts = sanitizedCounts(summary);
          try {
            const forward = dependencies.forwardHandoff ? await dependencies.forwardHandoff(summary.records) : undefined;
            if (forward && (!['COMPLETED', 'REVIEW_REQUIRED'].includes(forward.status)
              || !Object.values(forward.counts).every(value => Number.isSafeInteger(value) && value >= 0))) throw new Error('Invalid forward counts');
            outcome = { status: forward?.status === 'REVIEW_REQUIRED' ? 'FORWARD_REVIEW_REQUIRED' : 'COMPLETED',
              counts, ...(forward ? { forward: { status: forward.status, counts: { considered: forward.counts.considered,
                captured: forward.counts.captured, missingEvidence: forward.counts.missingEvidence } } } : {}) };
          } catch {
            outcome = { status: 'FORWARD_REVIEW_REQUIRED', counts };
          }
        }
      } catch {
        outcome = { status: 'CAPTURE_FAILED', counts: emptyCounts() };
      }
      try { await dependencies.store.saveOutcome(key, outcome); } catch { return result('OUTCOME_UNCONFIRMED'); }
      return { ...result(outcome.status, outcome.counts), ...(outcome.forward ? { forward: outcome.forward } : {}) };
    } catch {
      return result('STORE_ERROR');
    }
  });
}