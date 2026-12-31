import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire, registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import path from 'node:path';

const runId = process.env.DEEPSIDE_PURCHASED_REPLAY_ID ?? '34c68ca4-6eb6-4592-923c-b901b6f75315';
const purchaseRoot = path.join(process.env.HOME, 'Library/Application Support/DeepSide/private-purchases', runId);
const root = process.env.DEEPSIDE_PURCHASED_REPLAY_ROOT ?? purchaseRoot;
const planHash = process.env.DEEPSIDE_PURCHASED_PLAN_HASH ?? '20a0a48e9d8639d4dc5573d4afeb84fe040836cd862cd8a65bd02bbf35afb6a2';
const receiptHash = process.env.DEEPSIDE_PURCHASED_RECEIPT_HASH ?? '941105e882aa5e7f41fe187723b81839d78d5d876774d538f2c0395edc448007';
const evidenceHash = process.env.DEEPSIDE_PURCHASED_EVIDENCE_HASH ?? '2387828b26db4cd231a261d024fed214656dee702c16694a8134986aa9c42d59';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert.match(runId, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i, 'INVALID_RUN_ID');
for (const value of [planHash, receiptHash, evidenceHash]) assert.match(value, /^[a-f0-9]{64}$/, 'INVALID_ARTIFACT_HASH');
assert.ok(root === purchaseRoot || root.startsWith(`${purchaseRoot}${path.sep}`), 'INVALID_PURCHASE_ROOT');

async function verify() {
  const read = (name, expected) => {
    const bytes = readFileSync(path.join(root, name));
    assert.equal(hash(bytes), expected, 'ARTIFACT_HASH_MISMATCH');
    return bytes;
  };
  const planBytes = read('plan.json', planHash);
  const receiptBytes = read('receipt.json', receiptHash);
  const evidenceBytes = read(`evidence-${evidenceHash}.json`, evidenceHash);
  const plan = JSON.parse(planBytes);
  const envelope = JSON.parse(receiptBytes);
  const snapshot = JSON.parse(evidenceBytes);
  const cutoff = Date.parse(envelope.bodyCompletedAt);
  assert.ok(Number.isFinite(cutoff) && cutoff <= Date.now() && cutoff < Date.parse(plan.games[0].scheduledStart), 'CUTOFF_INVALID');
  for (const capture of [...snapshot.publicCaptures, ...snapshot.officialCaptures, ...(snapshot.unavailablePublicCaptures ?? [])]) {
    const observed = Date.parse(capture.completedAt ?? capture.observedAt);
    assert.ok(Number.isFinite(observed) && observed <= cutoff, 'EVIDENCE_AFTER_CUTOFF');
  }
  const RealDate = Date;
  const archivedMode = process.env.DEEPSIDE_PURCHASED_ARCHIVED === '1';
  const clockScale = Number(process.env.DEEPSIDE_PURCHASED_CLOCK_SCALE ?? '0');
  assert.ok(Number.isFinite(clockScale) && clockScale >= 0 && clockScale <= 100, 'INVALID_CLOCK_SCALE');
  const clockStart = performance.now();
  const replayNow = () => cutoff + Math.floor((performance.now() - clockStart) * clockScale);
  if (!archivedMode) globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [replayNow()])); }
    static now() { return replayNow(); }
  };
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
      if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
        source: typescript.transpileModule(readFileSync(new URL(url), 'utf8'), {
          compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
        }).outputText };
      return nextLoad(url, context);
    },
  });
  const { restoreNBAStrictPublicEvidence, readNBAStrictPublicEvidence, restoreNBAArchivedPublicEvidence,
    readNBAArchivedPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
  const { readV1HistoricalSingleGameReceipt } = await import('../lib/nba/prediction/v1SingleGameReceipt.ts');
  const token = archivedMode ? await restoreNBAArchivedPublicEvidence(evidenceBytes, plan.slateDate, cutoff)
    : await restoreNBAStrictPublicEvidence(evidenceBytes, plan.slateDate);
  const evidence = archivedMode ? readNBAArchivedPublicEvidence(token, plan.slateDate) : readNBAStrictPublicEvidence(token, plan.slateDate);
  const archive = { read: async key => key === receiptHash ? receiptBytes : null, save: async () => { throw new Error('WRITE_FORBIDDEN'); } };
  const receipt = await readV1HistoricalSingleGameReceipt(archive, receiptHash, plan);
  const game = evidence.schedule.find(item => item.id === plan.games[0].gameId);
  assert.ok(game && !game.completed && Date.parse(game.gameTime) === Date.parse(plan.games[0].scheduledStart), 'EVIDENCE_GAME_MISMATCH');
  if (process.argv[3] !== '--finder') {
    console.log(JSON.stringify({ status: 'VERIFIED', classification: 'ORIGINAL_CAPTURED_PREGAME', cutoff: envelope.bodyCompletedAt,
      gameId: game.id, publicSources: snapshot.publicCaptures.length, officialSources: snapshot.officialCaptures.length,
      histories: evidence.histories.length, props: receipt.props.length, planHash, receiptHash, evidenceHash }));
    return;
  }
  const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
  const { requirePreparedAcquisitionReadiness, requireArchivedAcquisitionReadiness, selectPreparedReceiptProps } = await import('../lib/nba/prediction/v1PreparedAcquisitionReadiness.ts');
  const { NBA_SUPPORTED_PLAYER_PROP_MARKETS } = await import('../lib/nba/fullSlateScope.ts');
  const playerMarkets = plan.markets.filter(market => NBA_SUPPORTED_PLAYER_PROP_MARKETS.includes(market));
  assert.ok(playerMarkets.length, 'PLAYER_SCOPE_INVALID');
  const provisional = plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2';
  const selection = archivedMode ? requireArchivedAcquisitionReadiness(token, plan.slateDate, game.id, plan.markets, provisional)
    : requirePreparedAcquisitionReadiness(token, plan.slateDate, game.id, plan.markets, Date.now(), provisional);
  const eligible = selectPreparedReceiptProps(receipt.props, selection);
  const limit = process.argv[4] ? Number(process.argv[4]) : eligible.length;
  assert.ok(Number.isInteger(limit) && limit >= 1 && limit <= eligible.length, 'LIMIT_INVALID');
  const selected = eligible.slice(0, limit);
  const profiling = process.env.DEEPSIDE_PURCHASED_PROFILE === '1';
  const nativeParse = JSON.parse;
  const parse = { calls: 0, bytes: 0, elapsedMs: 0 };
  if (profiling) JSON.parse = (...args) => {
    const started = performance.now();
    try { return nativeParse(...args); }
    finally { parse.calls += 1; parse.bytes += Buffer.byteLength(String(args[0])); parse.elapsedMs += performance.now() - started; }
  };
  const started = performance.now();
  const cpu = process.cpuUsage();
  const result = await runNBAFinderDeepSearch(plan.slateDate, { strictPreparedEvidence: true,
    ...(archivedMode ? { archivedPublicEvidence: token } : { preparedPublicEvidence: token }),
    validationGameIds: [game.id], validationMaxGames: 1, researchMarkets: playerMarkets,
    provisionalAvailability: provisional,
    receiptProps: { sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT',
      events: [{ id: plan.games[0].eventId, homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam,
        commenceTime: plan.games[0].providerStart }], propsByEventId: { [plan.games[0].eventId]: selected } } });
  let diagnostics = null;
  if (profiling) {
    JSON.parse = nativeParse;
    const elapsedMs = performance.now() - started;
    const cpuUsage = process.cpuUsage(cpu);
    diagnostics = { elapsedMs, cpuUsage, maxRSSKiB: process.resourceUsage().maxRSS, parse };
  }
  assert.equal(result.gamesAnalyzed, 1, 'FINDER_GAME_MISMATCH');
  assert.ok(result.nbaCandidates.length > 0 && result.nbaCandidates.every(candidate => candidate.gameId === game.id
    && !candidate.nbaPrediction?.eligibleForReview
    && !candidate.nbaPrediction?.valueQualified), 'FINDER_HISTORICAL_RESULT_INVALID');
  const body = JSON.parse(Buffer.from(envelope.bodyBase64, 'base64'));
  const report = { schema: 'deepside-isolated-historical-replay/1', status: 'UNVALIDATED',
    outcome: 'HISTORICAL_RESEARCH', current: false, published: false, prospectivePrediction: false, qualified: false,
    runId, generatedAt: null, slateDate: plan.slateDate,
    event: { id: plan.games[0].eventId, homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam,
      commenceTime: plan.games[0].providerStart }, receiptSha256: receiptHash, evidenceSha256: evidenceHash,
    receiptObservedAt: envelope.bodyCompletedAt,
    outcomes: body.bookmakers.flatMap(book => book.markets ?? []).reduce((count, market) => count + (market.outcomes ?? []).length, 0),
    historicalCandidates: result.nbaCandidates.map(candidate => ({ id: candidate.id, playerId: candidate.playerId,
      playerName: candidate.playerName, playerMatch: candidate.playerMatch, gameId: candidate.gameId,
      team: candidate.team, opponent: candidate.opponent, market: candidate.market, marketLabel: candidate.marketLabel,
      line: candidate.line, side: candidate.side, book: candidate.book, oddsAmerican: candidate.oddsAmerican,
      priceTimestamp: candidate.priceTimestamp, history: candidate.history, howItLoses: candidate.howItLoses,
      injuryEvidence: candidate.injuryEvidence, availabilityEvidence: candidate.availabilityEvidence,
      matchupEvidence: (candidate.researchContext?.evidence ?? []).map(item => ({ id: item.id, state: item.state,
        detail: item.detail, sourceRefs: item.sourceRefs, missingReasons: item.missingReasons })),
      nbaPrediction: candidate.nbaPrediction ? { expectedStat: candidate.nbaPrediction.expectedStat,
        expectedMinutes: candidate.nbaPrediction.expectedMinutes, minutesUncertainty: candidate.nbaPrediction.minutesUncertainty,
        statUncertainty: candidate.nbaPrediction.statUncertainty, sampleSize: candidate.nbaPrediction.sampleSize,
        probabilities: candidate.nbaPrediction.probabilities, validationStatus: candidate.nbaPrediction.validationStatus,
        reasons: candidate.nbaPrediction.reasons, contextMissing: candidate.nbaPrediction.contextMissing,
        opportunitiesUsed: candidate.nbaPrediction.opportunitiesUsed, expectedValuePercent: null,
        eligibleForReview: false, valueQualified: false } : null,
      modelFailure: candidate.modelFailure, historicalReplay: true, priceFreshness: 'STALE',
      currentRecommendation: false, prospectivePrediction: false })),
    preparation: { mode: 'ORIGINAL_CAPTURED_PREGAME', archivedEvidence: archivedMode,
      sourceObservations: snapshot.publicCaptures.map(({ url, sha256, completedAt }) => ({ url, sha256, observedAt: completedAt })),
      officialSources: snapshot.officialCaptures.map(({ url, sha256, observedAt, kind }) => ({ url, sha256, observedAt, kind })),
      historiesPrepared: evidence.histories.length, context: 'ORIGINAL_STRICT_PREPARED', playerMarketsRequested: playerMarkets,
      omittedNonPlayerMarkets: plan.markets.filter(market => !playerMarkets.includes(market)), eligibleContracts: eligible.length,
      processedContracts: selected.length, excluded: selection.excluded },
    finder: { gamesAnalyzed: result.gamesAnalyzed, propsAnalyzed: result.propsAnalyzed,
      booksAnalyzed: result.booksAnalyzed, candidates: result.nbaCandidates.length }, diagnostics,
    safeguards: { kernelNetworkDenied: true, kernelFileWritesDenied: true, paidRequests: 0, currentRecommendation: false } };
  const serialized = Buffer.from(JSON.stringify(report));
  assert.ok(serialized.length <= 512 * 1024 * 1024, 'HISTORICAL_REPORT_TOO_LARGE');
  console.log(JSON.stringify({ encoding: 'gzip-base64', payload: gzipSync(serialized, { level: 1 }).toString('base64') }));
}

if (process.argv[2] === '--isolated-child') {
  await verify();
} else {
  assert.ok(process.argv.length === 2 || process.argv[2] === '--finder' && process.argv.length <= 4
    && (process.argv.length === 3 || /^[1-9][0-9]*$/.test(process.argv[3])), 'INVALID_ARGUMENTS');
  assert.ok(existsSync('/usr/bin/sandbox-exec'), 'SANDBOX_REQUIRED');
  assert.equal(realpathSync(root), root, 'PRIVATE_DIRECTORY_INVALID');
  const child = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny network*)(deny file-write*)',
    process.execPath, fileURLToPath(import.meta.url), '--isolated-child', ...(process.argv[2] === '--finder' ? ['--finder', ...(process.argv[3] ? [process.argv[3]] : [])] : [])], {
    env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin', NODE_ENV: 'production',
      DEEPSIDE_PURCHASED_REPLAY_ID: runId, DEEPSIDE_PURCHASED_REPLAY_ROOT: root,
      DEEPSIDE_PURCHASED_PLAN_HASH: planHash, DEEPSIDE_PURCHASED_RECEIPT_HASH: receiptHash,
      DEEPSIDE_PURCHASED_EVIDENCE_HASH: evidenceHash,
      DEEPSIDE_PURCHASED_CLOCK_SCALE: process.env.DEEPSIDE_PURCHASED_CLOCK_SCALE ?? '0',
      DEEPSIDE_PURCHASED_PROFILE: process.env.DEEPSIDE_PURCHASED_PROFILE ?? '0',
      DEEPSIDE_PURCHASED_ARCHIVED: process.env.DEEPSIDE_PURCHASED_ARCHIVED ?? '0',
      ODDS_ALLOW_PAID_REFRESH: 'false', ODDS_AUTO_REFRESH: 'false', NBA_ODDS_AUTO_REFRESH: 'false' },
    encoding: 'utf8', timeout: 900000, maxBuffer: 128 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) throw new Error(`EVIDENCE_VERIFICATION_FAILED:${child.error?.code ?? child.signal ?? child.status}:${child.stderr.slice(-3000)}`);
  if (process.argv[2] !== '--finder') process.stdout.write(child.stdout);
  else {
    const encoded = JSON.parse(child.stdout.trim().split('\n').at(-1));
    assert.equal(encoded.encoding, 'gzip-base64', 'HISTORICAL_REPORT_ENCODING_INVALID');
    assert.equal(typeof encoded.payload, 'string', 'HISTORICAL_REPORT_ENCODING_INVALID');
    const compressed = Buffer.from(encoded.payload, 'base64');
    assert.equal(compressed.toString('base64'), encoded.payload, 'HISTORICAL_REPORT_ENCODING_INVALID');
    const report = JSON.parse(gunzipSync(compressed, { maxOutputLength: 512 * 1024 * 1024 }).toString('utf8'));
    report.generatedAt = new Date().toISOString();
    const bytes = Buffer.from(JSON.stringify(report));
    const reportHash = hash(bytes);
    const output = path.join(root, `research-${reportHash}.json`);
    writeFileSync(output, bytes, { flag: 'wx', mode: 0o600 });
    assert.equal(hash(readFileSync(output)), reportHash, 'RESEARCH_READBACK_FAILED');
    console.log(JSON.stringify({ status: report.status, output, reportHash, finder: report.finder,
      diagnostics: report.diagnostics,
      projections: report.historicalCandidates.filter(candidate => candidate.nbaPrediction?.expectedStat != null).length,
      probabilities: report.historicalCandidates.filter(candidate => candidate.nbaPrediction?.probabilities != null).length,
      paidRequests: 0 }));
  }
}