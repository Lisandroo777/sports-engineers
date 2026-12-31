import { nbaCronAuthorized } from '../../../../../lib/nba/prospectiveLedger/cronSecurity';
import { getNBACollectionApproval } from '../../../../../lib/nba/prospectiveLedger/collectionApproval';
import { nbaCollectionEnabled, runNBACollectionTick } from '../../../../../lib/nba/prospectiveLedger/collectionService';
import { withVerifiedServerPaidResearchAuthority } from '../../../../../lib/odds/paidAuthorization';
import { processNBAProspectiveStatisticalOutcomes } from '../../../../../lib/nba/prospectiveLedger/coordinatorIntegration';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const headers = { 'cache-control': 'private, no-store' };

export async function GET(request: Request) {
  if (!nbaCronAuthorized(request.headers.get('authorization'))) return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  let outcomes;
  try { outcomes = await processNBAProspectiveStatisticalOutcomes(); }
  catch { outcomes = { status: 'UNAVAILABLE' as const, scanned: 0, results: [] }; }
  if (!nbaCollectionEnabled()) return Response.json({ status: 'DISABLED', paidRequests: 0, outcomes }, { status: 409, headers });
  const approval = await getNBACollectionApproval();
  if (approval.status !== 'ACTIVE') return Response.json({ status: approval.status, paidRequests: 0 }, { status: 409, headers });
  try { return Response.json(await withVerifiedServerPaidResearchAuthority(() => runNBACollectionTick()), { headers }); }
  catch { return Response.json({ error: 'Collection unavailable; inspect durable job status before retrying.' }, { status: 503, headers }); }
}