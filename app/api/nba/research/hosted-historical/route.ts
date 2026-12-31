import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';
import { HISTORICAL_PURCHASE_RUN_ID, readHistoricalPurchaseReport } from '../../../../../lib/nba/historicalReplayStore';
import { readV1ArchivedResearchReport } from '../../../../../lib/nba/prediction/v1ArchivedResearch';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'cache-control': 'private, no-store', vary: 'Cookie, Origin' };

export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview' || !await readNBAOperatorSession(request)) {
    return Response.json({ status: 'UNAVAILABLE' }, { status: 403, headers });
  }
  const params = new URL(request.url).searchParams;
  if (params.getAll('runId').length !== 1 || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(params.get('runId') ?? '')
    || params.getAll('view').length !== 1 || params.get('view') !== 'metadata'
    || [...params.keys()].some(key => key !== 'runId' && key !== 'view')) {
    return Response.json({ status: 'NOT_FOUND' }, { status: 404, headers });
  }
  try {
    const report = params.get('runId') === HISTORICAL_PURCHASE_RUN_ID
      ? await readHistoricalPurchaseReport() : await readV1ArchivedResearchReport(params.get('runId')!);
    if (!report) return Response.json({ status: 'NOT_FOUND' }, { status: 404, headers });
    return Response.json({ status: 'COMPLETE', runId: report.runId, historical: true,
      validated: false, candidates: report.historicalCandidates.length }, { headers });
  } catch {
    return Response.json({ status: 'UNAVAILABLE' }, { status: 503, headers });
  }
}