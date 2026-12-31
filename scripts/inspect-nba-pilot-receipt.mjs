import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const runId = 'fc5b06e0-dc7a-41ce-b824-98891085ea61';
const eventId = '8710b631f69438db26a552b01d05929e';
const namespace = 'preview:deepside-nba-research-v1:';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyPilotReceipt(reference, bytes) {
  if (!reference || reference.runId !== runId || reference.eventId !== eventId || reference.status !== 'SETTLED'
    || !/^[a-f0-9]{64}$/.test(reference.receiptKey ?? '') || digest(bytes) !== reference.receiptKey) throw new Error('RECEIPT_REFERENCE_INVALID');
  const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const body = Buffer.from(receipt.bodyBase64 ?? '', 'base64');
  if (receipt.eventId !== eventId || receipt.planHash !== reference.planHash || receipt.httpStatus !== 200
    || !receipt.requestPath?.startsWith(`/v4/sports/basketball_nba/events/${eventId}/odds?`)
    || body.toString('base64') !== receipt.bodyBase64 || digest(body) !== receipt.bodySha256
    || receipt.costHeaders?.['x-requests-last'] !== String(reference.cost) || reference.cost !== 6
    || !Array.isArray(receipt.invalidCostHeaders) || receipt.invalidCostHeaders.length !== 0) throw new Error('RECEIPT_INTEGRITY_INVALID');
  const odds = JSON.parse(body.toString('utf8'));
  if (odds.id !== eventId || odds.sport_key !== 'basketball_nba' || !Array.isArray(odds.bookmakers)) throw new Error('RECEIPT_BODY_INVALID');
  const counts = {};
  for (const book of odds.bookmakers) for (const market of book.markets ?? []) {
    counts[market.key] = (counts[market.key] ?? 0) + (market.outcomes?.length ?? 0);
  }
  return { runId, eventId, status: reference.status, receiptSha256: reference.receiptKey,
    bodySha256: receipt.bodySha256, httpStatus: receipt.httpStatus, actualCredits: reference.cost,
    requestStartedAt: receipt.requestStartedAt, bodyCompletedAt: receipt.bodyCompletedAt,
    bookmakerCount: odds.bookmakers.length, outcomesByMarket: counts, paidRequestsMadeByInspector: 0 };
}

async function main() {
  const credentials = resolvePreviewLedgerCredentials(process.env, '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b');
  if (!credentials.ready || !process.env.BLOB_READ_WRITE_TOKEN || /^\[(SENSITIVE|REDACTED)\]$/i.test(process.env.BLOB_READ_WRITE_TOKEN)) throw new Error('READ_ONLY_CREDENTIALS_UNAVAILABLE');
  const key = `${namespace}nba:prediction:v1:run-receipt:${runId}`;
  const response = await fetch(new URL(credentials.url).origin, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify(['GET', key]) });
  if (!response.ok) throw new Error('REDIS_READ_FAILED');
  const result = await response.json();
  if (typeof result.result !== 'string' || result.error) throw new Error('RUN_REFERENCE_UNAVAILABLE');
  const reference = JSON.parse(result.result);
  if (reference.runId !== runId || reference.eventId !== eventId || reference.status !== 'SETTLED'
    || !/^[a-f0-9]{64}$/.test(reference.receiptKey ?? '')) throw new Error('RUN_NOT_SETTLED');
  const { get } = await import('@vercel/blob');
  const blob = await get(`nba-v1-preview/objects/${reference.receiptKey}`, { access: 'private', useCache: false });
  if (!blob || blob.statusCode !== 200 || !blob.stream) throw new Error('RECEIPT_ARCHIVE_UNAVAILABLE');
  const chunks = []; let size = 0;
  for await (const chunk of blob.stream) {
    size += chunk.length;
    if (size > 2_100_000) throw new Error('RECEIPT_ARCHIVE_TOO_LARGE');
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  const summary = verifyPilotReceipt(reference, bytes);
  const file = `/private/tmp/deepside-nba-pilot-${runId}-original-receipt.json`;
  writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'ORIGINAL_RECEIPT_VERIFIED', privateReceiptPath: file, ...summary }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message
      : error?.code === 'EEXIST' ? 'PRIVATE_RECEIPT_ALREADY_EXISTS_PRESERVED' : 'READ_ONLY_INSPECTION_FAILED';
    console.error(JSON.stringify({ status: 'BLOCKED', code, paidRequestsMadeByInspector: 0 }));
    process.exitCode = 1;
  });
}