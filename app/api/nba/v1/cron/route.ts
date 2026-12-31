import { nbaCronAuthorized } from '../../../../../lib/nba/prospectiveLedger/cronSecurity';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  if (!nbaCronAuthorized(request.headers.get('authorization'))) {
    return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  }
  if (process.env.NBA_V1_CRON_ENABLED !== 'true') {
    return Response.json({ status: 'DISABLED' }, { status: 409, headers });
  }
  if (new URL(request.url).search) {
    return Response.json({ error: 'Parameters are not accepted.' }, { status: 400, headers });
  }
  return Response.json({ status: 'NOT_CONFIGURED' }, { status: 503, headers });
}