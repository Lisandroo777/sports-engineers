import { createHash } from 'node:crypto';

export const MAX_AGE_MS = 300000;
export const PRIMARY_MARKETS = ['player_points', 'player_rebounds', 'player_assists'];
export const cacheStorageKey = key => `odds-cache:${createHash('sha1').update(key).digest('hex')}`;
export const slateDate = now => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
  year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
export function freshTimestamp(value, now) {
  const timestamp = typeof value === 'number' ? value : Date.parse(value ?? '');
  return Number.isFinite(timestamp) && timestamp <= now && now - timestamp <= MAX_AGE_MS;
}
export function currentStorage(entry, key, now) {
  return entry?.key === key && freshTimestamp(entry.cachedAt, now)
    && Number.isFinite(entry.expiresAt) && entry.expiresAt > now;
}
export function currentReceiptQuotes(entry, key, expected, normalize, now) {
  if (!currentStorage(entry, key, now) || !freshTimestamp(entry.data?.observedAt, now)) return [];
  return normalize(entry.data, expected, undefined, now).filter(quote =>
    freshTimestamp(quote.observedAt, now) && freshTimestamp(quote.updatedAt, now));
}
export function createReadOnlyBoundary({ transport, storageOrigin, date, allowedKeys, network }) {
  const memo = new Map();
  let stopped = false;
  return async (input, init = {}) => {
    if (stopped) throw new Error('READ_ONLY_BOUNDARY_STOPPED');
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const method = (init.method ?? request.method).toUpperCase();
    const body = init.body ?? (input instanceof Request ? await input.clone().text() : null);
    let kind;
    let command;
    const clean = !url.username && !url.password && !url.hash;
    if (clean && url.origin === 'https://api.the-odds-api.com'
      && url.pathname === '/v4/sports/basketball_nba/events' && method === 'GET' && !body
      && [...url.searchParams.keys()].every(key => key === 'apiKey')
      && url.searchParams.getAll('apiKey').length === 1) kind = 'FREE_PROVIDER_EVENTS';
    if (clean && url.origin === 'https://site.api.espn.com'
      && url.pathname === '/apis/site/v2/sports/basketball/nba/scoreboard' && method === 'GET' && !body
      && url.searchParams.toString() === `dates=${date.replaceAll('-', '')}&limit=1000`) kind = 'FREE_ESPN_SCOREBOARD';
    if (clean && url.origin === storageOrigin && url.pathname === '/' && !url.search && method === 'POST') {
      try { command = JSON.parse(body); } catch { command = null; }
      const ledger = key => key === 'deepside:odds:auto:v2:account'
        || key === `deepside:odds:auto:v2:day:${new Date().toISOString().slice(0, 10)}`;
      if (Array.isArray(command)) {
        if (command.length === 2 && command[0] === 'GET' && allowedKeys.has(command[1])
          && (command[1] === 'odds-credit-status' || /^odds-cache:[a-f0-9]{40}$/.test(command[1]))) kind = 'KV_GET';
        if (command.length === 2 && command[0] === 'HGETALL' && ledger(command[1])) kind = 'KV_LEDGER_HGETALL';
        if (command.length === 3 && command[0] === 'HGET' && ledger(command[1])
          && ['remaining', 'pending', 'spent', 'observed'].includes(command[2])) kind = 'KV_LEDGER_HGET';
        if (command.length === 1 && command[0] === 'TIME') kind = 'KV_TIME';
      }
    }
    if (!kind) throw new Error('READ_ONLY_NETWORK_SCOPE_DENIED');
    const identity = command ? JSON.stringify(command) : kind;
    if (!memo.has(identity)) {
      if (network.length >= 1000) throw new Error('READ_ONLY_REQUEST_LIMIT');
      const row = { kind, observedAt: new Date().toISOString(), ...(command ? { command: command[0], key: command[1] ?? null } : {}) };
      network.push(row);
      memo.set(identity, (async () => {
        const response = await transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
        row.httpStatus = response.status;
        if (kind === 'FREE_PROVIDER_EVENTS') {
          row.headers = Object.fromEntries(['x-requests-last', 'x-requests-used', 'x-requests-remaining']
            .map(key => [key, response.headers.get(key)]));
          if (row.headers['x-requests-last'] !== '0') {
            stopped = true;
            throw new Error('FREE_PROVIDER_COST_NOT_EXACTLY_ZERO_STOP');
          }
        }
        if (!response.ok) throw new Error('READ_ONLY_HTTP_FAILURE');
        return response;
      })());
    }
    return (await memo.get(identity)).clone();
  };
}

export function proposePlan(games, now) {
  const ordered = games.filter(game => Date.parse(game.scheduledTipoffUTC) > now
    && Date.parse(game.providerTipoffUTC) > now).sort((left, right) =>
    Date.parse(left.scheduledTipoffUTC) - Date.parse(right.scheduledTipoffUTC)
    || Number(!['401909907', '401909908'].includes(left.gameId)) - Number(!['401909907', '401909908'].includes(right.gameId)));
  const selected = ordered.slice(0, 1);
  return { status: 'PROPOSED_NOT_APPROVED_NOT_EXECUTED', approval: false, execution: false,
    games: selected, markets: PRIMARY_MARKETS, regions: ['us', 'us2'], oddsFormat: 'american',
    explicitBookmakerSelector: null, maximumPaidRequests: 1, strictMaximumCredits: 6,
    expectedCredits: 6, costCondition: 'Three returned markets across two regions; actual charge depends on returned markets.',
    expiresAt: selected.length ? new Date(Math.min(now + 900000, Date.parse(selected[0].scheduledTipoffUTC),
      Date.parse(selected[0].providerTipoffUTC))).toISOString() : null,
    retries: 0, automaticRefresh: false, recurringRefresh: false, freshRecheckRequired: true,
    executionBlockers: ['SEPARATELY_APPROVED_ONE_GAME_ADAPTER_REQUIRED_CURRENT_RUNNER_HARDCODES_TWO_GAMES',
      'FRESH_RECHECK_AND_EXPLICIT_APPROVAL_REQUIRED', ...(selected.length ? [] : ['NO_MATCHED_PREGAME_GAME'])],
    optionalTwoGameProposal: { games: ordered.slice(0, 2), maximumPaidRequests: 2, strictMaximumCredits: 12,
      expectedCredits: 12, approval: false, execution: false, retries: 0, automaticRefresh: false } };
}