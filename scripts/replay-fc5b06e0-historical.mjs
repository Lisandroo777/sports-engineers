import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';

const receiptPath = '/private/tmp/deepside-nba-pilot-fc5b06e0-dc7a-41ce-b824-98891085ea61-original-receipt.json';
const receiptHash = '7c55a2f6b2959dc80cefc6a1ce3d78df59203978b7da46fdb6fff70bc7c99513';
const bodyHash = '7e331bb32d2d581845409b585ea8d96b8b7927fc8c8ac95fae24296fc3f2b40a';
const eventId = '8710b631f69438db26a552b01d05929e';
const markets = ['player_points', 'player_rebounds', 'player_assists'];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyReceipt(bytes, now = Date.now()) {
  assert.equal(digest(bytes), receiptHash, 'RECEIPT_HASH_MISMATCH');
  const row = JSON.parse(bytes.toString('utf8'));
  assert.equal(row.version, 1);
  assert.equal(row.httpStatus, 200);
  assert.equal(row.eventId, eventId);
  assert.equal(row.bodySha256, bodyHash);
  assert.match(row.bodyBase64, /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
  const body = Buffer.from(row.bodyBase64, 'base64');
  assert.equal(digest(body), bodyHash, 'BODY_HASH_MISMATCH');
  const data = JSON.parse(body.toString('utf8'));
  assert.deepEqual([data.id, data.sport_key, data.home_team, data.away_team, data.commence_time],
    [eventId, 'basketball_nba', 'Miami Heat', 'Washington Wizards', '2026-12-04T00:40:00Z']);
  const request = new URL(row.requestPath, 'https://api.the-odds-api.com');
  assert.equal(request.pathname, `/v4/sports/basketball_nba/events/${eventId}/odds`);
  assert.deepEqual([...request.searchParams.keys()].sort(), ['markets', 'oddsFormat', 'regions']);
  assert.equal(request.searchParams.get('regions'), 'us,us2');
  assert.equal(request.searchParams.get('oddsFormat'), 'american');
  assert.deepEqual(request.searchParams.get('markets')?.split(','), markets);
  const started = Date.parse(row.requestStartedAt), observed = Date.parse(row.bodyCompletedAt);
  assert.ok(Number.isFinite(started) && Number.isFinite(observed) && started <= observed && observed <= now
    && observed < Date.parse(data.commence_time), 'RECEIPT_TIMESTAMPS_INVALID');
  assert.ok(Array.isArray(data.bookmakers) && data.bookmakers.length > 0);
  const rows = data.bookmakers.flatMap(book => book.markets ?? []);
  assert.deepEqual([...new Set(rows.map(market => market.key))].sort(), [...markets].sort());
  assert.ok(rows.every(market => markets.includes(market.key) && Number.isFinite(Date.parse(market.last_update))
    && Date.parse(market.last_update) <= observed && Array.isArray(market.outcomes)), 'MARKET_TIMESTAMP_INVALID');
  return { row, data, rows };
}

function cleanEnvironment() {
  return { PATH: '/usr/bin:/bin', HOME: '/private/tmp', TMPDIR: '/private/tmp', NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1', THE_ODDS_API_KEY: '', ODDS_API_KEY: '', OPENAI_API_KEY: '',
    KV_REST_API_URL: '', KV_REST_API_TOKEN: '', UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '',
    PAID_RESEARCH_OPERATOR_SECRET: '', ODDS_AUTO_REFRESH: 'false', NBA_ODDS_AUTO_REFRESH: 'false',
    ODDS_ALLOW_PAID_REFRESH: 'false', NBA_FULL_SLATE_PAID_RESEARCH: 'false',
    NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false', PAID_RESEARCH_PRIVATE_DEPLOYMENT: 'false' };
}

async function sandboxCheck() {
  await new Promise((resolve, reject) => {
    const socket = net.connect(443, '1.1.1.1');
    socket.once('connect', () => { socket.destroy(); reject(new Error('SANDBOX_NETWORK_NOT_DENIED')); });
    socket.once('error', error => error.code === 'EPERM' ? resolve() : reject(new Error(`SANDBOX_UNVERIFIED:${error.code}`)));
  });
  try {
    writeFileSync(path.join(process.cwd(), 'sandbox-write-probe'), '', { flag: 'wx' });
    throw new Error('SANDBOX_WRITE_NOT_DENIED');
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error;
  }
}

async function child() {
  await sandboxCheck();
  let blockedRequests = 0;
  const denied = () => { blockedRequests++; throw new Error('HISTORICAL_REPLAY_NETWORK_DENIED'); };
  const captures = new Map();
  if (process.argv[3]) {
    const bytes = readFileSync(process.argv[3]);
    assert.equal(digest(bytes), process.argv[4], 'PUBLIC_EVIDENCE_HASH_MISMATCH');
    const evidence = JSON.parse(bytes);
    assert.equal(evidence.schema, 'deepside-pilot-public-evidence/1');
    for (const record of evidence.records) {
      const body = Buffer.from(record.bodyBase64, 'base64');
      assert.equal(digest(body), record.sha256);
      assert.ok(Date.parse(record.startedAt) <= Date.parse(record.observedAt) && Date.parse(record.observedAt) <= Date.now());
      const url = new URL(record.url);
      assert.ok(['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname) && url.protocol === 'https:');
      captures.set(record.url, record);
    }
  }
  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : input.toString();
    const record = captures.get(url);
    if (!record || String(init.method ?? 'GET').toUpperCase() !== 'GET') return denied();
    return new Response(Buffer.from(record.bodyBase64, 'base64'), { headers: { 'content-type': 'application/json' } });
  };
  http.request = denied; http.get = denied; https.request = denied; https.get = denied;
  net.connect = denied; net.createConnection = denied; net.Socket.prototype.connect = denied; tls.connect = denied;
  syncBuiltinESMExports();
  const ts = createRequire(import.meta.url)('typescript');
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '../../presentation' && context.parentURL?.endsWith('/lib/nba/prediction/gameLines/presentationBridge.ts')) {
        return { url: new URL('../lib/nba/presentation/index.ts', import.meta.url).href, shortCircuit: true };
      }
      if (specifier.startsWith('.') && context.parentURL) {
        const base = new URL(specifier, context.parentURL);
        for (const candidate of [new URL(`${specifier}.ts`, context.parentURL), new URL('index.ts', base)]) {
          if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
        source: ts.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
        }).outputText };
      return nextLoad(url, context);
    },
  });
  const importStart = performance.now();
  const { nbaResearchReceiptToProps, nbaResearchSlateDate } = await import('../lib/nba/prediction/researchReceipt.ts');
  const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
  const { normalizeNBAPlayerGameLogs } = await import('../lib/nba/stats.ts');
  const { prepareNBAPublicEvidence, readNBAPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
  const moduleImportMs = Math.round(performance.now() - importStart);
  const parseStart = performance.now();
  const { row, data, rows } = verifyReceipt(readFileSync(receiptPath));
  const receipt = { observedAt: row.bodyCompletedAt, marketObservedAt: Object.fromEntries(markets.map(market => [market, row.bodyCompletedAt])),
    regions: ['us', 'us2'], requestedMarkets: markets, data };
  const expected = { id: eventId, tipoff: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team };
  const historicalProps = nbaResearchReceiptToProps(receipt, expected, Date.parse(row.bodyCompletedAt));
  const currentProps = nbaResearchReceiptToProps(receipt, expected, Date.now());
  const slateDate = nbaResearchSlateDate(data.commence_time);
  const event = { id: eventId, commenceTime: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team };
  const receiptParsingMs = Math.round(performance.now() - parseStart);
  const preparationStart = performance.now();
  const gameId = process.argv[3] ? JSON.parse(readFileSync(process.argv[3])).gameId : null;
  const token = gameId && Date.now() < Date.parse(data.commence_time) ? await prepareNBAPublicEvidence(slateDate,
    { [gameId]: [...new Set(historicalProps.map(prop => prop.player))] }, [], false) : null;
  const publicEvidence = token ? readNBAPublicEvidence(token, slateDate) : null;
  const preparationMs = Math.round(performance.now() - preparationStart);
  const finderStart = performance.now();
  const historicalGameLogs = Object.fromEntries([...captures.values()].filter(record => /\/athletes\/\d+\/gamelog$/.test(record.url))
    .map(record => [Number(record.url.match(/\/athletes\/(\d+)\//)[1]), normalizeNBAPlayerGameLogs(JSON.parse(Buffer.from(record.bodyBase64, 'base64')))]));
  const summary = await runNBAFinderDeepSearch(slateDate, { receiptProps: { events: [event],
    propsByEventId: { [eventId]: historicalProps }, sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' },
    historicalReplay: true, ...(captures.size ? { historicalGameLogs } : {}), validationMaxGames: 1, researchMarkets: markets,
    ...(gameId ? { validationGameIds: [gameId] } : {}), ...(token ? { preparedPublicEvidence: token } : {}) });
  const finderMs = Math.round(performance.now() - finderStart);
  const result = { schema: 'deepside-isolated-historical-replay/1', status: 'UNVALIDATED', outcome: summary.nbaCandidates.length ? 'HISTORICAL_RESEARCH' : 'NOT_EVALUATED', current: false,
    published: false, prospectivePrediction: false, qualified: false, runId: 'fc5b06e0-dc7a-41ce-b824-98891085ea61',
    generatedAt: new Date().toISOString(), slateDate, event, receiptSha256: receiptHash, bodySha256: bodyHash,
    receiptRequestStartedAt: row.requestStartedAt, receiptObservedAt: row.bodyCompletedAt,
    quoteUpdateRange: [rows.map(row => row.last_update).sort()[0], rows.map(row => row.last_update).sort().at(-1)],
    requestedMarkets: markets, books: data.bookmakers.length, marketRows: rows.length,
    outcomes: rows.reduce((count, row) => count + row.outcomes.length, 0),
    historicalProps: historicalProps.length, currentProps: currentProps.length,
    historicalCandidates: summary.nbaCandidates.map(candidate => ({ id: candidate.id, playerId: candidate.playerId,
      playerName: candidate.playerName, playerMatch: candidate.playerMatch, gameId: candidate.gameId,
      team: candidate.team, opponent: candidate.opponent, market: candidate.market, marketLabel: candidate.marketLabel,
      line: candidate.line, side: candidate.side, book: candidate.book, oddsAmerican: candidate.oddsAmerican,
      priceTimestamp: candidate.priceTimestamp, history: candidate.history, howItLoses: candidate.howItLoses,
      injuryEvidence: candidate.injuryEvidence, nbaPrediction: candidate.nbaPrediction ? {
        expectedStat: candidate.nbaPrediction.expectedStat, expectedMinutes: candidate.nbaPrediction.expectedMinutes,
        probabilities: candidate.nbaPrediction.probabilities, statUncertainty: candidate.nbaPrediction.statUncertainty,
        sampleSize: candidate.nbaPrediction.sampleSize, quoteStatus: candidate.nbaPrediction.quoteStatus,
        expectedValuePercent: null, eligibleForReview: false, valueQualified: false,
        validationStatus: candidate.nbaPrediction.validationStatus, reasons: candidate.nbaPrediction.reasons,
        opportunitiesUsed: candidate.nbaPrediction.opportunitiesUsed,
      } : null, modelFailure: candidate.modelFailure ?? null, historicalReplay: true, currentRecommendation: false, prospectivePrediction: false })),
    preparation: { mode: token ? 'CAPTURED_PUBLIC_RESEARCH_LATER_EVIDENCE' : 'NONSTRICT_NETWORK_DENIED_NO_PUBLIC_PREPARATION',
      sourceObservations: [...captures.values()].map(({ bodyBase64, ...metadata }) => { void bodyBase64; return metadata; }),
      historiesPrepared: publicEvidence?.histories.length ?? 0, schedule: token ? 'CAPTURED' : 'UNAVAILABLE',
      playerIdentity: 'UNAVAILABLE', histories: 'UNAVAILABLE', injuryReports: 'UNAVAILABLE', matchupContext: 'UNAVAILABLE' },
    finder: { analyzedAt: summary.analyzedAt, gamesScheduled: summary.gamesScheduled, gamesAnalyzed: summary.gamesAnalyzed,
      propsAnalyzed: summary.propsAnalyzed, booksAnalyzed: summary.booksAnalyzed, candidates: summary.nbaCandidates.length,
      preparedHistoryCandidates: summary.nbaCandidates.filter(candidate => candidate.preparedHistoryUsed).length,
      officialInjuryCandidates: summary.nbaCandidates.filter(candidate => candidate.nbaProjectionInput?.officialInjuryProvenance).length,
      internalReviewEligible: summary.nbaCandidates.filter(candidate => candidate.nbaPrediction?.eligibleForReview === true).length,
      researchTiming: summary.researchTiming ?? null },
    timingMs: { moduleImport: moduleImportMs, receiptParsing: receiptParsingMs, publicPreparation: preparationMs, finder: finderMs }, blockedRequests,
    blockers: ['PUBLIC_EVIDENCE_UNAVAILABLE_NETWORK_DENIED', 'NO_CURRENT_RECOMMENDATIONS', 'HISTORICAL_QUOTES_NOT_CURRENT'],
    safeguards: { kernelNetworkDenied: true, kernelFileWritesDenied: true, credentialsInherited: false,
      paidRequests: 0, hostedWrites: 0, rawCandidatesExported: false } };
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

export function runReplay(evidencePath, evidenceHash) {
  assert.equal(realpathSync(receiptPath), receiptPath, 'RECEIPT_PATH_INVALID');
  verifyReceipt(readFileSync(receiptPath));
  assert.ok(existsSync('/usr/bin/sandbox-exec'), 'SANDBOX_REQUIRED');
  const directory = realpathSync(mkdtempSync('/private/tmp/deepside-fc5b06e0-replay-'));
  assert.ok(directory.startsWith('/private/tmp/deepside-fc5b06e0-replay-'));
  const profile = '(version 1)(allow default)(deny network*)(deny file-write*)';
  const execution = spawnSync('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, fileURLToPath(import.meta.url), '--sandbox-child',
    ...(evidencePath ? [evidencePath, evidenceHash] : [])],
    { cwd: directory, env: cleanEnvironment(), encoding: 'utf8', timeout: 180000, maxBuffer: 32 * 1024 * 1024 });
  if (execution.error || execution.status !== 0) throw new Error(`REPLAY_CHILD_FAILED:${execution.error?.code ?? execution.status}:${execution.stderr.slice(-2000)}`);
  const result = JSON.parse(execution.stdout.trim().split('\n').at(-1));
  assert.equal(result.schema, 'deepside-isolated-historical-replay/1');
  assert.equal(result.status, 'UNVALIDATED');
  const output = path.join(directory, 'historical-replay.json');
  writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  return { output, result };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if ([3, 5].includes(process.argv.length) && process.argv[2] === '--sandbox-child') await child();
  else if (process.argv.length === 5 && process.argv[2] === '--public-evidence') console.log(JSON.stringify(runReplay(process.argv[3], process.argv[4]), null, 2));
  else if (process.argv.length === 2) console.log(JSON.stringify(runReplay(), null, 2));
  else throw new Error('NO_ARGUMENTS_EXPECTED');
}