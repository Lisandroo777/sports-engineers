import { createHash } from 'node:crypto';

export type PurchasedResearchIndex = Readonly<{
  version: 1;
  runId: string;
  gameId: string;
  eventId: string;
  acquisitionDate: string;
  planKey: string;
  receiptKey: string;
  cost: number;
  capturedAt: string;
  publicEvidenceKey: string | null;
  researchStatus: 'INCOMPLETE' | 'PUBLISHED';
}>;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const permanentPurchasedRunKey = (runId: string) => `nba:purchased-research:run:${runId}`;
export const permanentPurchasedGameKey = (gameId: string) => `nba:purchased-research:game:${gameId}`;
export const permanentPurchasedEventKey = (eventId: string) => `nba:purchased-research:event:${eventId}`;
export const permanentPurchasedDateKey = (date: string) => `nba:purchased-research:date:${date}`;

export function validatePurchasedResearchIndex(value: unknown): value is PurchasedResearchIndex {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return row.version === 1
    && typeof row.runId === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(row.runId)
    && typeof row.gameId === 'string' && /^\d{1,20}$/.test(row.gameId)
    && typeof row.eventId === 'string' && /^[a-f0-9]{32}$/.test(row.eventId)
    && typeof row.acquisitionDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.acquisitionDate)
    && typeof row.planKey === 'string' && /^[a-f0-9]{64}$/.test(row.planKey)
    && typeof row.receiptKey === 'string' && /^[a-f0-9]{64}$/.test(row.receiptKey)
    && Number.isSafeInteger(row.cost) && Number(row.cost) >= 0
    && typeof row.capturedAt === 'string' && Number.isFinite(Date.parse(row.capturedAt))
    && (row.publicEvidenceKey === null || typeof row.publicEvidenceKey === 'string' && /^[a-f0-9]{64}$/.test(row.publicEvidenceKey))
    && (row.researchStatus === 'INCOMPLETE' || row.researchStatus === 'PUBLISHED');
}

export function purchasedResearchIndexHash(value: PurchasedResearchIndex): string {
  return hash(JSON.stringify(value));
}
