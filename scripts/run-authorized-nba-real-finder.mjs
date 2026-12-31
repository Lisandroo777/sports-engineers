import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { performance } from 'node:perf_hooks';
const stageTiming = {};
const markStage = (name, start) => { stageTiming[name] = Math.round(performance.now() - start); };

const root = process.cwd();
const dir = '/private/tmp/nba-authorized-2026-11-28-M7U91v';
const executionDir = process.argv[2];
if (!executionDir?.startsWith(dir + '/execution-') || fs.realpathSync(executionDir) !== executionDir) {
  throw new Error('NBA_REAL_FINDER_EXECUTION_DIR_REQUIRED');
}

const ts = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const base = new URL(specifier, context.parentURL);
      const candidates = [new URL(`${specifier}.ts`, context.parentURL), new URL('index.ts', base)];
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
    }
    if (specifier === '../../presentation' && context.parentURL?.endsWith('/lib/nba/prediction/gameLines/presentationBridge.ts')) {
      return { url: new URL('../lib/nba/presentation/index.ts', import.meta.url).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: ts.transpileModule(fs.readFileSync(new URL(url), 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});

process.env.THE_ODDS_API_KEY = '';
process.env.ODDS_API_KEY = '';
process.env.ODDS_AUTO_REFRESH = 'false';
process.env.NBA_ODDS_AUTO_REFRESH = 'false';
process.env.ODDS_ALLOW_PAID_REFRESH = 'false';
for (const key of ['OPENAI_API_KEY', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN', 'PAID_RESEARCH_OPERATOR_SECRET']) process.env[key] = '';
process.env.NBA_FULL_SLATE_PAID_RESEARCH = 'false';
process.env.NBA_PROSPECTIVE_COLLECTION_ENABLED = 'false';
process.env.PAID_RESEARCH_PRIVATE_DEPLOYMENT = 'false';

const plan = JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8'));
const preparedPath = process.argv[3]?.startsWith('--') ? undefined : process.argv[3];
if (preparedPath && (!preparedPath.startsWith('/private/tmp/') || fs.realpathSync(preparedPath) !== preparedPath)) {
  throw new Error('NBA_PREPARED_HISTORY_PATH_INVALID');
}
const prepared = preparedPath ? JSON.parse(fs.readFileSync(preparedPath, 'utf8')) : null;
if (prepared && !Array.isArray(prepared.preparedHistories)) throw new Error('NBA_PREPARED_HISTORY_INVALID');
const { runNBAFinderDeepSearch } = await import('../lib/finder/nbaEngine.ts');
const { nbaResearchReceiptToProps } = await import('../lib/nba/prediction/researchReceipt.ts');
const { nbaFinderCandidateToGeneric } = await import('../lib/ai/agent/tools.ts');
const { buildResearchSessionFromCandidates } = await import('../lib/ai/agent/session.ts');
const { buildNBAResearchPresentation, loadNBAEvidenceMatchups } = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');

const events = [];
const propsByEventId = {};
let actualCredits = 0;
let responseCount = 0;
const acquisitionParseStart = performance.now();
for (const file of fs.readdirSync(executionDir).filter(name => name.endsWith('.provider-response.json'))) {
  const row = JSON.parse(fs.readFileSync(path.join(executionDir, file), 'utf8'));
  const body = Buffer.from(row.bodyBase64, 'base64');
  const sha256 = crypto.createHash('sha256').update(body).digest('hex');
  if (row.httpStatus !== 200 || sha256 !== row.bodySha256) throw new Error('NBA_REAL_RECEIPT_INVALID');
  const data = JSON.parse(body.toString('utf8'));
  const game = plan.games.find(item => item.eventId === data.id);
  if (!game) throw new Error('NBA_REAL_RECEIPT_GAME_UNBOUND');
  actualCredits += row.actualCredits;
  responseCount += 1;
  const marketObservedAt = Object.fromEntries(plan.markets.map(market => [market, row.observedAt]));
  const receipt = { observedAt: row.observedAt, marketObservedAt, regions: ['us', 'us2'],
    requestedMarkets: plan.markets, data };
  const props = nbaResearchReceiptToProps(receipt,
    { id: data.id, tipoff: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team }, Date.now());
  events.push({ id: data.id, commenceTime: data.commence_time, homeTeam: data.home_team, awayTeam: data.away_team });
  propsByEventId[data.id] = props;
}
markStage('acquisitionParse', acquisitionParseStart);
if (responseCount !== plan.maximumRequests || actualCredits > 110) throw new Error('NBA_REAL_ACQUISITION_SCOPE_MISMATCH');

const finderExecutionStart = performance.now();
const summary = await runNBAFinderDeepSearch(plan.slateDate, {
  receiptProps: { events, propsByEventId, sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' },
  validationMaxGames: plan.games.length,
  validationGameIds: plan.games.map(game => game.gameId),
  researchMarkets: [...plan.markets],
  ...(prepared ? { preparedHistories: prepared.preparedHistories } : {}),
});
markStage('finderExecution', finderExecutionStart);

const manifestArg = process.argv.find(arg => arg.startsWith('--candidate-dir='));
if (manifestArg) {
  const candidateDir = manifestArg.slice('--candidate-dir='.length);
  if (!candidateDir.startsWith('/private/tmp/') || !fs.existsSync(candidateDir)
    || fs.realpathSync(candidateDir) !== candidateDir || fs.readdirSync(candidateDir).length) {
    throw new Error('NBA_REAL_FINDER_CANDIDATE_DIR_INVALID');
  }
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, 'pre-acquisition', 'bundle.json'), 'utf8'));
  if (bundle.planSha256 !== plan.planSha256 || bundle.slateDate !== plan.slateDate
    || !Array.isArray(bundle.bindings) || bundle.bindings.length !== plan.games.length) {
    throw new Error('NBA_REAL_FINDER_GAME_BINDINGS_INVALID');
  }
  const games = plan.games.map(game => {
    const matches = bundle.bindings.filter(binding => binding.gameId === game.gameId && binding.eventId === game.eventId
      && binding.scheduledStart === game.scheduledStart && binding.home?.name === game.home && binding.away?.name === game.away);
    if (matches.length !== 1) throw new Error(`NBA_REAL_FINDER_GAME_BINDING_INVALID:${game.gameId}`);
    return { gameId: game.gameId, eventId: game.eventId, scheduledStart: game.scheduledStart,
      teamIds: [matches[0].home.teamId, matches[0].away.teamId] };
  });
  const eligible = summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED'
    && candidate.nbaProjectionInput != null && candidate.nbaPrediction != null);
  const capturedAt = new Date().toISOString();
  const { adaptLocalResearchCandidates } = await import('../lib/nba/prediction/localResearchCandidateAdapter.ts');
  console.log(JSON.stringify({ stage: 'ADAPTING_REAL_FINDER_OUTPUT', capturedAt, finderCandidates: summary.nbaCandidates.length,
    eligibleCandidates: eligible.length, gamesAnalyzed: summary.gamesAnalyzed, paidRequestsAdditional: 0 }));
  const adapted = adaptLocalResearchCandidates({ candidates: eligible, games, capturedAt });
  fs.mkdirSync(path.join(candidateDir, 'candidates'), { mode: 0o700 });
  for (const candidate of adapted.candidates) fs.writeFileSync(path.join(candidateDir, 'candidates', candidate.file), candidate.bytes,
    { mode: 0o600, flag: 'wx' });
  fs.writeFileSync(path.join(candidateDir, 'research.json'), JSON.stringify(adapted.manifest, null, 2) + '\n',
    { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ status: 'REAL_FINDER_CANDIDATE_MANIFEST_CREATED', candidateDir, capturedAt,
    candidates: adapted.candidates.length, finderCandidates: summary.nbaCandidates.length, stageTiming }));
  process.exit(0);
}

const matched = summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null);
const generics = matched.map(nbaFinderCandidateToGeneric);
const session = buildResearchSessionFromCandidates({ sport: 'nba', date: plan.slateDate,
  queryIntent: 'Best NBA player props', candidates: generics,
  toolMeta: { gamesFound: summary.gamesAnalyzed, gamesScheduled: summary.gamesScheduled,
    propsFound: summary.propsAnalyzed, booksFound: summary.booksAnalyzed,
    candidatesFound: summary.nbaCandidates.length, cached: false, dataFreshnessSeconds: 0,
    budgetLimited: false } });
const now = Date.now();
const presentationStart = performance.now();
const matchups = await loadNBAEvidenceMatchups(session, events, now);
const presentation = buildNBAResearchPresentation(session, 'Best NBA player props', [], now, matchups.matchups);
markStage('presentation', presentationStart);

const reportDir = path.join(root, 'reports', 'nba-v2', `real-run-${new Date().toISOString().replaceAll(':', '-')}`);
fs.mkdirSync(reportDir, { recursive: true, mode: 0o700 });
const report = {
  status: 'REAL_DATA_FINDER_RESEARCH_COMPLETE',
  generatedAt: new Date(now).toISOString(), planSha256: plan.planSha256,
  scopeSha256: plan.approvalScope.scopeSha256, gamesAcquired: responseCount,
  marketsRequested: plan.markets, actualCredits, authorizedCredits: 110,
  candidateCount: summary.nbaCandidates.length, matchedCandidates: matched.length,
  preparedHistoryCandidates: summary.nbaCandidates.filter(candidate => candidate.preparedHistoryUsed).length,
  officialInjuryCandidates: summary.nbaCandidates.filter(candidate => candidate.nbaProjectionInput?.officialInjuryProvenance).length,
  officialInjuryStatuses: Object.fromEntries(['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'PROBABLE', 'AVAILABLE'].map(status => [status,
    summary.nbaCandidates.filter(candidate => candidate.nbaProjectionInput?.officialInjuryProvenance?.status === status).length])),
  officialOutExamples: summary.nbaCandidates.filter(candidate => candidate.nbaProjectionInput?.officialInjuryProvenance?.status === 'OUT')
    .slice(0, 5).map(candidate => ({ player: candidate.playerName, gameId: candidate.gameId,
      injury: candidate.nbaProjectionInput?.injury, expectedStat: candidate.nbaPrediction?.expectedStat,
      validationStatus: candidate.nbaPrediction?.validationStatus })),
  presentationOutcome: presentation.outcome, presentationPicks: presentation.picks.length,
  providerRequestsFromThisRun: 0,
  retainedProviderReceipts: responseCount,
  paidOddsRequestsAdditional: 0,
  modelValidationStatus: 'UNVALIDATED',
  sources: { receipts: 'The Odds API raw provider receipts', scheduleAndHistory: 'ESPN public endpoints',
    officialInjury: 'Pending independent latest-report verification; not yet attached unless verified',
    playerResearch: 'Existing ESPN-backed research context and history; missing evidence retained' },
  summary: {
    slateDate: summary.slateDate, analyzedAt: summary.analyzedAt, gamesAnalyzed: summary.gamesAnalyzed,
    gamesScheduled: summary.gamesScheduled, propsAnalyzed: summary.propsAnalyzed, booksAnalyzed: summary.booksAnalyzed,
    playerMatching: summary.playerMatching, marketSupport: summary.marketSupport,
    candidateIds: summary.nbaCandidates.map(candidate => candidate.id),
    matchedCandidateIds: matched.map(candidate => candidate.id),
  },
  session: { sport: session.sport, date: session.date, queryIntent: session.queryIntent,
    toolMeta: session.toolMeta, candidateCount: session.candidates.length,
    candidates: session.candidates.map(candidate => ({ candidateId: candidate.candidateId,
      playerId: candidate.playerId, player: candidate.player, team: candidate.team, opponent: candidate.opponent,
      market: candidate.marketKey, line: candidate.line, side: candidate.direction, book: candidate.book,
      odds: candidate.odds, projection: candidate.projection, uncertainty: candidate.projectionUncertainty,
      nbaPrediction: candidate.nbaPrediction ? { modelVersion: candidate.nbaPrediction.modelVersion,
        validationStatus: candidate.nbaPrediction.validationStatus, expectedStat: candidate.nbaPrediction.expectedStat,
        statUncertainty: candidate.nbaPrediction.statUncertainty, probabilities: candidate.nbaPrediction.probabilities,
        expectedValuePercent: candidate.nbaPrediction.expectedValuePercent,
        directionalEdge: candidate.nbaPrediction.directionalEdge,
        quoteStatus: candidate.nbaPrediction.quoteStatus, reliability: candidate.nbaPrediction.reliability } : null })) },
  presentation,
};
fs.writeFileSync(path.join(reportDir, 'real-finder-report.json'), `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' });

const snapshot = { version: 1, planSha256: plan.planSha256, slateDate: plan.slateDate,
  generatedAt: report.generatedAt, snapshotStatus: 'ACTIVE_SNAPSHOT',
  cardsSha256: crypto.createHash('sha256').update(JSON.stringify(presentation.picks)).digest('hex'),
  cards: presentation.picks, presentation };
const snapshotPath = path.join(reportDir, 'finder-snapshot.json');
const snapshotStart = performance.now();
const snapshotTemp = `${snapshotPath}.${crypto.randomUUID()}.tmp`;
fs.writeFileSync(snapshotTemp, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
fs.renameSync(snapshotTemp, snapshotPath);
markStage('snapshotWrite', snapshotStart);

console.log(JSON.stringify({ status: 'REAL_DATA_FINDER_RESEARCH_COMPLETE', reportDir, snapshotPath,
  gamesAcquired: responseCount, actualCredits, marketsRequested: plan.markets.length,
  candidates: summary.nbaCandidates.length, presentationOutcome: presentation.outcome,
  preparedHistoryCandidates: summary.nbaCandidates.filter(candidate => candidate.preparedHistoryUsed).length,
  officialInjuryCandidates: report.officialInjuryCandidates, officialInjuryStatuses: report.officialInjuryStatuses,
  officialOutExamples: report.officialOutExamples,
  presentationPicks: presentation.picks.length, paidRequestsAdditional: 0,
  modelValidationStatus: 'UNVALIDATED', stageTiming }, null, 2));
