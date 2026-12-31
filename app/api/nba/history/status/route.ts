import { nbaCronAuthorized } from '../../../../../lib/nba/prospectiveLedger/cronSecurity';
import { createHistoryUpdateStore } from '../../../../../lib/nba/historyUpdateStore';
import { validateFreeHistorySeed, type FreeHistoryState } from '../../../../../lib/nba/historyUpdate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  if (!nbaCronAuthorized(request.headers.get('authorization')))
    return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  try {
    const saved = await createHistoryUpdateStore<FreeHistoryState>().load();
    if (!saved) return Response.json({ status: 'SEED_REQUIRED', paidRequests: 0 }, { status: 409, headers });
    const state = validateFreeHistorySeed(saved.revision.payload);
    return Response.json({ status: 'READY', enabled: process.env.NBA_FREE_HISTORY_UPDATES_ENABLED === 'true',
      head: saved.head, watchPlayers: state.watch.length, processedGames: state.processedGames.length,
      pendingGames: state.pendingGames.length, lastRun: state.freeUpdate ?? null,
      heartbeatStale: !saved.head.lastSuccessAt || Date.now() - Date.parse(saved.head.lastSuccessAt) > 30 * 3600000,
      paidRequests: 0, publishable: false }, { headers });
  } catch { return Response.json({ error: 'Free NBA history status unavailable.' }, { status: 503, headers }); }
}