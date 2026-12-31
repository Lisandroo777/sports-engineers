import { createHash, randomUUID } from 'node:crypto';
import { kvEval, kvGetJson, kvSetJson, kvSetNx } from '../../storage/kv';
import type { getNBASchedule } from '../schedule';
import type { OddsEvent } from '../../odds/types';

const PREFIX = 'nba-v2-collection:v1:';
export type CollectionGame = Awaited<ReturnType<typeof getNBASchedule>>[number];
export type CollectionJob = { id: string; date: string; gameId: string; event: OddsEvent | null; tipoff: string;
  plannedAt: string; latestStart: string; cutoff: string; state: 'WAITING' | 'DUE' | 'MISSED_WINDOW' | 'MISSING_EVENT' };
export type CollectionResult = { status: string; at: string; detail?: unknown };

export function planNBACollection(games: CollectionGame[], events: OddsEvent[], date: string, now = new Date()): CollectionJob[] {
  const normalize = (value: string) => value.toLowerCase().replace(/^la /, 'los angeles ').replace(/[^a-z]/g, '');
  return games.filter(game => !game.completed && game.phase === 'REGULAR' && Number.isFinite(Date.parse(game.gameTime)))
    .map(game => {
      const tipoff = Date.parse(game.gameTime);
      const matching = events.filter(event => /^[a-f0-9]{32}$/.test(event.id)
        && normalize(event.homeTeam) === normalize(game.homeTeam.displayName)
        && normalize(event.awayTeam) === normalize(game.awayTeam.displayName)
        && Math.abs(Date.parse(event.commenceTime) - tipoff) <= 900000);
      const event = matching.length === 1 ? matching[0] : null;
      const plannedAt = tipoff - 90 * 60000;
      const latestStart = tipoff - 70 * 60000;
      return { id: createHash('sha256').update(`${game.id}|${game.gameTime}|NBA_MODEL_V2_EARLY_SEASON|collection-v1`).digest('hex'),
        date, gameId: game.id, event, tipoff: game.gameTime, plannedAt: new Date(plannedAt).toISOString(),
        latestStart: new Date(latestStart).toISOString(), cutoff: new Date(tipoff - 3600000).toISOString(),
        state: now.getTime() >= latestStart ? 'MISSED_WINDOW' as const : !event ? 'MISSING_EVENT' as const
          : now.getTime() < plannedAt ? 'WAITING' as const : 'DUE' as const };
    }).sort((first, second) => Date.parse(first.tipoff) - Date.parse(second.tipoff));
}

export const collectionJobStore = {
  get: (id: string) => kvGetJson<CollectionResult>(`${PREFIX}job:${id}`),
  claim: (id: string, owner: string) => kvSetNx(`${PREFIX}lock:${id}`, owner, 10 * 60000),
  release: (id: string, owner: string) => kvEval("if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
    [`${PREFIX}lock:${id}`], [owner]),
  paidStarted: (gameId: string) => kvGetJson<{ jobId: string }>(`${PREFIX}paid:${gameId}`),
  markPaid: (gameId: string, jobId: string) => kvEval<number>("if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end redis.call('SET', KEYS[1], ARGV[1]) return 1",
    [`${PREFIX}paid:${gameId}`], [JSON.stringify({ jobId })]),
  save: async (job: CollectionJob, result: CollectionResult) => {
    await kvSetJson(`${PREFIX}job:${job.id}`, result);
    await kvSetJson(`${PREFIX}log:${job.id}:${randomUUID()}`, { jobId: job.id, gameId: job.gameId, ...result });
  },
};

export async function executeNBACollectionJob(job: CollectionJob, dependencies: {
  enabled: boolean; now: () => Date; store: typeof collectionJobStore;
  prepare: () => Promise<{ run: (refresh: () => Promise<void>) => Promise<unknown> }>;
  refresh: () => Promise<void>;
}): Promise<CollectionResult> {
  const { store, now } = dependencies;
  const result = (status: string, detail?: unknown): CollectionResult => ({ status, at: now().toISOString(), ...(detail == null ? {} : { detail }) });
  if (!dependencies.enabled) return result('DISABLED');
  const completed = await store.get(job.id);
  if (completed?.status === 'COMPLETED') return completed;
  if (now().getTime() >= Date.parse(job.latestStart)) {
    const missed = result('MISSED_WINDOW'); await store.save(job, missed); return missed;
  }
  if (now().getTime() < Date.parse(job.plannedAt) || !job.event) return result('NOT_DUE');
  const owner = randomUUID();
  if (!await store.claim(job.id, owner)) return result('IN_PROGRESS');
  let paidStarted = false;
  try {
    const previous = await store.get(job.id);
    if (previous?.status === 'COMPLETED') return previous;
    if (await store.paidStarted(job.gameId)) return result('PAID_ATTEMPT_ALREADY_STARTED');
    await store.save(job, result('PRELOADING'));
    const prepared = await dependencies.prepare();
    if (now().getTime() >= Date.parse(job.latestStart)) {
      const missed = result('MISSED_WINDOW'); await store.save(job, missed); return missed;
    }
    const detail = await prepared.run(async () => {
      if (now().getTime() >= Date.parse(job.latestStart)) throw new Error('Acquisition window closed.');
      if (!await store.markPaid(job.gameId, job.id)) throw new Error('Paid attempt already started.');
      paidStarted = true;
      await store.save(job, result('ACQUIRING'));
      await dependencies.refresh();
    });
    const complete = result('COMPLETED', detail); await store.save(job, complete); return complete;
  } catch (error) {
    const failure = result(paidStarted ? 'REVIEW_REQUIRED_NO_PAID_RETRY' : 'PRELOAD_FAILED',
      { reason: error instanceof Error ? error.message : 'Collection failed.' });
    await store.save(job, failure); return failure;
  } finally { await store.release(job.id, owner); }
}