import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import NBAHistoricalReplay from '../../../components/NBAHistoricalReplay';
import { validateHistoricalReplay } from '../../../lib/nba/historicalReplayPresentation';
import { readNBAOperatorSession } from '../../../lib/nba/operatorSession';
import { HISTORICAL_PURCHASE_RUN_ID, readHistoricalPilotReport, readHistoricalPurchaseReport } from '../../../lib/nba/historicalReplayStore';
import { readV1ArchivedResearchReport } from '../../../lib/nba/prediction/v1ArchivedResearch';

export const dynamic = 'force-dynamic';

export default async function NBAHistoricalReplayPage({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  if (process.env.VERCEL_ENV) {
    const host = process.env.VERCEL_URL;
    if (process.env.VERCEL_ENV !== 'preview' || !host || !/^[a-z0-9.-]+\.vercel\.app$/.test(host)) notFound();
    const request = new Request(`https://${host}/research/nba-historical`, { headers: await headers() });
    if (!await readNBAOperatorSession(request)) notFound();
    const params = await searchParams;
    if (Object.keys(params).some(key => key !== 'runId') || (params.runId !== undefined
      && (typeof params.runId !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(params.runId)))) notFound();
    let report;
    try { report = params.runId === HISTORICAL_PURCHASE_RUN_ID ? await readHistoricalPurchaseReport()
      : typeof params.runId === 'string' ? await readV1ArchivedResearchReport(params.runId) : await readHistoricalPilotReport(); }
    catch { notFound(); }
    if (!report) notFound();
    return <NBAHistoricalReplay report={report} />;
  }
  const purchaseHash = process.env.NBA_HISTORICAL_PURCHASE_SHA256;
  if (purchaseHash && /^[a-f0-9]{64}$/.test(purchaseHash)) {
    const requestHeaders = await headers();
    if (process.env.NODE_ENV === 'production' || !/^127\.0\.0\.1(?::\d+)?$/.test(requestHeaders.get('host') ?? '')
      || requestHeaders.get('sec-fetch-site') === 'cross-site') notFound();
    const runId = process.env.NBA_HISTORICAL_PURCHASE_RUN_ID ?? HISTORICAL_PURCHASE_RUN_ID;
    const subdirectory = process.env.NBA_HISTORICAL_PURCHASE_SUBDIRECTORY ?? '';
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId)
      || subdirectory && !/^original-[A-Za-z0-9]+$/.test(subdirectory)) notFound();
    const file = join(homedir(), 'Library/Application Support/DeepSide/private-purchases', runId,
      subdirectory, `research-${purchaseHash}.json`);
    const bytes = await readFile(file);
    if (bytes.length > 32 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== purchaseHash) notFound();
    const report = validateHistoricalReplay(JSON.parse(bytes.toString('utf8')));
    if (report.runId !== runId) notFound();
    return <NBAHistoricalReplay report={report} />;
  }
  const file = process.env.NBA_HISTORICAL_REPLAY_FILE;
  const expected = process.env.NBA_HISTORICAL_REPLAY_SHA256;
  if (process.env.VERCEL_ENV || !file || !/^\/private\/tmp\/deepside-fc5b06e0-replay-[A-Za-z0-9]+\/historical-replay\.json$/.test(file)
    || !expected || !/^[a-f0-9]{64}$/.test(expected)) notFound();
  const bytes = await readFile(file);
  if (bytes.length > 32 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== expected) notFound();
  const report = validateHistoricalReplay(JSON.parse(bytes.toString('utf8')));
  return <NBAHistoricalReplay report={report} />;
}