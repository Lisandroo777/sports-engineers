import { nbaCronAuthorized } from '../../../../../lib/nba/prospectiveLedger/cronSecurity';
import { runFreeNBAHistoryUpdate, type FreeHistoryState } from '../../../../../lib/nba/historyUpdate';
import { createHistoryUpdateStore } from '../../../../../lib/nba/historyUpdateStore';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 240;
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  if (!nbaCronAuthorized(request.headers.get('authorization'))) return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  if (process.env.NBA_FREE_HISTORY_UPDATES_ENABLED !== 'true')
    return Response.json({ status: 'DISABLED', paidRequests: 0, sourceRequests: 0 }, { status: 409, headers });
  if (new URL(request.url).search) return Response.json({ error: 'Parameters are not accepted.' }, { status: 400, headers });
  try {
    const result = await runFreeNBAHistoryUpdate({ store: createHistoryUpdateStore<FreeHistoryState>() });
    return Response.json(result, { status: result.status === 'SEED_REQUIRED' ? 409 : 200, headers });
  } catch {
    return Response.json({ error: 'Free NBA history update failed; inspect retained state before retrying.', paidRequests: 0 },
      { status: 503, headers });
  }
}