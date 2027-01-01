import { NextResponse } from 'next/server';
import { getNBASchedule } from '../../../../lib/nba/schedule';
import { isValidSlateDate, todaySlateDate } from '../../../../lib/dateModel';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: Request) {
  const requestedDate = new URL(request.url).searchParams.get('date');
  if (requestedDate !== null && !isValidSlateDate(requestedDate)) {
    return NextResponse.json({ error: 'INVALID_DATE' }, { status: 400,
      headers: { 'cache-control': 'private, no-store' } });
  }
  const date = requestedDate ?? todaySlateDate();
  try {
    let statuses = new Map<string, string>();
    const data = await getNBASchedule(date, undefined,
      value => { statuses = value; });
    return NextResponse.json({ date, fetchedAt: new Date().toISOString(), data, statuses: Object.fromEntries(statuses) },
      { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    console.error('[nba-schedule] request failed', error instanceof Error ? error.name : 'UNKNOWN');
    return NextResponse.json({ error: 'SCHEDULE_UNAVAILABLE' }, { status: 502,
      headers: { 'cache-control': 'private, no-store' } });
  }
}
