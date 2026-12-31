import { NextResponse } from 'next/server';
import { collectionWorkerAuthorized } from '../../../../../lib/nba/prospectiveLedger/collectionApproval';
import { captureCachedNBAProspectiveGame } from '../../../../../lib/nba/prospectiveLedger/capture';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function POST(request: Request) {
  if (!collectionWorkerAuthorized(request.headers.get('authorization'))) return NextResponse.json({ error: 'Access denied.' }, { status: 401, headers: { 'cache-control': 'private, no-store' } });
  let body: { date?: string; gameId?: string };
  try { body = await request.json() as typeof body; } catch { return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 }); }
  if (!body.date || !/^\d{4}-\d{2}-\d{2}$/.test(body.date) || !body.gameId || !/^[A-Za-z0-9_-]{1,80}$/.test(body.gameId)) {
    return NextResponse.json({ error: 'Exact NBA slate date and game ID are required.' }, { status: 400 });
  }
  try {
    const summary = await captureCachedNBAProspectiveGame({ date: body.date, gameId: body.gameId });
    return NextResponse.json({ summary: { evaluated: summary.evaluated, captured: summary.captured,
      duplicates: summary.duplicates, rejected: summary.rejected, reasons: summary.reasons,
      publishable: false, paidRequests: 0 } }, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    return NextResponse.json({ error: message.includes('cutoff') || message.includes('scheduled') ? message : 'Cached NBA prospective capture is unavailable.' },
      { status: message.includes('cutoff') || message.includes('scheduled') ? 409 : 503 });
  }
}