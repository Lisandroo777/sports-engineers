import { createHash } from 'node:crypto';
import { kvEval, kvGetJson } from '../../../../../lib/storage/kv';
import { previewStoragePrefix } from '../../../../../lib/storage/previewNamespace';
import { writePersistentCache } from '../../../../../lib/odds/persistentCache';
import { recordProviderRemaining } from '../../../../../lib/odds/autoRefreshLedger';
import { getNBASchedule } from '../../../../../lib/nba/schedule';
import { issueNBAOperatorGrant } from '../../../../../lib/nba/operatorGrant';
import { nbaFullSlatePlanToken } from '../../../../../lib/nba/prediction/researchPreflight';
import { PREVIEW_POINTS_DATE, PREVIEW_POINTS_EVENT_ID, PREVIEW_POINTS_GAME_ID } from '../../../../../lib/nba/prediction/previewPointsScope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const isolated = () => process.env.VERCEL_ENV === 'preview'
  && previewStoragePrefix() === 'preview:deepside-nba-research-v1:';
const grantKey = `nba-preview-points-grant:v1:${PREVIEW_POINTS_EVENT_ID}`;

async function freeReadiness() {
  const apiKey = process.env.THE_ODDS_API_KEY?.trim();
  if (!apiKey || apiKey === '[SENSITIVE]') throw new Error('Provider credential unavailable.');
  const url = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
  url.searchParams.set('eventIds', PREVIEW_POINTS_EVENT_ID);
  url.searchParams.set('apiKey', apiKey);
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(12000) });
  if (!response.ok || response.headers.get('x-requests-last') !== '0') throw new Error('Free provider verification failed.');
  const remaining = response.headers.get('x-requests-remaining');
  if (!remaining || !/^\d+$/.test(remaining) || !Number.isSafeInteger(Number(remaining)) || Number(remaining) < 2002) {
    throw new Error('Provider reserve unverified.');
  }
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) throw new Error('Provider event unresolved.');
  const events = payload.filter(event => event.id === PREVIEW_POINTS_EVENT_ID);
  const games = (await getNBASchedule(PREVIEW_POINTS_DATE)).filter(game => game.id === PREVIEW_POINTS_GAME_ID);
  if (events.length !== 1 || games.length !== 1 || games[0].completed || games[0].phase !== 'REGULAR'
    || events[0].home_team !== 'Chicago Bulls' || events[0].away_team !== 'Philadelphia 76ers'
    || games[0].homeTeam.displayName !== 'Chicago Bulls' || games[0].awayTeam.displayName !== 'Philadelphia 76ers'
    || !Number.isFinite(Date.parse(events[0].commence_time)) || Date.parse(events[0].commence_time) <= Date.now()
    || Date.parse(games[0].gameTime) <= Date.now()
    || Math.abs(Date.parse(events[0].commence_time) - Date.parse(games[0].gameTime)) > 15 * 60000) throw new Error('Upcoming event unresolved.');
  const event = { id: events[0].id, commenceTime: events[0].commence_time,
    homeTeam: events[0].home_team, awayTeam: events[0].away_team };
  await recordProviderRemaining(remaining);
  await writePersistentCache(`nba:research-events:v1:${PREVIEW_POINTS_DATE}`, [event], Date.now() + 300000);
  const consumed = await kvEval<string | null>("return redis.call('GET', KEYS[1])",
    [`nba-preview-points-dispatch:v1:${PREVIEW_POINTS_EVENT_ID}`], []);
  return { credentialVerified: true, providerRemaining: Number(remaining), freeRequestCost: 0,
    event, espnGameId: games[0].id, espnTipoff: games[0].gameTime,
    timingMeaning: 'Research mapping only; no V1 timing equivalence asserted.',
    namespace: previewStoragePrefix(), paidRequests: 0, dispatchConsumed: consumed !== null };
}

export async function GET() {
  try {
    if (!isolated()) return Response.json({ error: 'Unavailable.' }, { status: 404, headers });
    return Response.json({ ...await freeReadiness(), grantAlreadyIssued: await kvGetJson(grantKey) !== null }, { headers });
  } catch { return Response.json({ error: 'Preview free readiness unavailable. No paid request was made.' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  try {
    if (!isolated()) return Response.json({ error: 'Unavailable.' }, { status: 404, headers });
    const supplied = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    const expected = process.env.NBA_PREVIEW_POINTS_ISSUER_SHA256;
    if (!supplied || !expected || createHash('sha256').update(supplied).digest('hex') !== expected
      || request.headers.get('origin') !== new URL(request.url).origin) return Response.json({ error: 'Grant issuance denied.' }, { status: 403, headers });
    if (await request.text() !== '{"purpose":"issue-one-run"}') return Response.json({ error: 'Exact issuance purpose required.' }, { status: 400, headers });
    const ready = await freeReadiness();
    if (ready.dispatchConsumed) return Response.json({ error: 'Dispatch already consumed.' }, { status: 409, headers });
    const markets = ['player_points'];
    const plan = { date: PREVIEW_POINTS_DATE, estimatedCredits: 2, markets,
      games: [{ gameId: PREVIEW_POINTS_GAME_ID, eventId: PREVIEW_POINTS_EVENT_ID, refreshMarkets: markets }] };
    const planToken = nbaFullSlatePlanToken(plan);
    const grant = issueNBAOperatorGrant({ date: PREVIEW_POINTS_DATE, gameId: PREVIEW_POINTS_GAME_ID,
      eventId: PREVIEW_POINTS_EVENT_ID, planToken, markets, refreshMarkets: markets, regions: ['us', 'us2'],
      maxCredits: 2, maxRequests: 1 }, process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '');
    if (await kvEval<string>("return redis.call('SET', KEYS[1], ARGV[1], 'NX') or ''", [grantKey], [JSON.stringify('ISSUED_NO_RETRY')]) !== 'OK') {
      return Response.json({ error: 'Grant already issued.' }, { status: 409, headers });
    }
    return Response.json({ grant, approval: { sport: 'nba', date: PREVIEW_POINTS_DATE, maxGames: 1, maxCredits: 2,
      selectedGameIds: [PREVIEW_POINTS_GAME_ID], marketIds: markets, eventId: PREVIEW_POINTS_EVENT_ID,
      refreshMarkets: markets, planToken }, expiresInSeconds: 60, paidRequests: 0 }, { headers });
  } catch { return Response.json({ error: 'Grant issuance unavailable; no automatic retry.' }, { status: 503, headers }); }
}