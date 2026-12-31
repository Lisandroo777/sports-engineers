import { NextResponse } from 'next/server';
import { runNBAFinderDeepSearch, type NBAFinderSummary } from '../../../../../lib/finder/nbaEngine';
import { resolveSlateDate } from '../../../../../lib/dateModel';
import { withAutomaticOddsRefresh } from '../../../../../lib/odds/client';
import { withPaidResearchAuthorization } from '../../../../../lib/odds/paidAuthorization';

export const revalidate = 0;

const CACHE_TTL_MS = 15 * 60 * 1000;
const cacheByDate = new Map<string, { expires: number; data: NBAFinderSummary }>();
const inFlightByDate = new Map<string, Promise<NBAFinderSummary>>();

export async function GET(request: Request) {
  return withPaidResearchAuthorization(request, () => search(request));
}

async function search(request: Request) {
  const params = new URL(request.url).searchParams;
  const slateDate = resolveSlateDate(params.get('date'));

  const toPositiveInt = (raw: string | null) => {
    const n = Number(raw);
    return raw != null && Number.isInteger(n) && n > 0 ? n : undefined;
  };
  const validationMaxGames = toPositiveInt(params.get('validationMaxGames'));
  const validationMaxCredits = toPositiveInt(params.get('validationMaxCredits'));
  const validationGameId = params.get('validationGameId');
  const preflight = params.get('preflight') === '1';

  if (validationGameId != null && (!/^[A-Za-z0-9_-]{1,80}$/.test(validationGameId)
    || validationMaxCredits == null || validationMaxCredits > 70 || validationMaxGames != null && validationMaxGames !== 1)) {
    return NextResponse.json({ error: 'Invalid single-game NBA validation scope.' }, { status: 400 });
  }

  if (validationMaxGames != null || validationMaxCredits != null || validationGameId != null || preflight) {
    try {
      const data = await withAutomaticOddsRefresh(() => runNBAFinderDeepSearch(slateDate, { validationMaxGames: validationGameId ? 1 : validationMaxGames,
        validationMaxCredits, ...(validationGameId ? { validationGameIds: [validationGameId] } : {}), preflight }), 'nba');
      return NextResponse.json({ data, cached: false, validationMode: true });
    } catch {
      return NextResponse.json({ error: 'Data unavailable.' }, { status: 502 });
    }
  }

  try {
    const cached = cacheByDate.get(slateDate);
    if (cached && cached.expires > Date.now()) {
      return NextResponse.json({ data: cached.data, cached: true });
    }
    let pending = inFlightByDate.get(slateDate);
    if (!pending) {
      pending = withAutomaticOddsRefresh(() => runNBAFinderDeepSearch(slateDate), 'nba')
        .then((data) => {
          cacheByDate.set(slateDate, { expires: Date.now() + CACHE_TTL_MS, data });
          return data;
        })
        .finally(() => { inFlightByDate.delete(slateDate); });
      inFlightByDate.set(slateDate, pending);
    }
    const data = await pending;
    return NextResponse.json({ data, cached: false });
  } catch {
    return NextResponse.json({ error: 'Data unavailable.' }, { status: 502 });
  }
}
