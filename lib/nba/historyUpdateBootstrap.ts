import { createHash, randomUUID } from 'node:crypto';
import { validateFreeHistorySeed, type FreeHistoryState } from './historyUpdate';
import type { HistoryUpdateStore } from './historyUpdateStore';

export const FREE_HISTORY_INITIAL_STATE_SHA256 = '16e429824e64563c1ec7c8c0b806aa5294606da5be46bbbb05167a6de475977d';

export function prepareFreeHistoryBootstrap(value: { sha256: string; payload: FreeHistoryState }) {
  if (value?.sha256 !== FREE_HISTORY_INITIAL_STATE_SHA256
    || createHash('sha256').update(JSON.stringify(value.payload)).digest('hex') !== value.sha256)
    throw new Error('APPROVED_HISTORY_SEED_MISMATCH');
  validateFreeHistorySeed(value.payload);
  return { payload: structuredClone(value.payload), nextDate: '2026-11-02',
    originalStateSHA256: value.sha256, watchPlayers: 44, minimumGames: 8,
    productionWriteApproved: false, paidRequests: 0 };
}

export async function bootstrapFreeHistoryState(store: HistoryUpdateStore<FreeHistoryState>,
  seed: { sha256: string; payload: FreeHistoryState }, owner: string = randomUUID()) {
  const prepared = prepareFreeHistoryBootstrap(seed);
  const lease = await store.acquire(owner, 300000);
  if (!lease) throw new Error('FREE_HISTORY_BOOTSTRAP_BUSY');
  try {
    if (await store.load()) throw new Error('FREE_HISTORY_ALREADY_INITIALIZED');
    return await store.bootstrap(lease, prepared.payload, prepared.nextDate);
  } finally { await store.release(lease); }
}