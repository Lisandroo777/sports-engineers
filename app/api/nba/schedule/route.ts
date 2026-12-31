import { NextResponse } from 'next/server';
import { getNBASchedule } from '../../../../lib/nba/schedule';
import { isValidSlateDate } from '../../../../lib/dateModel';

export const revalidate = 300;

export async function GET(request: Request) {
  const date = new URL(request.url).searchParams.get('date');
  try {
    let statuses = new Map<string, string>();
    const data = await getNBASchedule(isValidSlateDate(date) ? date : undefined, undefined,
      value => { statuses = value; });
    return NextResponse.json({ data, statuses: Object.fromEntries(statuses) });
  } catch {
    return NextResponse.json({ error: 'Data unavailable.' }, { status: 502 });
  }
}
