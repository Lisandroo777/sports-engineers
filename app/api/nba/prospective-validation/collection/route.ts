import { isLedgerReadAuthorized } from '../../../../../lib/nfl/predictionLedger/security';
import { collectionWorkerAuthorized, getNBACollectionApproval } from '../../../../../lib/nba/prospectiveLedger/collectionApproval';
import { discoverNBACollection, nbaCollectionEnabled, runNBACollectionTick } from '../../../../../lib/nba/prospectiveLedger/collectionService';
import { collectionJobStore } from '../../../../../lib/nba/prospectiveLedger/collection';
import { withVerifiedServerPaidResearchAuthority } from '../../../../../lib/odds/paidAuthorization';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: Request) {
  if (!isLedgerReadAuthorized(request.headers.get('cookie'))) return Response.json({ error: 'Access denied.' }, { status: 401 });
  const jobs = await discoverNBACollection();
  return Response.json({ enabled: nbaCollectionEnabled(), approval: await getNBACollectionApproval(), dailyCollectionCap: 90,
    windowCreditCap: 2700, schedule: 'Every minute; one due game per tick; T-90 to T-70 start window.',
    maximumCreditsPerGame: 6, jobs: await Promise.all(jobs.map(async job => ({ ...job, result: await collectionJobStore.get(job.id) }))) },
  { headers: { 'cache-control': 'private, no-store' } });
}

export async function POST(request: Request) {
  if (!collectionWorkerAuthorized(request.headers.get('authorization'))) return Response.json({ error: 'Access denied.' }, { status: 401 });
  if (!nbaCollectionEnabled()) return Response.json({ status: 'DISABLED', paidRequests: 0 }, { status: 409 });
  const approval = await getNBACollectionApproval();
  if (approval.status !== 'ACTIVE') return Response.json({ status: approval.status, paidRequests: 0 }, { status: 409 });
  try { return Response.json(await withVerifiedServerPaidResearchAuthority(() => runNBACollectionTick()), { headers: { 'cache-control': 'private, no-store' } }); }
  catch { return Response.json({ error: 'Collection unavailable; inspect durable job status before retrying.' }, { status: 503 }); }
}