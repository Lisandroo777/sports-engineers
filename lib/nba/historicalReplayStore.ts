import { createHash } from 'node:crypto';
import { get } from '@vercel/blob';
import { validateHistoricalReplay } from './historicalReplayPresentation';

export const HISTORICAL_PILOT_REPORT_SHA256 = 'c60967fb2cd634fee678d560cd7bf14728d0dc088b578c9ba6cd3a9be5656fe5';
export const HISTORICAL_PILOT_REPORT_PATH = `nba-v1-preview/historical-replays/${HISTORICAL_PILOT_REPORT_SHA256}`;
export const HISTORICAL_PURCHASE_RUN_ID = '34c68ca4-6eb6-4592-923c-b901b6f75315';
export const HISTORICAL_PURCHASE_RECEIPT_SHA256 = '941105e882aa5e7f41fe187723b81839d78d5d876774d538f2c0395edc448007';
export const HISTORICAL_PURCHASE_REPORT_SHA256 = '516c15dc3e3f5dc118bf4de397a780a0ef49e61a80ef9232099b5648ed583c01';
export const HISTORICAL_PURCHASE_REPORT_PATH = `nba-v1-preview/historical-replays/${HISTORICAL_PURCHASE_REPORT_SHA256}`;

async function readPinnedReport(path: string, hash: string, read: typeof get) {
  if (process.env.VERCEL_ENV !== 'preview') throw new Error('HISTORICAL_PREVIEW_ONLY');
  const blob = await read(path, { access: 'private', useCache: false });
  if (!blob || blob.statusCode !== 200 || !blob.stream) throw new Error('HISTORICAL_REPORT_UNAVAILABLE');
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = blob.stream.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 32 * 1024 * 1024) { await reader.cancel(); throw new Error('HISTORICAL_REPORT_TOO_LARGE'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  const bytes = Buffer.concat(chunks);
  if (createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('HISTORICAL_REPORT_HASH_MISMATCH');
  return validateHistoricalReplay(JSON.parse(bytes.toString('utf8')));
}

export function readHistoricalPilotReport(read = get) {
  return readPinnedReport(HISTORICAL_PILOT_REPORT_PATH, HISTORICAL_PILOT_REPORT_SHA256, read);
}

export async function readHistoricalPurchaseReport(read = get) {
  const report = await readPinnedReport(HISTORICAL_PURCHASE_REPORT_PATH, HISTORICAL_PURCHASE_REPORT_SHA256, read);
  if (report.runId !== HISTORICAL_PURCHASE_RUN_ID || report.receiptSha256 !== HISTORICAL_PURCHASE_RECEIPT_SHA256
    || !report.historicalCandidates.length) throw new Error('HISTORICAL_REPORT_IDENTITY_INVALID');
  return report;
}