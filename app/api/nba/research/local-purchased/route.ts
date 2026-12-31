import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { validateHistoricalReplay } from '../../../../../lib/nba/historicalReplayPresentation';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const runId = '34c68ca4-6eb6-4592-923c-b901b6f75315';
const receiptHash = '941105e882aa5e7f41fe187723b81839d78d5d876774d538f2c0395edc448007';
const headers = { 'cache-control': 'private, no-store' };

export async function GET(request: Request) {
  const url = new URL(request.url);
  const host = request.headers.get('host') ?? '';
  if (process.env.VERCEL_ENV || process.env.NODE_ENV === 'production'
    || !/^127\.0\.0\.1(?::\d+)?$/.test(host) || request.headers.get('sec-fetch-site') === 'cross-site'
    || url.searchParams.getAll('runId').length !== 1 || [...url.searchParams.keys()].some(key => key !== 'runId')
    || url.searchParams.get('runId') !== runId) return Response.json({ status: 'NOT_FOUND' }, { status: 404, headers });
  const hash = process.env.NBA_HISTORICAL_PURCHASE_SHA256;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return Response.json({ status: 'NOT_FOUND' }, { status: 404, headers });
  try {
    const bytes = await readFile(join(homedir(), 'Library/Application Support/DeepSide/private-purchases', runId, `research-${hash}.json`));
    if (bytes.length > 32 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== hash) throw new Error('INVALID');
    const report = validateHistoricalReplay(JSON.parse(bytes.toString('utf8')));
    if (report.runId !== runId || report.receiptSha256 !== receiptHash || !report.historicalCandidates.length) throw new Error('INVALID');
    return Response.json({ status: 'COMPLETE', runId, historical: true, validated: false,
      candidates: report.historicalCandidates.length }, { headers });
  } catch {
    return Response.json({ status: 'NOT_FOUND' }, { status: 404, headers });
  }
}