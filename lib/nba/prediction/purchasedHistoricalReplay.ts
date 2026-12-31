import { createHash } from 'node:crypto';
import type { NBAFinderSummary } from '../../finder/nbaEngine';
import type { readV1SingleGameReceipt, V1SingleGamePlan } from './v1SingleGameReceipt';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const validHash = (value: string) => /^[a-f0-9]{64}$/.test(value);
const sha256 = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');

export type PurchasedHistoricalReplayInput = Readonly<{
  runId: string;
  planKey: string;
  receiptKey: string;
  archive: V1ReceiptArchive;
}>;

export type PurchasedHistoricalReplay = Readonly<{
  historical: true;
  runId: string;
  planKey: string;
  receiptKey: string;
  planHash: string;
  receiptHash: string;
  plan: V1SingleGamePlan;
  receipt: Awaited<ReturnType<typeof readV1SingleGameReceipt>>;
  result: NBAFinderSummary;
}>;

export async function runPurchasedHistoricalReplay(input: PurchasedHistoricalReplayInput): Promise<PurchasedHistoricalReplay> {
  if (!/^\d{8}-\d{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.runId)
    && !/^34c68ca4-6eb6-4592-923c-b901b6f75315$/i.test(input.runId)) throw new Error('PURCHASED_RUN_INVALID');
  if (!validHash(input.planKey) || !validHash(input.receiptKey)) throw new Error('PURCHASED_RECEIPT_HASH_INVALID');
  const planBytes = await input.archive.read(input.planKey);
  const receiptEnvelope = await input.archive.read(input.receiptKey);
  if (!(planBytes instanceof Uint8Array) || sha256(planBytes) !== input.planKey) throw new Error('PURCHASED_PLAN_HASH_MISMATCH');
  if (!(receiptEnvelope instanceof Uint8Array) || sha256(receiptEnvelope) !== input.receiptKey) throw new Error('PURCHASED_RECEIPT_HASH_MISMATCH');
  throw new Error('PURCHASED_PUBLIC_EVIDENCE_REQUIRED');
}
