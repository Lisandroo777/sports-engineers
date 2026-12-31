import type { PurchasedResearchIndex } from './purchasedResearchIndex';
import type { readV1WebsitePublicationForDiscovery } from './v1WebsiteResearch';

type Publication = NonNullable<Awaited<ReturnType<typeof readV1WebsitePublicationForDiscovery>>>;
const unavailablePublicationErrors = new Set([
  'STALE',
  'V1_PUBLICATION_GAME_UNAVAILABLE',
  'V1_RECEIPT_EXPIRED',
  'V1_RECEIPT_QUOTES_EXPIRED',
  'V1_RECEIPT_GAME_QUOTES_EXPIRED',
  'V1_SNAPSHOT_QUOTE_EXPIRED',
  'EVIDENCE_STALE',
  'V1_PUBLICATION_EVIDENCE_EXPIRED',
]);

/**
 * Coordinates independent V1 runs. The purchased index and the V1 run's fenced
 * capture, player progress and publication registry are the durable checkpoints;
 * a slate result is never itself treated as proof of publication.
 */
export async function coordinateV1FullSlateResearch(input: {
  date: string;
  gameIds: readonly string[];
  indexes: readonly PurchasedResearchIndex[];
  pendingGames: ReadonlySet<string>;
  failedGames: ReadonlySet<string>;
  read: (runId: string) => Promise<Publication | null>;
  recover: (runId: string, date: string) => Promise<Publication | null>;
  recordFailure: (runId: string, error: unknown) => Promise<void>;
}) {
  if (new Set(input.gameIds).size !== input.gameIds.length) throw new Error('V1_SLATE_DUPLICATE_GAME');
  const grouped = new Map(input.gameIds.map(gameId => [gameId, [] as PurchasedResearchIndex[]]));
  for (const index of input.indexes) {
    if (Date.now() > Date.parse(index.capturedAt) + 299_999) continue;
    grouped.get(index.gameId)?.push(index);
  }
  const rows = await Promise.all([...grouped].map(async ([gameId, indexes]) => {
    const publications: Publication[] = [];
    let recovering = false;
    let unavailable = false;
    const failures: unknown[] = [];
    if (input.pendingGames.has(gameId) || input.failedGames.has(gameId)) {
      return { gameId, publication: null, recovering, unavailable, failures };
    }
    for (const index of indexes) {
      try {
        let publication: Publication | null;
        try {
          publication = await input.read(index.runId) ?? await input.recover(index.runId, input.date);
        } catch (error) {
          if (error instanceof Error && error.message === 'V1_RECOVERY_BUSY') {
            publication = await input.read(index.runId);
            if (!publication) recovering = true;
          } else if (error instanceof Error && unavailablePublicationErrors.has(error.message)) {
            unavailable = true;
            publication = null;
          } else throw error;
        }
        if (!publication) continue;
        if (publication.synthetic || publication.runId !== index.runId || publication.slateDate !== input.date
          || publication.game.gameId !== gameId || publication.game.eventId !== index.eventId) {
          throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
        }
        publications.push(publication);
      } catch (error) {
        await input.recordFailure(index.runId, error);
        failures.push(error);
      }
    }
    publications.sort((a, b) => b.quoteExpiresAtMs - a.quoteExpiresAtMs);
    return { gameId, publication: failures.length ? null : publications[0] ?? null, recovering, unavailable, failures };
  }));
  return {
    publications: rows.flatMap(row => row.publication ? [row.publication] : []),
    recovering: new Set(rows.filter(row => row.recovering).map(row => row.gameId)),
    unavailable: new Set(rows.filter(row => row.unavailable).map(row => row.gameId)),
    failed: new Set(rows.filter(row => row.failures.length).map(row => row.gameId)),
    failures: rows.flatMap(row => row.failures),
  };
}
