import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const runId = '34c68ca4-6eb6-4592-923c-b901b6f75315';
const reportHash = '516c15dc3e3f5dc118bf4de397a780a0ef49e61a80ef9232099b5648ed583c01';
const receiptHash = '941105e882aa5e7f41fe187723b81839d78d5d876774d538f2c0395edc448007';
const objectPath = `nba-v1-preview/historical-replays/${reportHash}`;
const file = join(homedir(), 'Library/Application Support/DeepSide/private-purchases', runId, `research-${reportHash}.json`);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyApprovedPurchase(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 32 * 1024 * 1024 || hash(bytes) !== reportHash) throw new Error('APPROVED_REPORT_HASH_MISMATCH');
  const report = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (report.runId !== runId || report.receiptSha256 !== receiptHash || report.status !== 'UNVALIDATED'
    || report.current !== false || report.prospectivePrediction !== false || !Array.isArray(report.historicalCandidates)
    || report.historicalCandidates.length !== 503 || report.historicalCandidates.some(candidate => candidate.historicalReplay !== true
      || candidate.currentRecommendation !== false || candidate.prospectivePrediction !== false
      || candidate.nbaPrediction && (candidate.nbaPrediction.eligibleForReview !== false
        || candidate.nbaPrediction.valueQualified !== false || candidate.nbaPrediction.expectedValuePercent !== null))) {
    throw new Error('APPROVED_REPORT_SCOPE_INVALID');
  }
  return { sha256: reportHash, size: bytes.byteLength, candidates: report.historicalCandidates.length };
}

export async function uploadApprovedPurchase(bytes, { get, put }) {
  const summary = verifyApprovedPurchase(bytes);
  const receipt = await get(`nba-v1-preview/objects/${receiptHash}`, { access: 'private', useCache: false });
  if (!receipt || receipt.statusCode !== 200 || !receipt.stream || !receipt.blob?.url
    || new URL(receipt.blob.url).hostname !== 'jq6ofpuxthrkoxx0.private.blob.vercel-storage.com') {
    throw new Error('APPROVED_REPORT_STORE_MISMATCH');
  }
  const receiptChunks = [];
  let receiptSize = 0;
  for await (const chunk of receipt.stream) {
    receiptSize += chunk.length;
    if (receiptSize > 169341) throw new Error('APPROVED_REPORT_STORE_MISMATCH');
    receiptChunks.push(Buffer.from(chunk));
  }
  if (receiptSize !== 169341 || hash(Buffer.concat(receiptChunks)) !== receiptHash) throw new Error('APPROVED_REPORT_STORE_MISMATCH');
  async function readback() {
    const result = await get(objectPath, { access: 'private', useCache: false });
    if (!result) return false;
    if (result.statusCode !== 200 || !result.stream) throw new Error('APPROVED_REPORT_READBACK_FAILED');
    const chunks = [];
    let size = 0;
    for await (const chunk of result.stream) {
      size += chunk.length;
      if (size > summary.size) throw new Error('APPROVED_REPORT_READBACK_MISMATCH');
      chunks.push(Buffer.from(chunk));
    }
    if (size !== summary.size || !Buffer.concat(chunks).equals(Buffer.from(bytes))) throw new Error('APPROVED_REPORT_READBACK_MISMATCH');
    return true;
  }
  let uploaded = false;
  if (!await readback()) {
    try {
      const result = await put(objectPath, bytes, { access: 'private', addRandomSuffix: false, allowOverwrite: false, multipart: true });
      if (result.pathname !== objectPath || new URL(result.url).hostname !== 'jq6ofpuxthrkoxx0.private.blob.vercel-storage.com') {
        throw new Error('APPROVED_REPORT_STORE_MISMATCH');
      }
      uploaded = true;
    } catch {
      if (!await readback()) throw new Error('APPROVED_REPORT_WRITE_UNCERTAIN');
    }
  }
  if (!await readback()) throw new Error('APPROVED_REPORT_READBACK_FAILED');
  return { status: 'PRIVATE_HISTORICAL_REPORT_VERIFIED', ...summary, objectPath, uploaded, paidRequests: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 3 || process.argv.length === 3 && process.argv[2] !== '--prompt-blob') throw new Error('UNEXPECTED_ARGUMENTS');
    const token = process.argv[2] === '--prompt-blob'
      ? await (await import('./local-operator-secret.mjs')).promptOperatorSecret() : process.env.BLOB_READ_WRITE_TOKEN;
    if (!token || /^\[(SENSITIVE|REDACTED)\]$/i.test(token)) throw new Error('PRIVATE_BLOB_CREDENTIAL_UNAVAILABLE');
    const blob = await import('@vercel/blob');
    console.log(JSON.stringify(await uploadApprovedPurchase(readFileSync(file), {
      get: (name, options) => blob.get(name, { ...options, token }),
      put: (name, bytes, options) => blob.put(name, bytes, { ...options, token }),
    })));
  } catch (error) {
    console.error(JSON.stringify({ status: 'BLOCKED', code: error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'PRIVATE_HISTORY_UPLOAD_FAILED' }));
    process.exitCode = 1;
  }
}