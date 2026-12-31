import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { cacheStorageKey, createReadOnlyBoundary, currentReceiptQuotes, currentStorage, freshTimestamp, PRIMARY_MARKETS,
  proposePlan, slateDate } from './nba-live-readiness-guard.mjs';
import { loadLocalExecutions, readTrustedJSON, summarizeBudget } from './nba-readiness-budget.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const projectId = 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX';
const oldPlanPath = 'reports/nba-v2/next-live-odds-plan-2026-11-01.json';
const resultPath = 'reports/nba-v2/next-live-research-result-2026-11-01.json';
const executionPath = 'reports/nba-v2/next-live-execution-2026-11-01.json';

export function matchSchedule(scoreboard, events, now) {
  const date = slateDate(now);
  const names = value => String(value).toLowerCase().replace(/^la /, 'los angeles ').replace(/[^a-z0-9]/g, '');
  return (scoreboard.events ?? []).map(game => {
    const competition = game.competitions?.[0];
    const home = competition?.competitors?.find(row => row.homeAway === 'home')?.team?.displayName;
    const away = competition?.competitors?.find(row => row.homeAway === 'away')?.team?.displayName;
    const tipoff = competition?.date ?? game.date;
    const state = competition?.status?.type?.state ?? game.status?.type?.state;
    const matches = events.filter(event => names(event.home_team) === names(home) && names(event.away_team) === names(away)
      && slateDate(event.commence_time) === date && Math.abs(Date.parse(event.commence_time) - Date.parse(tipoff)) <= 900000);
    const pregame = state === 'pre' && Date.parse(tipoff) > now && slateDate(tipoff) === date;
    const event = matches.length === 1 ? matches[0] : null;
    return { gameId: String(game.id), homeTeam: home, awayTeam: away, matchup: `${away} at ${home}`,
      scheduledTipoffUTC: tipoff, state, pregame, slateDate: date, matched: !!event,
      identityVerified: !!event && /^[a-f0-9]{32}$/.test(event.id), matchCount: matches.length,
      eventId: event?.id ?? null, providerTipoffUTC: event?.commence_time ?? null,
      tipoffOffsetMinutes: event ? (Date.parse(event.commence_time) - Date.parse(tipoff)) / 60000 : null };
  });
}

function safeJSON(value, secrets) {
  return JSON.parse(JSON.stringify(value, (key, entry) => {
    if (/^(apiKey|token|secret|authorization|password)$/i.test(key)) return '[REDACTED]';
    if (typeof entry !== 'string') return entry;
    let safe = entry.replace(/([?&]apiKey=)[^&\s"]+/gi, '$1[REDACTED]');
    for (const secret of secrets) safe = safe.replaceAll(secret, '[REDACTED]');
    return safe;
  }));
}

export function numericLedger(raw) {
  if (Array.isArray(raw) && (raw.length % 2 !== 0
    || new Set(raw.filter((_, index) => index % 2 === 0)).size !== raw.length / 2)) return { unknown: null };
  const object = Array.isArray(raw) ? Object.fromEntries(Array.from({ length: raw.length / 2 },
    (_, index) => [raw[index * 2], raw[index * 2 + 1]])) : raw ?? {};
  const keys = new Set(['remaining', 'pending', 'spent', 'actual', 'unknown', 'observed', 'rateWindow', 'rateCount']);
  return Object.fromEntries(Object.entries(object).filter(([key]) => keys.has(key)).map(([key, value]) =>
    [key, ['string', 'number'].includes(typeof value) && /^-?\d+(\.\d+)?$/.test(String(value)) ? value : null]));
}

async function historicalEvidence() {
  const books = new Set();
  const sources = [];
  for (const path of [resultPath, executionPath]) {
    try {
      const saved = JSON.parse(await readFile(`${root}${path}`, 'utf8'));
      const visit = value => {
        if (!value || typeof value !== 'object') return;
        if (typeof value.key === 'string' && Array.isArray(value.markets)) books.add(value.key);
        for (const [key, entry] of Object.entries(value)) {
          if (/^(book|bookKey|sportsbook|sportsbookKey|sportsbookName|bookmaker)$/i.test(key)
            && typeof entry === 'string') books.add(entry);
          if (typeof entry === 'object') visit(entry);
        }
      };
      visit(saved);
      sources.push({ path, historicalOnly: true });
    } catch { sources.push({ path, unavailable: true }); }
  }
  return { sources, observedBooks: [...books].sort(), promisedBooks: [], explicitBookmakerSelector: null,
    limitation: 'Historical saved picks/snapshots only; not a current availability promise.' };
}

export async function runRuntime(directory) {
  assert.match(directory, /^reports\/nba-v2\/live-readiness-\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9-]+$/);
  await mkdir(`${root}${directory}`, { recursive: false });
  const report = { status: 'STARTED_READ_ONLY', observedAt: new Date().toISOString(), projectId,
    paidRequests: 0, productionWrites: 0, retries: 0, automaticRefresh: false, approval: false,
    network: [], blockers: [], scope: 'All today America/New_York pregame ESPN/provider matched events; known acquisition-compatible caches only, not arbitrary unknown keys. No SCAN, discovery requests, odds requests, allowance EVAL, or old runner execution.' };
  const transport = globalThis.fetch;
  const secrets = Object.entries(process.env).filter(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD/i.test(key)
    && value?.length >= 8).map(([, value]) => value);
  const outputConsole = { log: console.log, warn: console.warn, error: console.error, info: console.info, debug: console.debug };
  for (const key of Object.keys(outputConsole)) console[key] = () => {};
  let loader;
  try {
    const source = process.env.KV_REST_API_URL?.trim() || process.env.KV_REST_API_TOKEN?.trim() ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
    const storage = new URL(process.env[`${source}_URL`]);
    const token = process.env[`${source}_TOKEN`];
    const apiKey = process.env.THE_ODDS_API_KEY || process.env.ODDS_API_KEY;
    assert.ok(storage.protocol === 'https:' && !storage.username && !storage.password && !storage.search
      && !storage.hash && storage.pathname === '/' && token && token !== '[SENSITIVE]' && apiKey && apiKey !== '[SENSITIVE]');
    process.env.NODE_ENV = 'production';
    process.env.OPENAI_API_KEY = '';
    for (const key of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH',
      'NBA_FULL_SLATE_PAID_RESEARCH', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT']) process.env[key] = 'false';
    const date = slateDate(Date.now());
    report.slateDate = date;
    const allowedKeys = new Set(['odds-credit-status']);
    globalThis.fetch = createReadOnlyBoundary({ transport, storageOrigin: storage.origin, date, allowedKeys, network: report.network });
    const redis = async command => {
      const response = await fetch(storage.origin, { method: 'POST', headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(command) });
      const payload = await response.json();
      if (payload.error) throw new Error('KV_READ_FAILED');
      return payload.result;
    };
    const exactCache = async key => {
      const storageKey = cacheStorageKey(key);
      allowedKeys.add(storageKey);
      const raw = await redis(['GET', storageKey]);
      return raw == null ? null : JSON.parse(raw);
    };
    loader = installLocalTypeScriptLoader();
    const { nbaResearchReceiptKey, normalizeNBAResearchReceipt, NBA_VERIFIED_RESEARCH_MARKETS } = await import('../lib/nba/prediction/researchReceipt.ts');
    const { nbaActivationCacheKey } = await import('../lib/nba/prediction/activationCache.ts');
    const { loadCachedNBAPlayerPropsWithReceipt } = await import('../lib/nba/prediction/cachedProps.ts');
    const providerURL = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
    providerURL.searchParams.set('apiKey', apiKey);
    const providerResponse = await fetch(providerURL);
    const events = await providerResponse.json();
    assert.ok(Array.isArray(events));
    const headers = report.network.find(row => row.kind === 'FREE_PROVIDER_EVENTS').headers;
    report.provider = { headers, eventCount: events.length,
      actualUsed: headers['x-requests-used'], remaining: headers['x-requests-remaining'],
      attribution: 'Provider-wide counters are separate from the user authorization budget; no global delta attributed to this authorization.' };
    const scoreboard = await (await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date.replaceAll('-', '')}&limit=1000`)).json();
    const now = Date.now();
    report.schedule = matchSchedule(scoreboard, events, now);
    const games = report.schedule.filter(game => game.pregame && game.identityVerified && Date.parse(game.providerTipoffUTC) > now);
    report.unmatchedProviderTodayPregame = events.filter(event => slateDate(event.commence_time) === date
      && Date.parse(event.commence_time) > now && !games.some(game => game.eventId === event.id)).map(event => ({
      eventId: event.id, homeTeam: event.home_team, awayTeam: event.away_team, providerTipoffUTC: event.commence_time }));
    report.games = [];
    const evidence = [];
    for (const game of games) {
      const base = `https://api.the-odds-api.com/v4/sports/basketball_nba/events/${game.eventId}`;
      const variants = new Map([
        ['RESEARCH_RECEIPT', nbaResearchReceiptKey(game.eventId)],
        ['ACTIVATION_US', nbaActivationCacheKey(game.eventId)],
        ['DISCOVERY_US', `${base}/markets?regions=us`],
        ['DISCOVERY_US_US2', `${base}/markets?regions=us%2Cus2`],
      ]);
      const quoteKey = (regions, markets) => {
        const url = new URL(`${base}/odds`);
        url.searchParams.set('regions', regions); url.searchParams.set('markets', markets.join(','));
        url.searchParams.set('oddsFormat', 'american'); return url.toString();
      };
      variants.set('PRIMARY_US', quoteKey('us', PRIMARY_MARKETS));
      variants.set('PRIMARY_US_US2', quoteKey('us,us2', PRIMARY_MARKETS));
      const entries = new Map();
      for (const [kind, key] of variants) entries.set(kind, await exactCache(key));
      for (const [kind, regions] of [['DISCOVERY_US', 'us'], ['DISCOVERY_US_US2', 'us,us2']]) {
        const discovery = entries.get(kind);
        const markets = [...new Set((discovery?.data?.bookmakers ?? []).flatMap(book => book.markets ?? []).map(market => market.key))]
          .filter(key => key.startsWith('player_') && NBA_VERIFIED_RESEARCH_MARKETS.includes(key));
        if (markets.length) {
          const label = `DISCOVERY_DEDUCED_${regions}`;
          const key = quoteKey(regions, markets);
          variants.set(label, key); entries.set(label, await exactCache(key));
        }
      }
      const checkedAt = Date.now();
      const expected = { id: game.eventId, tipoff: game.providerTipoffUTC, homeTeam: game.homeTeam, awayTeam: game.awayTeam };
      const raw = entries.get('RESEARCH_RECEIPT');
      const receipt = raw?.data;
      const rawMarkets = receipt ? [...new Set([...(receipt.requestedMarkets ?? []),
        ...Object.keys(receipt.marketObservedAt ?? {})])] : [];
      const receiptCurrent = currentStorage(raw, variants.get('RESEARCH_RECEIPT'), checkedAt)
        && freshTimestamp(receipt?.observedAt, checkedAt);
      const currentQuotes = currentReceiptQuotes(raw, variants.get('RESEARCH_RECEIPT'), expected, normalizeNBAResearchReceipt, checkedAt);
      const cached = await loadCachedNBAPlayerPropsWithReceipt(game.eventId, game.providerTipoffUTC, false, true);
      const chosenEntry = cached ? [...entries.values()].find(entry => entry?.key === cached.cacheKey) : null;
      const chosenData = chosenEntry?.data?.data ?? chosenEntry?.data;
      const helperIdentity = chosenData?.id === game.eventId && chosenData?.sport_key === 'basketball_nba'
        && chosenData?.home_team === game.homeTeam && chosenData?.away_team === game.awayTeam
        && Date.parse(chosenData?.commence_time) === Date.parse(game.providerTipoffUTC);
      const helperFresh = cached && helperIdentity && currentStorage(chosenEntry, cached.cacheKey, checkedAt)
        && freshTimestamp(cached.cachedAt, checkedAt) && (cached.cacheKey !== variants.get('RESEARCH_RECEIPT') || receiptCurrent);
      const props = helperFresh ? cached.props.filter(prop => freshTimestamp(prop.lastUpdate, checkedAt)) : [];
      const cache = [...variants].map(([kind, key]) => {
        const entry = entries.get(kind);
        const data = entry?.data?.data ?? entry?.data;
        const identityVerified = !!entry && entry.key === key && data?.id === game.eventId
          && data.home_team === game.homeTeam && data.away_team === game.awayTeam
          && data.sport_key === 'basketball_nba' && Date.parse(data.commence_time) === Date.parse(game.providerTipoffUTC);
        const books = data?.bookmakers ?? [];
        return { kind, storageKey: cacheStorageKey(key), present: !!entry, keyVerified: entry?.key === key,
          identityVerified, cachedAt: entry?.cachedAt ?? null, expiresAt: entry?.expiresAt ?? null,
          ageMs: entry ? checkedAt - entry.cachedAt : null, storageUnexpired: !!entry && entry.expiresAt > checkedAt,
          status: !entry ? 'CACHE_ABSENT' : !identityVerified && !kind.startsWith('DISCOVERY') ? 'IDENTITY_INVALID'
            : currentStorage(entry, key, checkedAt) ? 'STORAGE_CURRENT_NOT_PROOF_OF_MARKET_FRESHNESS' : 'CACHE_STALE',
          observedBookCount: books.length, observedBooks: books.map(book => book.key),
          observedMarketCount: new Set(books.flatMap(book => book.markets ?? []).map(market => market.key)).size,
          originalQuoteTimes: books.flatMap(book => (book.markets ?? []).map(market => ({ book: book.key,
            market: market.key, updatedAt: market.last_update ?? book.last_update ?? null,
            ageMs: Number.isFinite(Date.parse(market.last_update ?? book.last_update ?? ''))
              ? checkedAt - Date.parse(market.last_update ?? book.last_update) : null }))) };
      });
      const marketAges = rawMarkets.map(market => ({ market,
        observedAt: receipt.marketObservedAt?.[market] ?? receipt.observedAt,
        ageMs: checkedAt - Date.parse(receipt.marketObservedAt?.[market] ?? receipt.observedAt),
        currentQuoteCount: currentQuotes.filter(quote => quote.sourceMarket === market).length }));
      evidence.push({ eventId: game.eventId, rawResearchReceiptEntry: raw, marketAges });
      report.games.push({ ...game, checkedAt: new Date(checkedAt).toISOString(), cache, receiptMarketAges: marketAges,
        currentReceiptQuoteCount: currentQuotes.length, currentReceiptBookCount: new Set(currentQuotes.map(quote => quote.bookKey)).size,
        currentPropCount: props.length, currentPropMarketCount: new Set(props.map(prop => prop.sourceMarketKey)).size,
        currentPropBookCount: new Set(props.map(prop => prop.sportsbookKey)).size,
        markets: PRIMARY_MARKETS.map(market => ({ market,
          availability: currentQuotes.some(quote => quote.sourceMarket === market)
            || props.some(prop => prop.sourceMarketKey === market) ? 'VERIFIED_CURRENT_CACHE' : 'NOT_VERIFIED' })),
        helperCacheAgeMs: cached ? checkedAt - cached.cachedAt : null });
    }
    const creditRaw = await redis(['GET', 'odds-credit-status']);
    const credit = creditRaw == null ? null : JSON.parse(creditRaw);
    report.persistedCreditStatus = credit ? { lastCost: credit.lastCost, used: credit.used, remaining: credit.remaining,
      updatedAt: credit.updatedAt, ageMs: Date.now() - credit.updatedAt } : null;
    const day = new Date().toISOString().slice(0, 10);
    report.ledger = { account: numericLedger(await redis(['HGETALL', 'deepside:odds:auto:v2:account'])),
      dayKey: `deepside:odds:auto:v2:day:${day}`, day: numericLedger(await redis(['HGETALL', `deepside:odds:auto:v2:day:${day}`])),
      serverTime: await redis(['TIME']), readOnly: true, allowanceEvalInvoked: false };
    report.budget = summarizeBudget({ ...loadLocalExecutions(root), ledger: report.ledger, now: Date.now() });
    report.budget.providerRemainingSeparate = report.provider.remaining;
    report.historicalBooks = await historicalEvidence();
    report.proposal = proposePlan(games, Date.now());
    report.proposal.historicallyObservedBooks = report.historicalBooks.observedBooks;
    report.counts = { espnGames: report.schedule.length, pregame: report.schedule.filter(game => game.pregame).length,
      matchedPregame: games.length, providerEvents: events.length,
      presentCacheEntries: report.games.reduce((sum, game) => sum + game.cache.filter(entry => entry.present).length, 0),
      currentReceiptQuotes: report.games.reduce((sum, game) => sum + game.currentReceiptQuoteCount, 0),
      currentProps: report.games.reduce((sum, game) => sum + game.currentPropCount, 0) };
    report.blockers.push(...report.budget.blockers, ...report.proposal.executionBlockers);
    report.status = 'READ_ONLY_COMPLETE_NO_EXECUTION';
    await writeFile(`${root}${directory}/receipt-evidence.json`, JSON.stringify(safeJSON(evidence, secrets), null, 2), { flag: 'wx' });
    await writeFile(`${root}${directory}/proposal.json`, JSON.stringify(safeJSON(report.proposal, secrets), null, 2), { flag: 'wx' });
  } catch {
    report.status = 'READ_ONLY_PROBE_FAILED_SANITIZED_NO_RETRY';
    report.budget ??= summarizeBudget({ ...loadLocalExecutions(root), ledger: null, now: Date.now() });
    report.blockers.push('PROBE_INCOMPLETE_NO_EXECUTION_AUTHORIZED');
    process.exitCode = 1;
  } finally {
    globalThis.fetch = transport;
    loader?.deregister();
    Object.assign(console, outputConsole);
    report.completedAt = new Date().toISOString();
    await writeFile(`${root}${directory}/readiness.json`, JSON.stringify(safeJSON(report, secrets), null, 2), { flag: 'wx' });
  }
  return report;
}

export function offlineBudgetFromProbe(local, projectRoot = root, now = Date.now()) {
  assert.match(local, /^reports\/nba-v2\/live-readiness-\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9-]+\/readiness\.json$/);
  const { receipt: probe } = readTrustedJSON(projectRoot, local);
  assert.equal(probe.status, 'READ_ONLY_COMPLETE_NO_EXECUTION');
  assert.equal(probe.paidRequests, 0);
  assert.equal(probe.productionWrites, 0);
  const asOf = Date.parse(probe.completedAt);
  assert.ok(Number.isFinite(asOf) && asOf <= now);
  const localEvidence = loadLocalExecutions(projectRoot);
  return { status: 'OFFLINE_SAVED_PROBE_NO_AUTHORIZATION', asOf: probe.completedAt,
    savedProbeAgeMs: now - asOf, networkRequests: 0, paidRequests: 0, productionWrites: 0,
    approval: false, execution: false,
    budgetAtSavedProbe: summarizeBudget({ ...localEvidence, ledger: probe.ledger, now: asOf }),
    budgetAtCurrentTime: summarizeBudget({ ...localEvidence, ledger: probe.ledger, now }),
    limitation: 'Saved read-only ledger snapshot only; no fresh network check and no new paid scope authorized. Proposal caps are unchanged.' };
}

export async function main() {
  const offline = process.argv.find(arg => arg.startsWith('--offline-budget-probe='));
  if (offline) {
    try { console.log(JSON.stringify(offlineBudgetFromProbe(offline.slice('--offline-budget-probe='.length)), null, 2)); }
    catch {
      console.log(JSON.stringify({ status: 'OFFLINE_BUDGET_EVIDENCE_INVALID', userRemaining: null,
        networkRequests: 0, paidRequests: 0, productionWrites: 0, approval: false, execution: false }));
      process.exitCode = 1;
    }
    return;
  }
  if (process.argv.includes('--runtime-read-only')) {
    const directory = process.argv.find(arg => arg.startsWith('--report-directory='))?.slice('--report-directory='.length);
    const report = await runRuntime(directory);
    console.log(JSON.stringify({ status: report.status, paidRequests: 0, productionWrites: 0 }));
    return;
  }
  const directory = `reports/nba-v2/live-readiness-${new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID()}`;
  try {
    const plan = JSON.parse(await readFile(`${root}${oldPlanPath}`, 'utf8'));
    assert.equal(plan.project.id, projectId);
    execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run',
      '--environment', 'production', '--project', projectId, '--scope', 'deepside', '--', process.execPath,
      fileURLToPath(import.meta.url), '--runtime-read-only', `--report-directory=${directory}`], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000, maxBuffer: 1048576,
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
    const report = JSON.parse(await readFile(`${root}${directory}/readiness.json`, 'utf8'));
    console.log(JSON.stringify({ status: report.status, reportPath: `${directory}/readiness.json`, counts: report.counts,
      provider: report.provider, ledger: report.ledger, budget: report.budget,
      freeRequests: report.network.filter(row => row.kind.startsWith('FREE_')).length,
      storageReads: report.network.filter(row => row.kind.startsWith('KV_')).length, paidRequests: 0, productionWrites: 0 }));
  } catch {
    console.log(JSON.stringify({ status: 'READ_ONLY_LAUNCH_OR_PROBE_FAILED_SANITIZED_NO_RETRY',
      reportPath: `${directory}/readiness.json`, paidRequests: 0, productionWrites: 0 }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await main();