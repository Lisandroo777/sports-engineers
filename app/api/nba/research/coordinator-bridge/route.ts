import { receiveNBACoordinatorRequest, safeNBACoordinatorBridgeFailureCode } from '../../../../../lib/nba/coordinatorBridge';
import { POST as prepare } from '../preparation/route';
import { GET as status, POST as acquire } from '../hosted-acquisition/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  try {
    return await receiveNBACoordinatorRequest(request, { preparation: prepare, acquisition: acquire, status });
  } catch (error) {
    const code = safeNBACoordinatorBridgeFailureCode(error);
    console.error('[nba-coordinator-bridge] request rejected or unavailable', { code });
    return Response.json({ code },
      { status: 503, headers: { 'Cache-Control': 'private, no-store' } });
  }
}
