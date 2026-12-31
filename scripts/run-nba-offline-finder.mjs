import { createHash } from 'node:crypto';
import { closeSync, createWriteStream, existsSync, fsyncSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

const [planDir, executionDir, preparedPath, snapshotPath, resultPath, mode] = process.argv.slice(2);
if (process.argv.length !== 7 && !(process.argv.length === 8 && mode === '--prepare-public')) throw new Error('NBA_OFFLINE_FINDER_INPUT_INVALID');
for (const key of ['THE_ODDS_API_KEY', 'ODDS_API_KEY', 'OPENAI_API_KEY', 'KV_REST_API_URL', 'KV_REST_API_TOKEN',
  'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'PAID_RESEARCH_OPERATOR_SECRET']) process.env[key] = '';
for (const key of ['ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_FULL_SLATE_PAID_RESEARCH',
  'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT']) process.env[key] = 'false';
let blockedRequests = 0;
const denied = () => { blockedRequests += 1; throw new Error('NBA_OFFLINE_NETWORK_DENIED'); };
const publicScope = new AsyncLocalStorage();
const originalFetch = globalThis.fetch;
const originalHttpsRequest = https.request;
const originalSocketConnect = net.Socket.prototype.connect;
const originalNetConnect = net.connect;
const originalCreateConnection = net.createConnection;
const originalTlsConnect = tls.connect;
const sourceReceipts = [];
const publicResponses = new Map();
function beginPublicPreparation() {
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = String(init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const allowed = url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash
      && [...url.searchParams].every(([key, value]) => ['dates', 'season', 'seasontype', 'event', 'limit'].includes(key) && /^\d+$/.test(value))
      && ((url.hostname === 'site.api.espn.com' && /^\/apis\/site\/v2\/sports\/basketball\/nba\/(?:scoreboard|summary|injuries|teams\/\d+\/(?:roster|schedule))$/.test(url.pathname))
        || (url.hostname === 'site.web.api.espn.com' && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?$/.test(url.pathname)));
    if (!allowed || method !== 'GET') return denied();
    const response = await publicScope.run(true, () => originalFetch(input, { ...init, redirect: 'error' }));
    if (response.ok) {
      const reader = response.clone().body?.getReader();
      if (!reader) throw new Error('NBA_PUBLIC_SOURCE_EMPTY');
      const chunks = [];
      let size = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 5_000_000) { await reader.cancel(); throw new Error('NBA_PUBLIC_SOURCE_TOO_LARGE'); }
        chunks.push(Buffer.from(value));
      }
      const bytes = Buffer.concat(chunks);
      const observedAt = new Date().toISOString();
      sourceReceipts.push({ url: url.href, observedAt, sha256: createHash('sha256').update(bytes).digest('hex') });
      publicResponses.set(url.href, { bytes, observedAt, contentType: response.headers.get('content-type') ?? 'application/json' });
    }
    return response;
  };
  https.request = (...args) => {
    const first = args[0];
    const url = typeof first === 'string' || first instanceof URL ? new URL(first) : new URL(`https://${first.hostname ?? first.host}${first.path ?? '/'}`);
    const options = typeof first === 'string' || first instanceof URL ? args[1] : first;
    const allowed = url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.search && !url.hash
      && ((url.hostname === 'www.nba.com' && url.pathname === '/players/injury-report')
        || (url.hostname === 'ak-static.cms.nba.com' && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf$/.test(url.pathname))
        || (url.hostname === 'site.api.espn.com' && /^\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/\d+\/roster$/.test(url.pathname)));
    if (!allowed || options?.method && options.method !== 'GET' || options?.rejectUnauthorized === false
      || options?.port && Number(options.port) !== 443 || options?.hostname && options.hostname !== url.hostname
      || options?.host && options.host !== url.hostname || options?.lookup || options?.createConnection) return denied();
    return publicScope.run(true, () => originalHttpsRequest(...args));
  };
  https.get = (...args) => { const request = https.request(...args); request.end(); return request; };
  http.request = denied;
  http.get = denied;
  net.Socket.prototype.connect = function (...args) { return publicScope.getStore() ? originalSocketConnect.apply(this, args) : denied(); };
  net.connect = (...args) => publicScope.getStore() ? originalNetConnect(...args) : denied();
  net.createConnection = (...args) => publicScope.getStore() ? originalCreateConnection(...args) : denied();
  tls.connect = (...args) => publicScope.getStore() ? originalTlsConnect(...args) : denied();
  syncBuiltinESMExports();
}
function denyNetwork() {
  globalThis.fetch = async (input, init = {}) => {
    const url = input instanceof Request ? input.url : input.toString();
    const method = String(init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const saved = method === 'GET' ? publicResponses.get(url) : null;
    const age = saved ? Date.now() - Date.parse(saved.observedAt) : NaN;
    if (!saved || !Number.isFinite(age) || age < 0 || age >= 300000) { blockedRequests += 1; return new Response(null, { status: 404 }); }
    return new Response(saved.bytes, { status: 200, headers: { 'content-type': saved.contentType } });
  };
  http.request = denied;
  http.get = denied;
  https.request = denied;
  https.get = denied;
  net.connect = denied;
  net.createConnection = denied;
  net.Socket.prototype.connect = denied;
  tls.connect = denied;
  syncBuiltinESMExports();
}
if (mode === '--prepare-public') beginPublicPreparation(); else denyNetwork();

const typescript = createRequire(import.meta.url)('typescript');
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
    if (process.env.NODE_ENV === 'test' && process.env.NBA_SYNTHETIC_FINDER_FIXTURE === '1'
      && url.endsWith('/lib/nba/client.ts')) return nextLoad(url, context);
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});

const plan = JSON.parse(readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
const prepared = preparedPath ? JSON.parse(readFileSync(preparedPath, 'utf8')) : null;
if (prepared && !Array.isArray(prepared.preparedHistories)) throw new Error('NBA_PREPARED_HISTORY_INVALID');
const { nbaResearchReceiptToProps } = await import('../lib/nba/prediction/researchReceipt.ts');
const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
const { nbaFinderCandidateToGeneric } = await import('../lib/ai/agent/tools.ts');
const { buildResearchSessionFromCandidates } = await import('../lib/ai/agent/session.ts');
const { buildNBAResearchPresentation, loadNBAEvidenceMatchups } = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');
const { prepareNBAPublicEvidence, readNBAPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
const { nbaResearchRankingSummary } = await import('../lib/nba/researchRankings.ts');

const parseStart = performance.now();
const events = [];
const propsByEventId = {};
const playersByGame = {};
let historicalReceiptProps = 0;
for (const game of plan.games) {
  const row = JSON.parse(readFileSync(path.join(executionDir, `${game.eventId}.provider-response.json`), 'utf8'));
  const data = JSON.parse(Buffer.from(row.bodyBase64, 'base64').toString('utf8'));
  const receipt = { observedAt: row.observedAt, marketObservedAt: Object.fromEntries(plan.markets.map(market => [market, row.observedAt])),
    regions: ['us', 'us2'], requestedMarkets: plan.markets, data };
  events.push({ id: data.id, commenceTime: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team });
  const names = (data.bookmakers ?? []).flatMap(book => (book.markets ?? [])
    .flatMap(market => (market.outcomes ?? []).map(outcome => outcome.description)));
  playersByGame[game.gameId] = [...new Set(names.filter(name => typeof name === 'string' && name.trim() && name.length <= 120))].slice(0, 100);
  const expected = { id: data.id, tipoff: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team };
  const current = nbaResearchReceiptToProps(receipt, expected, Date.now());
  const observed = Date.parse(row.observedAt);
  const historical = current.length || !Number.isFinite(observed) || observed > Date.now() ? []
    : nbaResearchReceiptToProps(receipt, expected, observed);
  historicalReceiptProps += historical.length;
  propsByEventId[data.id] = current.length ? current : historical;
}
const receiptParsingMs = Math.round(performance.now() - parseStart);
const preparationStart = performance.now();
const preparedPublicEvidence = mode === '--prepare-public' ? await prepareNBAPublicEvidence(plan.slateDate, playersByGame, [], true) : null;
const publicPreparationMs = Math.round(performance.now() - preparationStart);
const publicEvidence = preparedPublicEvidence ? readNBAPublicEvidence(preparedPublicEvidence, plan.slateDate) : null;
const injuryReports = publicEvidence ? [...new Map([...publicEvidence.injuries.values()].map(game => [game.report.recordId, {
  url: game.report.url, sha256: game.report.recordId, reportedAt: game.report.publishedAt, observedAt: game.report.fetchedAt,
}])).values()] : [];
denyNetwork();
const finderStart = performance.now();
const summary = await runNBAFinderDeepSearch(plan.slateDate, {
  receiptProps: { events, propsByEventId, sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' },
  validationMaxGames: plan.games.length, validationGameIds: plan.games.map(game => game.gameId),
  researchMarkets: [...plan.markets], ...(prepared ? { preparedHistories: prepared.preparedHistories } : {}),
  ...(preparedPublicEvidence ? { preparedPublicEvidence } : {}),
});
const finderMs = Math.round(performance.now() - finderStart);
const sourceCaptureStart = performance.now();
const sourcesPath = path.join(path.dirname(snapshotPath), 'finder-public-sources.json');
const officialReports = [...new Map([...(publicEvidence?.injuries.values() ?? [])].flatMap(game => {
  if (!game.reportBytes) return [];
  const bytes = Buffer.from(game.reportBytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== game.report.recordId) throw new Error('NBA_PUBLIC_INJURY_SOURCE_HASH_MISMATCH');
  return [[sha256, { source: game.report, bodyBase64: bytes.toString('base64') }]];
})).values()];
const publicSources = { version: 1, classification: 'PUBLIC_SOURCE_RESEARCH_ONLY',
  responses: [...publicResponses.entries()].map(([url, value]) => ({ url, observedAt: value.observedAt,
    sha256: createHash('sha256').update(value.bytes).digest('hex'), bodyBase64: value.bytes.toString('base64') })),
  officialReports };
const sourcesBytes = Buffer.from(JSON.stringify(publicSources));
writeFileSync(sourcesPath, sourcesBytes, { flag: 'wx', mode: 0o600 });
const sourcesSha256 = createHash('sha256').update(sourcesBytes).digest('hex');
const sourceCaptureMs = Math.round(performance.now() - sourceCaptureStart);
const recordsCaptureStart = performance.now();
const recordsPath = path.join(path.dirname(snapshotPath), 'finder-original-records.jsonl.gz');
const originalRecords = { type: 'header', version: 1, classification: 'UNASSESSED_RESEARCH_ONLY', planSha256: plan.planSha256,
  slateDate: plan.slateDate, recordedAt: new Date().toISOString(), analyzedAt: summary.analyzedAt,
  sourcesSha256, injuryBindings: [...(publicEvidence?.injuries.entries() ?? [])].map(([gameId, game]) => ({ gameId,
    bound: game.bound, report: game.report, identities: [...game.identities.entries()] })),
  reviewEligibleCandidateIds: summary.nbaCandidates.filter(candidate => candidate.nbaPrediction?.eligibleForReview === true)
    .map(candidate => candidate.id) };
const recordHash = createHash('sha256');
async function* originalRows() {
  yield `${JSON.stringify(originalRecords)}\n`;
  for (const candidate of summary.nbaCandidates) yield `${JSON.stringify({ type: 'candidate', candidate })}\n`;
}
await pipeline(Readable.from(originalRows()), createGzip({ level: 1 }), new Transform({
  transform(chunk, _encoding, callback) { recordHash.update(chunk); callback(null, chunk); },
}), createWriteStream(recordsPath, { flags: 'wx', mode: 0o600 }));
const recordsFd = openSync(recordsPath, 'r');
try {
  fsyncSync(recordsFd);
} finally { closeSync(recordsFd); }
const recordsSha256 = recordHash.digest('hex');
const recordsCaptureMs = Math.round(performance.now() - recordsCaptureStart);
const usableReceiptProps = Object.values(propsByEventId).reduce((sum, props) => sum + props.length, 0);
const presentationStart = performance.now();
const candidates = summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null)
  .map(nbaFinderCandidateToGeneric);
const session = buildResearchSessionFromCandidates({ sport: 'nba', date: plan.slateDate,
  queryIntent: 'Best NBA player props', candidates,
  toolMeta: { gamesFound: summary.gamesAnalyzed, gamesScheduled: summary.gamesScheduled, propsFound: summary.propsAnalyzed,
    booksFound: summary.booksAnalyzed, candidatesFound: summary.nbaCandidates.length, cached: false,
    dataFreshnessSeconds: null, budgetLimited: false } });
const generatedAt = new Date().toISOString();
const matchups = await loadNBAEvidenceMatchups(session, events, Date.parse(generatedAt));
const presentation = buildNBAResearchPresentation(session, 'Best NBA player props', [], Date.parse(generatedAt), matchups.matchups);
const cards = presentation.picks;
const snapshot = { version: 1, planSha256: plan.planSha256, slateDate: plan.slateDate, generatedAt,
  snapshotStatus: 'OFFLINE_RESEARCH_UNVERIFIED', cardsSha256: createHash('sha256').update(JSON.stringify(cards)).digest('hex'),
  researchRankingIds: { MOST_LIKELY: nbaResearchRankingSummary(cards, Date.parse(generatedAt), 'MOST_LIKELY').map(row => row.candidateId),
    BEST_VALUE: nbaResearchRankingSummary(cards, Date.parse(generatedAt), 'BEST_VALUE').map(row => row.candidateId) },
  cards, presentation };
writeFileSync(snapshotPath, JSON.stringify(snapshot), { flag: 'wx', mode: 0o600 });
writeFileSync(resultPath, JSON.stringify({ receiptParsingMs, publicPreparationMs, publicSourceReceipts: sourceReceipts,
  publicInjuryGames: publicEvidence?.injuries.size ?? 0, injuryReports, preparedPlayers: publicEvidence?.histories.length ?? 0,
  preparedContexts: publicEvidence?.contexts.size ?? 0, contextRequests: publicEvidence?.contextRequests ?? 0,
  finderMs, researchTiming: summary.researchTiming ?? null, sourceCaptureMs, recordsCaptureMs, recordsSha256, sourcesSha256,
  reviewEligibleCandidateCount: originalRecords.reviewEligibleCandidateIds.length,
  presentationMs: Math.round(performance.now() - presentationStart),
  blockedRequests, gamesScheduled: summary.gamesScheduled, gamesAnalyzed: summary.gamesAnalyzed,
  usableReceiptProps, historicalReceiptProps,
  candidates: summary.nbaCandidates.length, preparedRowsSupplied: prepared?.preparedHistories.length ?? 0,
  preparedHistoryCandidates: summary.nbaCandidates.filter(candidate => candidate.preparedHistoryUsed).length,
  officialInjuryCandidates: summary.nbaCandidates.filter(candidate => candidate.nbaProjectionInput?.officialInjuryProvenance).length,
  predictions: summary.nbaCandidates.filter(candidate => candidate.nbaPrediction != null).length,
  probabilityCandidates: summary.nbaCandidates.filter(candidate => candidate.nbaPrediction?.probabilities != null).length,
  evCandidates: summary.nbaCandidates.filter(candidate => Number.isFinite(candidate.nbaPrediction?.expectedValuePercent)).length,
  qualifiedCandidates: summary.nbaCandidates.filter(candidate => candidate.nbaPrediction?.eligibleForReview === true).length,
  picks: cards.length, outcome: summary.gamesAnalyzed === 0 || usableReceiptProps === 0 ? 'NOT_EVALUATED' : presentation.outcome }), { flag: 'wx', mode: 0o600 });