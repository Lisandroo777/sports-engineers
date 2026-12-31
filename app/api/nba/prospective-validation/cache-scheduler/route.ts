import { getNBASchedule } from '../../../../../lib/nba/schedule';
import { captureCachedNBAProspectiveGame } from '../../../../../lib/nba/prospectiveLedger/capture';
import { cacheOnlySchedulerAuthorized } from '../../../../../lib/nba/prospectiveLedger/cacheOnlySchedulerAuth';
import { runCacheOnlyNBASchedulerTick } from '../../../../../lib/nba/prospectiveLedger/cacheOnlyScheduler';
import { cacheOnlySchedulerStore } from '../../../../../lib/nba/prospectiveLedger/cacheOnlySchedulerStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export async function POST(request: Request) {
  if (!cacheOnlySchedulerAuthorized(request.headers.get('authorization'))) {
    return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  }
  if (process.env.NBA_CACHE_ONLY_COLLECTION_ENABLED !== 'true') {
    return Response.json({ status: 'DISABLED', paidRequests: 0 }, { status: 409, headers });
  }
  let date: unknown;
  try { date = (await request.json() as { date?: unknown }).date; }
  catch { return Response.json({ error: 'Invalid request.' }, { status: 400, headers }); }
  if (typeof date !== 'string') return Response.json({ error: 'Exact NBA slate date required.' }, { status: 400, headers });
  const result = await runCacheOnlyNBASchedulerTick(date, { enabled: true, now: () => new Date(),
    schedule: getNBASchedule, captureCachedNBAProspectiveGame: (input, overrides) => captureCachedNBAProspectiveGame(input, {
      ...overrides, schedule: requestedDate => requestedDate === input.date ? overrides.schedule(requestedDate) : Promise.resolve([]),
    }), store: cacheOnlySchedulerStore });
  return Response.json({ ...result, forward: result.forward ?? { status: 'NOT_CONFIGURED',
    counts: { considered: 0, captured: 0, missingEvidence: 0 } }, paidRequests: 0, publishable: false }, {
    status: result.status === 'INVALID_DATE' ? 400 : ['STORE_ERROR', 'SCHEDULE_ERROR', 'OUTCOME_UNCONFIRMED', 'FORWARD_REVIEW_REQUIRED'].includes(result.status) ? 503 : 200,
    headers,
  });
}