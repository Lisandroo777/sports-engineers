import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire, registerHooks } from 'node:module';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// The parent copies only hash-verified retained artifacts into disposable
// storage. Both fresh-process replays run with kernel network/write denial.
const { DEEPSIDE_REPLAY_DIRECTORY: root, DEEPSIDE_REPLAY_PLAN: planKey,
  DEEPSIDE_REPLAY_RECEIPT: receiptKey, DEEPSIDE_REPLAY_EVIDENCE: evidenceKey } = process.env;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
for (const key of [planKey, receiptKey, evidenceKey]) assert.match(key ?? '', /^[a-f0-9]{64}$/, 'FIXTURE_HASH_INVALID');
if (process.argv.length === 2) {
  const source = process.env.DEEPSIDE_REPLAY_SOURCE_DIRECTORY;
  const purchases = join(process.env.HOME, 'Library/Application Support/DeepSide/private-purchases');
  assert.ok(source?.startsWith(purchases + sep) && realpathSync(source) === source, 'SOURCE_SCOPE_INVALID');
  assert.match(source.slice(purchases.length + 1).split(sep)[0], /^[a-f0-9-]{36}$/, 'SOURCE_SCOPE_INVALID');
  assert.ok(existsSync('/usr/bin/sandbox-exec'), 'SANDBOX_REQUIRED');
  const files = [['plan.json', planKey], ['receipt.json', receiptKey], [`evidence-${evidenceKey}.json`, evidenceKey]];
  const bytes = files.map(([name, key]) => {
    const path = join(source, name);
    assert.equal(realpathSync(path), path, 'SOURCE_SYMLINK_FORBIDDEN');
    const value = readFileSync(path);
    assert.equal(sha(value), key, 'FIXTURE_HASH_MISMATCH');
    return value;
  });
  const disposable = mkdtempSync('/private/tmp/deepside-receipt-replay-');
  const isolatedRoot = join(disposable, source.slice(purchases.length + 1).split(sep)[0]);
  try {
    mkdirSync(isolatedRoot, { mode: 0o700 });
    ['plan.json', 'receipt.json', 'evidence.json'].forEach((name, index) =>
      writeFileSync(join(isolatedRoot, name), bytes[index], { flag: 'wx', mode: 0o600 }));
    const outputs = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const child = spawnSync('/usr/bin/sandbox-exec', ['-p',
        '(version 1)(allow default)(deny network*)(deny file-write*)',
        process.execPath, fileURLToPath(import.meta.url), '--offline-child'], {
        env: { PATH: '/usr/bin:/bin', NODE_ENV: 'production',
          DEEPSIDE_REPLAY_DIRECTORY: isolatedRoot, DEEPSIDE_REPLAY_PLAN: planKey,
          DEEPSIDE_REPLAY_RECEIPT: receiptKey, DEEPSIDE_REPLAY_EVIDENCE: evidenceKey,
          ODDS_ALLOW_PAID_REFRESH: 'false', ODDS_AUTO_REFRESH: 'false', NBA_ODDS_AUTO_REFRESH: 'false' },
        encoding: 'utf8', timeout: 900000, maxBuffer: 1024 * 1024,
      });
      assert.ok(!child.error && child.status === 0,
        `OFFLINE_REPLAY_FAILED:${child.error?.code ?? child.signal ?? child.status}:${child.stderr?.slice(-2000)}`);
      outputs.push(JSON.parse(child.stdout.trim().split('\n').at(-1)));
    }
    assert.deepEqual(outputs[0], outputs[1], 'RESTART_REPLAY_MISMATCH');
    console.log(JSON.stringify({ ...outputs[0], freshProcessReplays: 2, restartVerified: true,
      kernelNetworkDenied: true, kernelFileWritesDenied: true, planKey, receiptKey, evidenceKey }));
  } finally {
    rmSync(disposable, { recursive: true, force: true });
  }
  process.exit(0);
}
assert.deepEqual(process.argv.slice(2), ['--offline-child'], 'INVALID_ARGUMENTS');
assert.ok(root && /^\/private\/tmp\/deepside-receipt-replay-[A-Za-z0-9]+\/[a-f0-9-]{36}$/.test(root), 'FIXTURE_SCOPE_INVALID');
function read(name, hash) {
  const bytes = readFileSync(join(root, name));
  assert.equal(sha(bytes), hash, 'FIXTURE_HASH_MISMATCH');
  return bytes;
}
globalThis.fetch = async () => { throw new Error('OFFLINE_NETWORK_FORBIDDEN'); };
const planBytes = read('plan.json', planKey);
const receiptBytes = read('receipt.json', receiptKey);
const evidenceBytes = read('evidence.json', evidenceKey);
const plan = JSON.parse(planBytes);
const envelope = JSON.parse(receiptBytes);
const asOf = Date.parse(envelope.bodyCompletedAt);
assert.ok(Number.isFinite(asOf) && asOf <= Date.now(), 'RECEIPT_TIME_INVALID');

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

const { NBA_SUPPORTED_PLAYER_PROP_MARKETS } = await import('../lib/nba/fullSlateScope.ts');
const { restoreNBAArchivedPublicEvidence, readNBAArchivedPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
const { readV1HistoricalSingleGameReceipt } = await import('../lib/nba/prediction/v1SingleGameReceipt.ts');
const { requireArchivedAcquisitionReadiness, selectPreparedReceiptProps } = await import('../lib/nba/prediction/v1PreparedAcquisitionReadiness.ts');
const { getNBAMarketMetadata } = await import('../lib/nba/oddsTypes.ts');
const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
const playerMarkets = plan.markets.filter(market => NBA_SUPPORTED_PLAYER_PROP_MARKETS.includes(market));
assert.ok(playerMarkets.length && plan.games?.length === 1, 'PLAYER_SCOPE_INVALID');
const token = await restoreNBAArchivedPublicEvidence(evidenceBytes, plan.slateDate, asOf);
const evidence = readNBAArchivedPublicEvidence(token, plan.slateDate);
const game = evidence.schedule.find(item => item.id === plan.games[0].gameId);
assert.ok(game && !game.completed && Date.parse(game.gameTime) === Date.parse(plan.games[0].scheduledStart), 'EVIDENCE_GAME_MISMATCH');
const archive = { read: async key => key === receiptKey ? receiptBytes : null,
  save: async () => { throw new Error('FIXTURE_WRITE_FORBIDDEN'); } };
const receipt = await readV1HistoricalSingleGameReceipt(archive, receiptKey, plan);
const readiness = requireArchivedAcquisitionReadiness(token, plan.slateDate, game.id, playerMarkets,
  plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2');
const selected = selectPreparedReceiptProps(receipt.props, readiness);
const result = await runNBAFinderDeepSearch(plan.slateDate, { strictPreparedEvidence: true, archivedPublicEvidence: token,
  validationGameIds: [game.id], validationMaxGames: 1, researchMarkets: playerMarkets,
  provisionalAvailability: plan.researchPolicy === 'PROVISIONAL_AVAILABILITY_V2',
  receiptProps: { sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT',
    events: [{ id: plan.games[0].eventId, homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam,
      commenceTime: plan.games[0].providerStart }], propsByEventId: { [plan.games[0].eventId]: selected } } });
assert.equal(result.gamesAnalyzed, 1, 'FINDER_GAME_MISMATCH');
assert.ok(result.nbaCandidates.length > 0 && result.nbaCandidates.every(candidate =>
  candidate.gameId === game.id && candidate.eventId === plan.games[0].eventId
  && candidate.historicalReplay === true && candidate.priceFreshness === 'STALE'
  && candidate.nbaPrediction?.eligibleForReview !== true && candidate.nbaPrediction?.valueQualified !== true
  && candidate.nbaPrediction?.expectedValuePercent == null), 'HISTORICAL_OUTPUT_INVALID');
let timestampMismatches = 0;
const raw = JSON.parse(Buffer.from(envelope.bodyBase64, 'base64').toString('utf8'));
for (const candidate of result.nbaCandidates) {
  const matches = selected.filter(prop => prop.eventId === candidate.eventId && prop.player === candidate.playerName
    && getNBAMarketMetadata(prop.sourceMarketKey)?.canonicalMarketKey === candidate.market
    && prop.line === candidate.line && prop.isAlternate === candidate.isAlternate
    && candidate.id.endsWith(`|${prop.sportsbookKey}`)
    && prop.sportsbookName === candidate.book
    && (candidate.side === 'over' ? prop.overOdds : prop.underOdds) === candidate.oddsAmerican);
  assert.ok(matches.length, 'RECEIPT_PRICE_PROVENANCE_INVALID');
  if (!matches.some(prop => prop.lastUpdate === candidate.priceTimestamp)) timestampMismatches += 1;
  const rawQuotes = raw.bookmakers.flatMap(book => (book.markets ?? []).flatMap(market => {
    const meta = getNBAMarketMetadata(market.key);
    if (!candidate.id.endsWith(`|${book.key}`) || book.title !== candidate.book
      || meta?.canonicalMarketKey !== candidate.market || meta.isAlternate !== candidate.isAlternate) return [];
    return (market.outcomes ?? []).filter(outcome => outcome.description === candidate.playerName
      && outcome.point === candidate.line && outcome.name?.toLowerCase() === candidate.side
      && outcome.price === candidate.oddsAmerican && market.last_update === candidate.priceTimestamp)
      .map(() => ({ book, market }));
  }));
  assert.ok(rawQuotes.length, 'RECEIPT_ORIGINAL_QUOTE_INVALID');
  assert.ok(Number.isFinite(Date.parse(candidate.priceTimestamp)) && Date.parse(candidate.priceTimestamp) <= asOf,
    'RECEIPT_QUOTE_TIME_INVALID');
  const input = candidate.nbaProjectionInput;
  if (input) {
    assert.equal(input.sportsbook, candidate.book, 'MODEL_BOOK_MISMATCH');
    assert.equal(input.americanOdds, candidate.oddsAmerican, 'MODEL_PRICE_MISMATCH');
    assert.equal(input.quoteTimestamp, candidate.priceTimestamp, 'MODEL_TIMESTAMP_MISMATCH');
    assert.ok(matches.some(prop => {
      const opposite = candidate.side === 'over' ? prop.underOdds : prop.overOdds;
      return opposite == null ? input.oppositeQuote == null : input.oppositeQuote?.americanOdds === opposite;
    }), 'MODEL_OPPOSITE_PAIR_MISMATCH');
    if (input.oppositeQuote) assert.ok(rawQuotes.some(({ market }) => (market.outcomes ?? []).some(outcome =>
      outcome.description === candidate.playerName && outcome.point === candidate.line
      && outcome.name?.toLowerCase() === input.oppositeQuote.direction
      && outcome.price === input.oppositeQuote.americanOdds
      && input.oppositeQuote.sportsbook === candidate.book
      && input.oppositeQuote.quoteTimestamp === market.last_update)), 'MODEL_OPPOSITE_QUOTE_INVALID');
  }
}
assert.equal(timestampMismatches, 0, 'RECEIPT_TIMESTAMP_MISMATCH');
assert.equal(new Set(result.nbaCandidates.map(candidate => candidate.id)).size,
  result.nbaCandidates.length, 'DUPLICATE_CANDIDATE');
console.log(JSON.stringify({ status: 'HISTORICAL_PLAYER_PROPS_ONLY', current: false, published: false,
  gameId: game.id, eventId: plan.games[0].eventId,
  homeTeam: receipt.expected.homeTeam, awayTeam: receipt.expected.awayTeam,
  receiptObservedAt: envelope.bodyCompletedAt,
  receiptLastChargeHeader: envelope.costHeaders?.['x-requests-last'] ?? null,
  ledgerChargeVerified: false,
  candidateDigest: sha(Buffer.from(JSON.stringify(result.nbaCandidates.map(candidate => ({
    id: candidate.id, book: candidate.book, line: candidate.line, side: candidate.side,
    odds: candidate.oddsAmerican, timestamp: candidate.priceTimestamp,
    oppositeQuote: candidate.nbaProjectionInput?.oppositeQuote, prediction: candidate.nbaPrediction,
  }))))),
  playerMarketsRequested: playerMarkets.length, omittedNonPlayerMarkets: plan.markets.length - playerMarkets.length,
  candidates: result.nbaCandidates.length, projections: result.nbaCandidates.filter(candidate =>
    candidate.nbaPrediction?.expectedStat != null).length, selectedProps: selected.length,
  receiptPriceTimestampMismatches: timestampMismatches, paidRequests: 0 }));
