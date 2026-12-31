import { NextResponse } from 'next/server';
import { isLedgerReadAuthorized } from '../../../../lib/nfl/predictionLedger/security';
import { getNBAProspectiveValidationReport, settleNBAProspectivePredictions } from '../../../../lib/nba/prospectiveLedger/service';
import { processNBAProspectiveStatisticalOutcomes } from '../../../../lib/nba/prospectiveLedger/coordinatorIntegration';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  if (!isLedgerReadAuthorized(request.headers.get('cookie'))) return NextResponse.json({ error: 'Access denied.' }, { status: 401 });
  try {
    return NextResponse.json({ report: await getNBAProspectiveValidationReport() }, { headers: { 'cache-control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'NBA prospective validation storage is unavailable.' }, { status: 503 });
  }
}

export async function POST(request: Request) {
  if (!isLedgerReadAuthorized(request.headers.get('cookie'))) return NextResponse.json({ error: 'Access denied.' }, { status: 401 });
  let body: { action?: string };
  try { body = await request.json() as typeof body; } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  if (body.action !== 'settle') return NextResponse.json({ error: 'Only the settlement status action is supported here.' }, { status: 400 });
  try {
    const grading = await settleNBAProspectivePredictions();
    const outcomes = await processNBAProspectiveStatisticalOutcomes();
    return NextResponse.json({ grading, outcomes, report: await getNBAProspectiveValidationReport() }, { headers: { 'cache-control': 'private, no-store' } });
  } catch {
    return NextResponse.json({ error: 'NBA prospective settlement is unavailable.' }, { status: 503 });
  }
}