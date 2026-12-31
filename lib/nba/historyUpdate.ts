import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { counts, easternDate, update, verifyReceipt } from './historyUpdateCore.mjs';
import { createFreeNBAHistorySources, HistorySourceBackoff } from './historyUpdateSources';
import type { HistoryHead, HistoryLease, HistoryProgress, LoadedHistory } from './historyUpdateStore';

export interface FreeHistoryState {
  schema: string; season: number; phase: string; minimumGames: number;
  authorization: string; watch: Array<{ playerId: string; teamId: string; name: string; auditCutoff: string }>;
  observations: Array<Record<string, unknown>>; sources: Array<Record<string, unknown>>;
  processedGames: Array<{ gameId: string; startedAt: string }>;
  pendingGames: Array<{ gameId: string; startedAt: string }>;
  fetchedAsOf: string; scoreboardChecks: unknown[];
  freeUpdate?: { backoffUntil: string | null; lastStatus: string; lastRunAt: string; lastPendingDate?: string };
}
export interface FreeHistoryRepository {
  acquire(owner: string, leaseMs?: number): Promise<HistoryLease | null>;
  release(lease: HistoryLease): Promise<boolean>;
  load(): Promise<LoadedHistory<FreeHistoryState> | null>;
  commitHead(lease: HistoryLease, parent: HistoryHead | null, payload: FreeHistoryState,
    progress: HistoryProgress): Promise<LoadedHistory<FreeHistoryState>>;
}
export const FREE_HISTORY_WATCH_SHA256 = '65e4eb568dc6d96e3672848a72dd3fe6576dc1b341d60cc2f3e9382605c7aca0';
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(date)) && new Date(`${date}T12:00Z`).toISOString().slice(0, 10) === date;
const nextDate = (date: string, offset = 1) => new Date(Date.parse(`${date}T12:00Z`) + offset * 86400000).toISOString().slice(0, 10);

export function validateFreeHistorySeed(value: FreeHistoryState) {
  if (value?.schema !== 'nba-v1-watchlist/1' || value.season !== 2027 || value.phase !== 'REGULAR'
    || value.minimumGames !== 8 || value.authorization !== 'HISTORY_ONLY_NOT_MODEL_VALIDATION_OR_PUBLICATION'
    || !Array.isArray(value.watch) || value.watch.length !== 44
    || new Set(value.watch.map(player => player.playerId)).size !== 44
    || value.watch.some(player => !/^[1-9]\d*$/.test(player.playerId) || !/^[1-9]\d*$/.test(player.teamId)
      || !Number.isFinite(Date.parse(player.auditCutoff)))
    || !Array.isArray(value.observations) || !Array.isArray(value.sources)
    || !Array.isArray(value.pendingGames) || !Array.isArray(value.processedGames)
    || !Array.isArray(value.scoreboardChecks)
    || createHash('sha256').update(JSON.stringify(value.watch)).digest('hex') !== FREE_HISTORY_WATCH_SHA256)
    throw new Error('FREE_HISTORY_STATE_INVALID');
  for (const source of value.sources) verifyReceipt(source, new Date().toISOString(), true);
  return value;
}

export function planFreeHistoryDates(head: HistoryHead, now: number, lastPendingDate?: string) {
  const yesterday = nextDate(easternDate(new Date(now).toISOString()), -1);
  if (!validDate(head.nextDate) || head.pendingDates.some(date => !validDate(date))) throw new Error('FREE_HISTORY_CURSOR_INVALID');
  const pending = head.pendingDates.filter(date => date <= yesterday).sort();
  const pendingDate = pending.find(date => !lastPendingDate || date > lastPendingDate) ?? pending[0];
  const catchup = head.nextDate <= yesterday ? head.nextDate : pendingDate;
  return [...new Set([catchup, yesterday].filter((date): date is string => !!date))].sort().slice(0, 2);
}

export async function runFreeNBAHistoryUpdate(options: { store: FreeHistoryRepository;
  now?: () => number; fetcher?: typeof fetch; owner?: string }) {
  const now = options.now ?? Date.now;
  const start = now();
  const deadline = start + 210000;
  const lease = await options.store.acquire(options.owner ?? randomUUID(), 300000);
  if (!lease) return { status: 'BUSY', paidRequests: 0, sourceRequests: 0 };
  let loaded: LoadedHistory<FreeHistoryState> | null = null;
  let sources: ReturnType<typeof createFreeNBAHistorySources> | null = null;
  try {
    loaded = await options.store.load();
    if (!loaded) return { status: 'SEED_REQUIRED', paidRequests: 0, sourceRequests: 0 };
    validateFreeHistorySeed(loaded.revision.payload);
    if (loaded.revision.payload.freeUpdate?.backoffUntil
      && Date.parse(loaded.revision.payload.freeUpdate.backoffUntil) > now())
      return { status: 'BACKOFF', until: loaded.revision.payload.freeUpdate.backoffUntil, paidRequests: 0, sourceRequests: 0 };
    const dates = planFreeHistoryDates(loaded.head, start, loaded.revision.payload.freeUpdate?.lastPendingDate);
    sources = createFreeNBAHistorySources({ fetcher: options.fetcher, now, deadline, allowedDates: dates });
    let completedDates = 0;
    const before = new Map(loaded.revision.payload.watch.map(player => [player.playerId,
      counts(loaded!.revision.payload, player.playerId, new Date(start).toISOString())]));
    const initialProcessed = loaded.revision.payload.processedGames.length;
    for (const date of dates) {
      if (now() + 21000 >= deadline) break;
      const state = await update(loaded.revision.payload, { date, fetchSource: sources.fetchSource,
        asOf: () => new Date(now()).toISOString(), summaryBudget: 8 - sources.counts.summary,
        onBeforeSummary: async () => now() + 21000 < deadline });
      state.freeUpdate = { ...loaded.revision.payload.freeUpdate, backoffUntil: null,
        lastStatus: 'SUCCESS', lastRunAt: new Date(now()).toISOString(),
        ...(loaded.head.pendingDates.includes(date)
          && date < nextDate(easternDate(new Date(start).toISOString()), -1) ? { lastPendingDate: date } : {}) };
      const pending = new Set<string>(state.pendingGames.map((game: { startedAt: string }) => easternDate(game.startedAt)));
      const progress = { nextDate: date === loaded.head.nextDate ? nextDate(date) : loaded.head.nextDate,
        pendingDates: [...pending].sort(), lastSuccessAt: new Date(now()).toISOString() };
      loaded = await options.store.commitHead(lease, loaded.head, state, progress);
      completedDates += 1;
    }
    const reached = loaded.revision.payload.watch.flatMap(player => {
      const current = counts(loaded!.revision.payload, player.playerId, new Date(now()).toISOString());
      return Object.entries(current).filter(([market, count]) => Number(count) >= 8
        && Number((before.get(player.playerId) as Record<string, number>)[market]) < 8)
        .map(([market]) => ({ playerId: player.playerId, player: player.name, market }));
    });
    return { status: completedDates === dates.length ? 'SUCCESS' : 'PARTIAL_DEADLINE',
      head: loaded.head, datesChecked: completedDates, sourceRequests: sources.counts.scoreboard + sources.counts.summary,
      sourceCounts: { ...sources.counts }, newProcessedGames: loaded.revision.payload.processedGames.length - initialProcessed,
      reachedEight: reached, paidRequests: 0, publishable: false };
  } catch (error) {
    if (error instanceof HistorySourceBackoff && loaded) {
      const state = structuredClone(loaded.revision.payload);
      state.freeUpdate = { ...state.freeUpdate, backoffUntil: error.until, lastStatus: 'BACKOFF', lastRunAt: new Date(now()).toISOString() };
      await options.store.commitHead(lease, loaded.head, state, { nextDate: loaded.head.nextDate,
        pendingDates: loaded.head.pendingDates, lastSuccessAt: loaded.head.lastSuccessAt });
      return { status: 'BACKOFF', until: error.until, paidRequests: 0,
        sourceRequests: (sources?.counts.scoreboard ?? 0) + (sources?.counts.summary ?? 0) };
    }
    throw new Error('FREE_HISTORY_RUN_FAILED_STATE_NOT_ADVANCED');
  } finally { await options.store.release(lease); }
}