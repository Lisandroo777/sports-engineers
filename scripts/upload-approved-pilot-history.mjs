import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const expected = 'c60967fb2cd634fee678d560cd7bf14728d0dc088b578c9ba6cd3a9be5656fe5';
const file = '/private/tmp/deepside-fc5b06e0-replay-Qf2sGD/historical-replay.json';
const objectPath = `nba-v1-preview/historical-replays/${expected}`;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyApprovedHistory(bytes) {
  if (bytes.length > 32 * 1024 * 1024 || hash(bytes) !== expected) throw new Error('APPROVED_ARTIFACT_HASH_MISMATCH');
  const report = JSON.parse(bytes.toString('utf8'));
  if (report.runId !== 'fc5b06e0-dc7a-41ce-b824-98891085ea61' || report.current !== false
    || report.prospectivePrediction !== false || report.status !== 'UNVALIDATED') throw new Error('APPROVED_ARTIFACT_SCOPE_MISMATCH');
  return { sha256: expected, size: bytes.length, candidates: report.historicalCandidates.length };
}

export async function uploadApprovedHistory(bytes, { get, put }) {
  const summary = verifyApprovedHistory(bytes);
  async function readback() {
    const result = await get(objectPath, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return false;
    const chunks = [];
    let size = 0;
    for await (const part of result.stream) {
      size += part.length;
      if (size > summary.size) throw new Error('APPROVED_ARTIFACT_READBACK_MISMATCH');
      chunks.push(Buffer.from(part));
    }
    if (!Buffer.concat(chunks).equals(bytes)) throw new Error('APPROVED_ARTIFACT_READBACK_MISMATCH');
    return true;
  }
  let uploaded = false;
  if (!await readback()) {
    try {
      await put(objectPath, bytes, { access: 'private', addRandomSuffix: false, allowOverwrite: false });
      uploaded = true;
    } catch {
      if (!await readback()) throw new Error('APPROVED_ARTIFACT_WRITE_UNCERTAIN');
    }
  }
  if (!await readback()) throw new Error('APPROVED_ARTIFACT_READBACK_UNAVAILABLE');
  return { status: 'PRIVATE_HISTORICAL_ARTIFACT_VERIFIED', ...summary, objectPath, uploaded,
    paidRequests: 0, redisWrites: 0, currentRecommendationWrites: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (!process.env.BLOB_READ_WRITE_TOKEN || /^\[(SENSITIVE|REDACTED)\]$/i.test(process.env.BLOB_READ_WRITE_TOKEN)) throw new Error('PRIVATE_BLOB_CREDENTIAL_UNAVAILABLE');
    const blob = await import('@vercel/blob');
    console.log(JSON.stringify(await uploadApprovedHistory(readFileSync(file), blob)));
  } catch (error) {
    console.error(JSON.stringify({ status: 'BLOCKED', code: /^[A-Z_]+$/.test(error.message) ? error.message : 'PRIVATE_HISTORY_UPLOAD_FAILED' }));
    process.exitCode = 1;
  }
}