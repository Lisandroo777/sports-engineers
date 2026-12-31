import { createHash } from 'node:crypto';
import { listPermanentPurchasedResearchByDate } from '../prediction/purchasedResearchIndexStore';
import { nbaResearchSlateDate } from '../prediction/researchReceipt';
import { readV1AcquisitionHistory } from '../prediction/v1RetainedReceipts';
import { createNBAV1PrivateBlob } from '../prediction/v1PrivateBlob.mjs';
import type { V1ReceiptArchive } from '../prediction/v1HostedReceiptCapture';
import type { NBAGame } from '../types';

type Dependencies = {
  list: typeof listPermanentPurchasedResearchByDate;
  history: typeof readV1AcquisitionHistory;
  archive: V1ReceiptArchive;
  now: () => number;
};

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const INDEX_CACHE_MS = 1_000;

export function createDeepside2VerifiedReceiptSource(dependencies: Dependencies) {
  const indexes = new Map<string, {
    rows: ReturnType<Dependencies['list']>;
    loadedAt: number | null;
  }>();
  return async (game: NBAGame, signal: AbortSignal) => {
    signal.throwIfAborted();
    const date = nbaResearchSlateDate(game.gameTime);
    const lookupAt = dependencies.now();
    let cached = indexes.get(date);
    if (!cached || cached.loadedAt !== null
      && (lookupAt < cached.loadedAt || lookupAt - cached.loadedAt >= INDEX_CACHE_MS)) {
      const entry: { rows: ReturnType<Dependencies['list']>; loadedAt: number | null } = {
        rows: dependencies.list(date),
        loadedAt: null,
      };
      entry.rows = entry.rows.then(rows => {
        entry.loadedAt = dependencies.now();
        return rows;
      }, error => {
        if (indexes.get(date) === entry) indexes.delete(date);
        throw error;
      });
      indexes.set(date, entry);
      cached = entry;
    }
    const rows = await cached.rows;
    const now = dependencies.now();
    const candidates = rows.filter(row => row.gameId === game.id
      && Date.parse(row.capturedAt) <= now && now - Date.parse(row.capturedAt) < 300_000);
    signal.throwIfAborted();
    if (!candidates.length) return null;
    if (new Set(candidates.map(row => row.eventId)).size !== 1) {
      throw new Error('DEEPSIDE2_RECEIPT_EVENT_AMBIGUOUS');
    }
    const eventId = candidates[0].eventId;
    const history = await dependencies.history({ date, gameId: game.id, eventId, archive: dependencies.archive });
    signal.throwIfAborted();
    if (!history.previous || candidates.some(row => !history.runIds.includes(row.runId))) {
      throw new Error('DEEPSIDE2_RECEIPT_CUSTODY_UNVERIFIED');
    }
    const selected = candidates.filter(row => history.runIds.includes(row.runId))
      .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt)
        || a.runId.localeCompare(b.runId))[0];
    if (!selected) throw new Error('DEEPSIDE2_RECEIPT_CUSTODY_UNVERIFIED');
    const [planBytes, receiptBytes] = await Promise.all([
      dependencies.archive.read(selected.planKey), dependencies.archive.read(selected.receiptKey),
    ]);
    signal.throwIfAborted();
    if (!(planBytes instanceof Uint8Array) || !(receiptBytes instanceof Uint8Array)
      || sha256(planBytes) !== selected.planKey || sha256(receiptBytes) !== selected.receiptKey) {
      throw new Error('DEEPSIDE2_RECEIPT_CUSTODY_INVALID');
    }
    return { planBytes, receiptBytes };
  };
}

export function createDeepside2PreviewReceiptSource() {
  if (process.env.VERCEL_ENV !== 'preview' || !process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE) {
    throw new Error('DEEPSIDE2_PREVIEW_RUNTIME_UNAVAILABLE');
  }
  const blob = createNBAV1PrivateBlob();
  return createDeepside2VerifiedReceiptSource({
    list: listPermanentPurchasedResearchByDate,
    history: readV1AcquisitionHistory,
    archive: {
      read: key => blob.load(key),
      async save() { throw new Error('DEEPSIDE2_RECEIPT_ARCHIVE_READ_ONLY'); },
    },
    now: Date.now,
  });
}
