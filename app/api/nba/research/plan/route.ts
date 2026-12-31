import { NextResponse } from 'next/server';
import { getNBASchedule, type NBAScheduleStatus } from '../../../../../lib/nba/schedule';
import { getOddsEventsForSport, withCachedOddsOnly } from '../../../../../lib/odds/client';
import { loadNBAResearchEvents, loadNBAResearchReceipt, nbaResearchMarketCoverage } from '../../../../../lib/nba/prediction/researchReceipt';
import { bindNBAScheduleToOddsEvents, diagnoseNBAUnmatchedEvent, nbaFullSlatePlanToken } from '../../../../../lib/nba/prediction/researchPreflight';
import { getOddsRefreshLimits, readOddsSpendAllowance } from '../../../../../lib/odds/autoRefreshLedger';
import { isValidSlateDate } from '../../../../../lib/dateModel';
import { isPaidResearchRequestAuthorized } from '../../../../../lib/odds/paidAuthorization';
import { isNBAFullSlateMarketScope, NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_FULL_SLATE_MARKETS,
  NBA_FULL_SLATE_MAX_INPUT_GAMES } from '../../../../../lib/nba/fullSlateScope';
import { getResearchFailureDiagnostic, withResearchStage } from '../../../../../lib/reliability/researchFailure';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  let body: { date?: unknown; selectedGameIds?: unknown; marketIds?: unknown };
  try { body = await request.json() as typeof body; }
  catch { return NextResponse.json({ error: 'Invalid request.' }, { status: 400 }); }
  const date = body.date;
  if (typeof date !== 'string' || !isValidSlateDate(date)) return NextResponse.json({ error: 'A valid NBA slate date is required.' }, { status: 400 });
  const markets = body.marketIds === undefined ? [...NBA_FULL_SLATE_MARKETS] : body.marketIds;
  if (!isNBAFullSlateMarketScope(markets as string[])) {
    return NextResponse.json({ error: 'Exact unique supported NBA market IDs are required.' }, { status: 400 });
  }
  const selectedMarkets = markets as string[];
  const selected = body.selectedGameIds;
  if (selected !== undefined && (!Array.isArray(selected) || selected.length === 0 || selected.length > NBA_FULL_SLATE_MAX_INPUT_GAMES
    || new Set(selected).size !== selected.length || !selected.every(id => typeof id === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(id)))) {
    return NextResponse.json({ error: 'Exact unique selected game IDs are required.' }, { status: 400 });
  }

  try {
    const result = await withCachedOddsOnly(async () => {
      let statuses = new Map<string, NBAScheduleStatus>();
      const [schedule, eventList] = await Promise.all([
        getNBASchedule(date, undefined, value => { statuses = value; }),
        getOddsEventsForSport('basketball_nba').then(events => ({ events, source: 'ODDS_EVENTS' as const }))
          .catch(async () => ({ events: await loadNBAResearchEvents(date), source: 'RETAINED_EVENTS' as const })),
      ]);
      const providerEvents = eventList.events;
      const candidates = schedule.filter(game => !game.completed && statuses.get(game.id) !== 'NOT_SCHEDULED'
        && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > Date.now()));
      const eligibleGames = candidates.filter(game => statuses.get(game.id) === 'SCHEDULED' && Number.isFinite(Date.parse(game.gameTime)));
      const unknownGames = candidates.filter(game => !eligibleGames.includes(game)
        && (selected === undefined || (selected as string[]).includes(game.id)));
      const games = selected === undefined ? eligibleGames : eligibleGames.filter(game => (selected as string[]).includes(game.id));
      if (Array.isArray(selected) && games.length + unknownGames.length !== selected.length) throw new Error('Selected game is missing or no longer eligible.');
      const binding = bindNBAScheduleToOddsEvents(games, providerEvents, date);
      const costGames = await Promise.all(binding.matched.map(async ({ game, event }) => {
        const receipt = await withResearchStage('nba-receipt-read', () => loadNBAResearchReceipt(event.id));
        const coverage = nbaResearchMarketCoverage(receipt,
          { id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam },
          selectedMarkets);
        const refreshMarkets = coverage.filter(row => row.needsRefresh).map(row => row.id);
        return { gameId: game.id, eventId: event.id, matchup: `${event.awayTeam} at ${event.homeTeam}`,
          commenceTime: event.commenceTime, markets: coverage.map(row => ({ id: row.id, state: row.state, needsRefresh: row.needsRefresh })),
          refreshMarkets, estimatedCredits: refreshMarkets.length * 2 };
      }));
      const estimatedCredits = costGames.reduce((sum, game) => sum + game.estimatedCredits, 0);
      const estimatedRequests = costGames.filter(game => game.refreshMarkets.length > 0).length;
      const requestsPerMinute = getOddsRefreshLimits('nba').requestsPerMinute;
      const batches = Math.ceil(estimatedRequests / requestsPerMinute);
      const unmatched = binding.unmatched.map(game => ({ gameId: game.id,
        matchup: `${game.awayTeam.displayName} at ${game.homeTeam.displayName}`,
        reason: diagnoseNBAUnmatchedEvent(game, games, providerEvents, date) }));
      const budget = estimatedCredits > 0 ? await readOddsSpendAllowance('nba').catch(() => null) : null;
      const unverifiedGames = unknownGames.map(game => ({ gameId: game.id, matchup: `${game.awayTeam.displayName} at ${game.homeTeam.displayName}` }));
      const isolatableMismatchIds = new Set(unmatched
        .filter(game => game.reason === 'START_TIME_OR_DATE_MISMATCH')
        .map(game => game.gameId));
      const partialExcludedGames = unmatched
        .filter(game => isolatableMismatchIds.has(game.gameId))
        .map(game => ({ gameId: game.gameId, matchup: game.matchup,
          reason: 'START_TIME_OR_DATE_MISMATCH' as const }));
      const isolatedBlockReason = unverifiedGames.length ? 'GAME_STATUS_UNVERIFIED'
        : unmatched.length ? 'UNMATCHED_EVENTS'
          : !costGames.length ? 'NO_GAMES'
            : !games.length ? 'NO_GAMES'
              : games.length > NBA_FULL_SLATE_MAX_INPUT_GAMES ? 'RUN_BOUND'
            : estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP ? 'PLAN_CAP'
              : estimatedCredits > 0 && process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true' ? 'PAID_RESEARCH_DISABLED'
                  : estimatedCredits > 0 && budget == null ? 'BUDGET_UNKNOWN'
                    : budget && estimatedCredits > budget.dailyAvailable ? 'DAILY_CAP'
                      : budget && (budget.providerAvailable == null || estimatedCredits > budget.providerAvailable) ? 'PROVIDER_RESERVE'
                        : estimatedCredits > 0 && !isPaidResearchRequestAuthorized(request) ? 'PAID_RESEARCH_UNAUTHORIZED' : null;
      const complete = isolatedBlockReason == null && costGames.length > 0;
      const plan = { date, estimatedCredits, markets: selectedMarkets, games: costGames.map(game => ({ gameId: game.gameId,
        eventId: game.eventId, refreshMarkets: game.refreshMarkets })) };
      return { ...plan, planToken: nbaFullSlatePlanToken(plan), markets: selectedMarkets, regions: ['us','us2'], scheduledGames: games.length + unverifiedGames.length,
        matchedGames: costGames.length, estimatedRequests, batches, requestsPerMinute, maxCredits: estimatedCredits,
        maxGames: costGames.length, maxPaidRequests: estimatedRequests,
        unmatched, unverifiedGames, eventSource: eventList.source,
        estimateCoversRequestedScope: unmatched.length === 0 && unverifiedGames.length === 0,
        partialCoverage: partialExcludedGames.length > 0,
        excludedUnmatchedGames: partialExcludedGames,
        games: costGames, complete, blockReason: isolatedBlockReason, budget, requiresConfirmation: estimatedCredits > 0 };
    });
    return NextResponse.json(result, { headers: { 'cache-control': 'private, no-store' } });
  } catch (error) {
    const diagnostic = getResearchFailureDiagnostic(error);
    console.error('[nba] full-slate preflight failed', diagnostic);
    const receiptUnavailable = diagnostic.stage === 'nba-receipt-read';
    return NextResponse.json({ error: receiptUnavailable
      ? 'Purchased research storage could not be verified. No paid odds request was made.'
      : 'Full-slate preflight unavailable. No paid odds request was made.',
    code: receiptUnavailable ? 'NBA_RESEARCH_RECEIPT_UNAVAILABLE' : 'NBA_RESEARCH_PREFLIGHT_UNAVAILABLE' }, { status: 503,
      headers: { 'cache-control': 'private, no-store' } });
  }
}
