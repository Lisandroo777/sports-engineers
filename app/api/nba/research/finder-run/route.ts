import { NextResponse } from 'next/server';
import { runNBAFinderDeepSearch } from '../../../../../lib/finder/nbaEngine';
import { savedResearchOperatorAuthorized } from '../../../../../lib/nba/savedResearchAccess';
import { loadNBAResearchReceipt, nbaResearchReceiptToProps } from '../../../../../lib/nba/prediction/researchReceipt';
import { nbaFinderCandidateToGeneric } from '../../../../../lib/ai/agent/tools';
import { buildResearchSessionFromCandidates } from '../../../../../lib/ai/agent/session';
import { buildNBAResearchPresentation } from '../../../../../lib/nba/prediction/gameLines/presentationBridge';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'cache-control': 'private, no-store' };
const lowThreshold = { label: 'LOW THRESHOLD', status: 'UNAVAILABLE_RULE_NOT_APPROVED', opportunities: [] };

export async function POST(request: Request) {
  if (!savedResearchOperatorAuthorized(request)) {
    return NextResponse.json({ error: 'NBA receipt-runner authorization required.', code: 'NBA_RECEIPT_RUN_UNAUTHORIZED' },
      { status: 403, headers });
  }
  if (process.env.PAID_RESEARCH_PRIVATE_DEPLOYMENT !== 'true') {
    return NextResponse.json({ error: 'Private NBA receipt execution is disabled.', code: 'NBA_RECEIPT_RUN_DISABLED' },
      { status: 503, headers });
  }
  let body: { date?: unknown; eventId?: unknown; selectedGameIds?: unknown };
  try { body = await request.json() as typeof body; } catch {
    return NextResponse.json({ error: 'Invalid receipt-runner request.' }, { status: 400, headers });
  }
  if (typeof body.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body.date)
    || typeof body.eventId !== 'string' || !/^[a-f0-9]{32}$/.test(body.eventId)
    || body.selectedGameIds !== undefined && (!Array.isArray(body.selectedGameIds)
      || body.selectedGameIds.some(id => typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)))) {
    return NextResponse.json({ error: 'Valid date, provider event ID and optional game IDs are required.' },
      { status: 400, headers });
  }
  const now = Date.now();
  const receipt = await loadNBAResearchReceipt(body.eventId).catch(() => null);
  if (!receipt) {
    return NextResponse.json({ error: 'Saved NBA receipt unavailable.', code: 'NBA_RECEIPT_NOT_FOUND' }, { status: 404, headers });
  }
  const data = receipt.data;
  if (data.id !== body.eventId || data.sport_key !== 'basketball_nba'
    || !Number.isFinite(Date.parse(data.commence_time)) || Date.parse(data.commence_time) <= now
    || !data.home_team || !data.away_team || data.home_team === data.away_team
    || receipt.regions.join(',') !== 'us,us2') {
    return NextResponse.json({ error: 'Saved NBA receipt identity or freshness invalid.', code: 'NBA_RECEIPT_INVALID' },
      { status: 422, headers });
  }
  const props = nbaResearchReceiptToProps(receipt,
    { id: data.id, tipoff: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team }, now);
  if (!props.length) {
    return NextResponse.json({ error: 'Saved NBA receipt has no fresh supported player props.', code: 'NBA_RECEIPT_NO_PROPS' },
      { status: 422, headers });
  }
  const summary = await runNBAFinderDeepSearch(body.date, {
    receiptProps: { events: [{ id: data.id, commenceTime: data.commence_time,
      homeTeam: data.home_team, awayTeam: data.away_team }], propsByEventId: { [data.id]: props },
    sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' },
    validationGameIds: Array.isArray(body.selectedGameIds) ? body.selectedGameIds as string[] : undefined,
  }).catch(() => null);
  if (!summary) {
    return NextResponse.json({ error: 'NBA receipt-backed Finder execution failed.', code: 'NBA_FINDER_RECEIPT_FAILED' },
      { status: 502, headers });
  }
  if (summary.nbaCandidates.some(candidate => candidate.nbaPrediction != null)) {
    return NextResponse.json({ error: 'Durable V1 prediction capture is unavailable; research was not published.',
      code: 'NBA_V1_DURABLE_CAPTURE_REQUIRED' }, { status: 503, headers });
  }
  const matchedCandidates = summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null);
  const generics = matchedCandidates.map(nbaFinderCandidateToGeneric);
  const session = buildResearchSessionFromCandidates({ sport: 'nba', date: body.date, queryIntent: 'Best NBA player props', candidates: generics,
    toolMeta: { gamesFound: summary.gamesAnalyzed, gamesScheduled: summary.gamesScheduled, propsFound: summary.propsAnalyzed,
      booksFound: summary.booksAnalyzed, candidatesFound: summary.nbaCandidates.length, cached: false,
      dataFreshnessSeconds: Math.max(0, Math.round((now - Date.parse(receipt.observedAt)) / 1000)), budgetLimited: false } });
  const presentation = buildNBAResearchPresentation(session, 'Best NBA player props', [], now);
  return NextResponse.json({ status: 'RESEARCH_ONLY_UNVALIDATED', sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT',
    paidRequests: 0, data: summary, presentation, lowThreshold,
    evidence: { receiptObservedAt: receipt.observedAt,
      supportedProps: props.length, markets: [...new Set(props.map(prop => prop.sourceMarketKey))].sort() } }, { headers });
}
