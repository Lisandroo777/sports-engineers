import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = `${root}reports/nba-v2/next-live-odds-plan-2026-11-01.json`;
const previous = JSON.parse(readFileSync(`${root}reports/nba-v2/live-pilot-plan-2026-11-01.json`, 'utf8'));
const markets = ['player_points', 'player_rebounds', 'player_assists'];
const teamKey = value => value.replace(/^LA /, 'Los Angeles ').toLowerCase().replace(/[^a-z]/g, '');
if (!process.argv.includes('--runtime')) {
  try {
    execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', [
      'env', 'run', '--environment', 'production', '--project', previous.project.id,
      '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url), '--runtime',
    ], { cwd: root, timeout: 90000, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
    console.log(readFileSync(output, 'utf8'));
  } catch {
    console.error('FREE_DISCOVERY_FAILED: no paid endpoint was authorized; inspect local plan status if present.');
    process.exitCode = 1;
  }
} else {
  const transport = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const allowed = (url.origin === 'https://api.the-odds-api.com'
      && url.pathname === '/v4/sports/basketball_nba/events')
      || (url.origin === 'https://site.api.espn.com'
        && url.pathname === '/apis/site/v2/sports/basketball/nba/scoreboard');
    if (!allowed || ++requests > 4) throw new Error('FREE_DISCOVERY_SCOPE_DENIED');
    return transport(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(20000) });
  };
  const report = { status: 'DISCOVERY_STARTED_NO_PAID_AUTHORITY', observedAt: new Date().toISOString(),
    project: previous.project, approvalToken: null, paidRequests: 0, creditsSpent: 0, games: [] };
  try {
    const now = Date.now();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
    const tomorrow = new Date(`${date}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const dates = [date, tomorrow.toISOString().slice(0, 10)];
    const eventsURL = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
    if (!process.env.THE_ODDS_API_KEY?.trim()) throw new Error('ODDS_KEY_UNAVAILABLE');
    eventsURL.searchParams.set('apiKey', process.env.THE_ODDS_API_KEY.trim());
    const response = await fetch(eventsURL);
    if (!response.ok) throw new Error(`FREE_EVENTS_HTTP_${response.status}`);
    const lastCost = response.headers.get('x-requests-last');
    if (lastCost !== '0') throw new Error('FREE_EVENTS_ZERO_COST_NOT_CONFIRMED');
    const providerEvents = await response.json();
    report.providerObservation = { endpoint: 'GET /v4/sports/basketball_nba/events',
      lastCost: 0, remaining: response.headers.get('x-requests-remaining'),
      used: response.headers.get('x-requests-used') };
    const schedules = [];
    for (const slateDate of dates) {
      const scheduleResponse = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${slateDate.replaceAll('-', '')}`);
      if (!scheduleResponse.ok) throw new Error(`ESPN_HTTP_${scheduleResponse.status}`);
      const schedule = await scheduleResponse.json();
      for (const event of schedule.events ?? []) {
        const competition = event.competitions?.[0];
        const home = competition?.competitors?.find(team => team.homeAway === 'home')?.team?.displayName;
        const away = competition?.competitors?.find(team => team.homeAway === 'away')?.team?.displayName;
        if (event.status?.type?.state !== 'pre' || Date.parse(event.date) <= now) continue;
        const provider = providerEvents.filter(row => home && away && teamKey(row.home_team) === teamKey(home) && teamKey(row.away_team) === teamKey(away)
          && Math.abs(Date.parse(row.commence_time) - Date.parse(event.date)) <= 900000);
        schedules.push({ slateDate, gameId: event.id, matchup: `${away} at ${home}`,
          scheduledTipoffUTC: event.date, eventId: provider.length === 1 ? provider[0].id : null,
          providerTipoffUTC: provider.length === 1 ? provider[0].commence_time : null });
      }
    }
    schedules.sort((first, second) => Date.parse(first.scheduledTipoffUTC) - Date.parse(second.scheduledTipoffUTC));
    report.upcomingGames = schedules;
    const firstDate = schedules.find(game => game.eventId)?.slateDate;
    report.games = schedules.filter(game => game.slateDate === firstDate && game.eventId).slice(0, 2);
    report.slateDate = firstDate ?? null;
    report.slateTimezone = 'America/New_York';
    report.markets = markets;
    report.regions = ['us', 'us2'];
    report.oddsFormat = 'american';
    report.requests = report.games.map(game => ({ method: 'GET',
      endpoint: `/v4/sports/basketball_nba/events/${game.eventId}/odds`,
      query: { markets: report.markets.join(','), regions: 'us,us2', oddsFormat: 'american' },
      maximumCredits: report.markets.length * report.regions.length }));
    report.strictMaximumCredits = report.requests.reduce((total, request) => total + request.maximumCredits, 0);
    report.maximumPaidRequests = report.requests.length;
    report.retries = 0;
    report.recurringRefresh = false;
    report.expiresAt = report.games.length ? new Date(Math.min(...report.games.map(game => Date.parse(game.scheduledTipoffUTC)))).toISOString() : null;
    report.requiresFreshPreflightAtApproval = true;
    report.minimumProviderReserve = 2000;
    report.dailyCreditLimit = 300;
    report.marketAvailability = 'NOT_QUERIED_NO_PAID_DISCOVERY';
    report.status = report.games.length === 2 ? 'PROPOSED_NOT_APPROVED_NOT_EXECUTED' : 'BLOCKED_FEWER_THAN_TWO_MATCHED_UPCOMING_GAMES';
  } catch (error) {
    report.status = 'BLOCKED_FREE_DISCOVERY_FAILED';
    report.error = error instanceof Error && /^[A-Z_0-9]+$/.test(error.message) ? error.message : 'FREE_DISCOVERY_TRANSPORT_FAILED';
    process.exitCode = 1;
  }
  report.freeRequests = requests;
  writeFileSync(output, JSON.stringify(report, null, 2));
}