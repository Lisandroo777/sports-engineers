import { NextResponse } from 'next/server';
import { readSharedNBAAcquisitionAuthority } from '../../../../../lib/odds/autoRefreshLedger';
import { savedResearchOperatorAuthorized } from '../../../../../lib/nba/savedResearchAccess';
import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  if (!savedResearchOperatorAuthorized(request) && !await readNBAOperatorSession(request)) {
    return NextResponse.json({ error: 'Research operator access required.' }, { status: 403, headers });
  }
  const challenge = new URL(request.url).searchParams.get('challenge');
  if (!challenge || !/^[a-f0-9]{64}$/.test(challenge)) {
    return NextResponse.json({ error: 'A fresh 64-character hexadecimal challenge is required.' }, { status: 400, headers });
  }
  try {
    return NextResponse.json({ ...await readSharedNBAAcquisitionAuthority(), challenge,
      environment: process.env.VERCEL_ENV ?? 'local', deploymentId: process.env.VERCEL_DEPLOYMENT_ID ?? null }, { headers });
  } catch {
    return NextResponse.json({ error: 'Shared acquisition authority unavailable.', paidDispatchAuthorized: false }, { status: 503, headers });
  }
}