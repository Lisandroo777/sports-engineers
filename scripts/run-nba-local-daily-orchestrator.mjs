import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sameLocalSlateTeam } from '../lib/nba/prediction/localSlateTeamIdentity.ts';
import { captureNBAV1Run } from './nba-v1-durable-capture.mjs';
import { processNBAV1Outcomes } from './nba-v1-outcome-processor.mjs';

const fail = (code, detail) => { throw new Error(`NBA_ORCHESTRATOR_${code}${detail ? `:${detail}` : ''}`); };
const args = process.argv.slice(2);
const planArg = args.find(value => value.startsWith('--plan-dir='));
const receiptArg = args.find(value => value.startsWith('--execution-dir='));
const candidateArg = args.find(value => value.startsWith('--candidate-dir='));
const injuryArg = args.find(value => value.startsWith('--injury-overlay='));
const pdfArg = args.find(value => value.startsWith('--injury-pdf='));
const outputArg = args.find(value => value.startsWith('--output-dir='));
const preparedArg = args.find(value => value.startsWith('--prepared-history='));
const recoverLock = args.includes('--recover-lock');
const finderOnly = args.includes('--finder-only');
if (!planArg || !receiptArg || !outputArg || (!finderOnly && (!candidateArg || !injuryArg || !pdfArg))
  || (finderOnly && (candidateArg || injuryArg || pdfArg))
  || args.length !== (finderOnly ? 4 : 6) + Number(recoverLock) + Number(Boolean(preparedArg))
  || process.env.VERCEL || process.env.NODE_ENV === 'production') fail('MODE_INVALID');

const planDir = planArg.slice('--plan-dir='.length);
const executionDir = receiptArg.slice('--execution-dir='.length);
const candidateDir = candidateArg?.slice('--candidate-dir='.length);
const injuryOverlay = injuryArg?.slice('--injury-overlay='.length);
const injuryPdf = pdfArg?.slice('--injury-pdf='.length);
const outputDir = outputArg.slice('--output-dir='.length);
const preparedHistory = preparedArg?.slice('--prepared-history='.length) ?? '';
for (const dir of [planDir, executionDir, ...(candidateDir ? [candidateDir] : [])]) {
  if (!dir.startsWith('/private/tmp/') || realpathSync(dir) !== dir) fail('ISOLATED_PATH_REQUIRED');
}
if (!outputDir.startsWith('/private/tmp/') || path.dirname(outputDir).startsWith('/') === false) fail('ISOLATED_PATH_REQUIRED');
if (!existsSync(path.dirname(outputDir)) || realpathSync(path.dirname(outputDir)) !== path.dirname(outputDir)) fail('ISOLATED_PATH_REQUIRED');
if (!existsSync(outputDir)) mkdirSync(outputDir, { recursive: true, mode: 0o700 });
if (realpathSync(outputDir) !== outputDir) fail('ISOLATED_PATH_REQUIRED');

for (const source of finderOnly ? [] : [injuryOverlay, injuryPdf]) {
  if (!source.startsWith('/private/tmp/') || realpathSync(source) !== source
    || !lstatSync(source).isFile() || lstatSync(source).nlink !== 1) fail('INJURY_SOURCE_INVALID');
}
if (preparedArg && (!preparedHistory.startsWith('/private/tmp/') || realpathSync(preparedHistory) !== preparedHistory
  || !lstatSync(preparedHistory).isFile() || lstatSync(preparedHistory).nlink !== 1)) fail('PREPARED_HISTORY_INVALID');

const digest = value => createHash('sha256').update(value).digest('hex');
const syncDir = directory => {
  const fd = openSync(directory, constants.O_RDONLY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
};
const plan = JSON.parse(readFileSync(path.join(planDir, 'plan.json'), 'utf8'));
const { planSha256, ...unsigned } = plan;
const { scopeSha256, ...unsignedScope } = plan.approvalScope ?? {};
if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '') || digest(JSON.stringify(unsigned)) !== planSha256
  || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.paidAuthorization !== 'NOT_GRANTED'
  || !/^[a-f0-9]{64}$/.test(scopeSha256 ?? '') || digest(JSON.stringify(unsignedScope)) !== scopeSha256
  || plan.maximumRequests !== plan.games?.length
  || plan.expectedCredits !== plan.games.length * plan.markets.length * plan.regions.length
  || !Number.isSafeInteger(plan.maximumRequests) || plan.maximumRequests < 1 || plan.maximumRequests > 30
  || !/^\d{4}-\d{2}-\d{2}$/.test(plan.slateDate ?? '')
  || new Set(plan.games.map(game => game.eventId)).size !== plan.maximumRequests
  || plan.games.some(game => !/^[a-f0-9]{32}$/.test(game.eventId))) fail('PLAN_INVALID');
const scopedEvents = plan.games.map(({ gameId, eventId, home, away, scheduledStart, providerStart }) => ({ gameId, eventId, home, away,
  ...(scheduledStart ? { scheduledStart } : {}), providerStart }))
  .sort((left, right) => left.eventId.localeCompare(right.eventId));
if (JSON.stringify(scopedEvents) !== JSON.stringify(plan.approvalScope.events)
  || plan.approvalScope.slateDate !== plan.slateDate
  || JSON.stringify(plan.approvalScope.markets) !== JSON.stringify(plan.markets)
  || JSON.stringify(plan.approvalScope.regions) !== JSON.stringify(plan.regions)
  || plan.approvalScope.oddsFormat !== plan.oddsFormat
  || plan.approvalScope.requestCount !== plan.maximumRequests
  || plan.approvalScope.expectedCredits !== plan.expectedCredits) fail('PLAN_SCOPE_INVALID');

const lock = path.join(outputDir, '.nba-orchestrator.lock');
const recoveryLock = path.join(outputDir, '.nba-orchestrator-recovery.lock');
if (recoverLock) {
  let recoveryFd;
  try { recoveryFd = openSync(recoveryLock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
  catch { fail('RECOVERY_LOCKED'); }
  try {
    if (existsSync(lock)) {
      const info = lstatSync(lock);
      if (!info.isFile() || info.nlink !== 1) fail('LOCK_RECOVERY_UNSAFE');
      let owner;
      try { owner = JSON.parse(readFileSync(lock, 'utf8')); } catch { fail('LOCK_RECOVERY_UNSAFE'); }
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 1 || typeof owner.token !== 'string') fail('LOCK_RECOVERY_UNSAFE');
      try { process.kill(owner.pid, 0); fail('LOCK_OWNER_ALIVE'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      if (lstatSync(lock).ino !== info.ino) fail('LOCK_RECOVERY_UNSAFE');
      rmSync(lock);
      syncDir(outputDir);
    }
  } finally { closeSync(recoveryFd); rmSync(recoveryLock); }
}
let lockFd;
try { lockFd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
catch { fail('LOCKED'); }
const lockInode = lstatSync(lock).ino;
writeSync(lockFd, JSON.stringify({ pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString() }));
fsyncSync(lockFd);
syncDir(outputDir);

const statePath = path.join(outputDir, 'workflow-state.json');
const stages = ['DISCOVER', 'ACQUIRE', 'RESEARCH', 'AVAILABILITY', 'EVALUATE_LINES', 'BUILD_CARDS', 'REFRESH_FINDER', 'TRACK_OUTCOMES'];
let previousHash = '0'.repeat(64);
let completed = [];
let activeStage = null;
let stageStarted = null;
let stateReady = false;

const writeState = (stage, status, detail, extra = {}) => {
  const finishedAt = new Date().toISOString();
  const startedAt = activeStage === stage ? stageStarted : finishedAt;
  completed = [...completed.filter(item => item.stage !== stage), { stage, status, detail, startedAt, finishedAt,
    durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt)), ...extra }]
    .sort((left, right) => stages.indexOf(left.stage) - stages.indexOf(right.stage));
  const unsignedState = { version: 2, planSha256, previousHash, completed };
  const hash = digest(JSON.stringify(unsignedState));
  const state = { ...unsignedState, hash };
  const temp = path.join(outputDir, `workflow-state-${randomUUID()}.tmp`);
  const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    const bytes = Buffer.from(`${JSON.stringify(state, null, 2)}\n`);
    let offset = 0;
    while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(temp, statePath);
  chmodSync(statePath, 0o600);
  syncDir(outputDir);
  previousHash = hash;
  if (status !== 'running' && activeStage === stage) { activeStage = null; stageStarted = null; }
};
const startStage = (stage, detail) => { activeStage = stage; stageStarted = new Date().toISOString(); writeState(stage, 'running', detail); };

const hashFile = file => {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || realpathSync(file) !== file) fail('INPUT_FILE_UNSAFE', file);
  return digest(readFileSync(file));
};
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sourceFiles = directory => readdirSync(directory, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))
  .flatMap(entry => entry.isDirectory() ? sourceFiles(path.join(directory, entry.name))
    : entry.isFile() && /\.(ts|js|mjs|json)$/.test(entry.name) ? [path.join(directory, entry.name)] : []);
const inputFingerprint = () => {
  if (finderOnly) {
    const files = [path.join(planDir, 'plan.json'), ...plan.games.map(game => path.join(executionDir, `${game.eventId}.provider-response.json`)),
      path.join(root, 'scripts', 'run-nba-offline-finder.mjs'), path.join(root, 'package-lock.json'),
      ...sourceFiles(path.join(root, 'lib', 'nba')), ...sourceFiles(path.join(root, 'lib', 'finder'))];
    return digest(JSON.stringify({ node: process.version, files: files.map(file => [file, hashFile(file)]) }));
  }
  const manifestPath = path.join(candidateDir, 'research.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!Array.isArray(manifest.candidates) || manifest.candidates.length === 0) fail('RESEARCH_INVALID');
  const candidateFiles = manifest.candidates.map(item => {
    if (typeof item.file !== 'string' || path.basename(item.file) !== item.file) fail('RESEARCH_INVALID');
    const file = path.join(candidateDir, 'candidates', item.file);
    if (hashFile(file) !== item.sha256) fail('RESEARCH_INVALID');
    return file;
  });
  const files = [path.join(planDir, 'plan.json'), manifestPath, ...candidateFiles, injuryOverlay, injuryPdf,
    ...plan.games.map(game => path.join(executionDir, `${game.eventId}.provider-response.json`)),
    path.join(root, 'scripts', 'build-local-nba-priced-research-cards.mjs'), path.join(root, 'package-lock.json'),
    ...sourceFiles(path.join(root, 'lib', 'nba'))];
  return digest(JSON.stringify({ node: process.version, files: files.map(file => [file, hashFile(file)]) }));
};

let builderDir;
try {
  let priorCompleted = [];
  if (existsSync(statePath)) {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    const unsignedState = { version: state.version, planSha256: state.planSha256,
      previousHash: state.previousHash, completed: state.completed };
    if (state.version !== 2 || !/^[a-f0-9]{64}$/.test(state.previousHash ?? '')
      || !Array.isArray(state.completed) || state.planSha256 !== planSha256
      || !/^[a-f0-9]{64}$/.test(state.hash ?? '') || digest(JSON.stringify(unsignedState)) !== state.hash) fail('STATE_REUSE_INVALID');
    priorCompleted = state.completed;
    previousHash = state.hash;
  }
  completed = [];
  stateReady = true;
  writeState('DISCOVER', 'deferred', 'Using supplied plan; discovery was not executed or independently verified');

  const cardsDir = path.join(outputDir, 'cards');
  mkdirSync(cardsDir, { recursive: true, mode: 0o700 });
  if (realpathSync(cardsDir) !== cardsDir) fail('OUTPUT_PATH_UNSAFE');
  syncDir(outputDir);

  let injury;
  if (!finderOnly) {
  startStage('AVAILABILITY', 'Checking supplied injury metadata');
  const rawInjury = JSON.parse(readFileSync(injuryOverlay, 'utf8'));
  injury = rawInjury.schema === 'deepside-nba-injury-identity-binding/1'
    ? { sourceSha256: rawInjury.injurySource?.sha256, reportTime: rawInjury.injurySource?.reportTime,
      sourceUrl: rawInjury.injurySource?.url }
    : rawInjury.schema === 'deepside-current-official-injury-binding/1'
      ? { sourceSha256: rawInjury.source?.sha256, reportTime: rawInjury.source?.reportedAt,
        sourceUrl: rawInjury.source?.url }
    : rawInjury;
  if (!/^[a-f0-9]{64}$/.test(injury.sourceSha256 ?? '') || !Number.isFinite(Date.parse(injury.reportTime))
    || typeof injury.sourceUrl !== 'string' || !injury.sourceUrl.trim()) fail('INJURY_OVERLAY_HASH');
  writeState('AVAILABILITY', 'deferred', 'Offline injury metadata is unverified; player availability remains unknown');
  }

  startStage('ACQUIRE', 'Verifying scoped retained response receipts; no acquisition is dispatched');
  const expectedReceiptNames = plan.games.map(game => `${game.eventId}.provider-response.json`).sort();
  const presentReceiptNames = readdirSync(executionDir).filter(name => name.endsWith('.provider-response.json')).sort();
  if (JSON.stringify(expectedReceiptNames) !== JSON.stringify(presentReceiptNames)) fail('RECEIPT_SET_INVALID');
  const receipts = [];
  for (const game of plan.games) {
    const receiptPath = path.join(executionDir, `${game.eventId}.provider-response.json`);
    if (!existsSync(receiptPath)) fail('RECEIPT_MISSING', game.eventId);
    hashFile(receiptPath);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    const body = Buffer.from(receipt.bodyBase64, 'base64');
    if (receipt.eventId !== game.eventId || receipt.planSha256 !== planSha256
      || !Number.isInteger(receipt.actualCredits) || receipt.actualCredits < 0 || receipt.actualCredits > game.expectedCredits
      || receipt.httpStatus !== 200 || receipt.requestPath !== game.path
      || digest(body) !== receipt.bodySha256) fail('RECEIPT_INVALID', game.eventId);
    const payload = JSON.parse(body.toString('utf8'));
    if (payload.id !== game.eventId || payload.sport_key !== 'basketball_nba'
      || !sameLocalSlateTeam(payload.home_team, game.home) || !sameLocalSlateTeam(payload.away_team, game.away)
      || Date.parse(payload.commence_time) !== Date.parse(game.providerStart)) fail('RECEIPT_IDENTITY', game.eventId);
    if (!Array.isArray(payload.bookmakers) || payload.bookmakers.some(book => !Array.isArray(book.markets))) fail('RECEIPT_INVALID', game.eventId);
    const markets = new Set(payload.bookmakers.flatMap(book => book.markets.map(market => market.key)));
    if ([...markets].some(market => !plan.markets.includes(market))) fail('MARKET_OUT_OF_SCOPE', game.eventId);
    receipts.push({ eventId: game.eventId, bodySha256: receipt.bodySha256, actualCredits: receipt.actualCredits });
  }
  writeState('ACQUIRE', 'verified', `${receipts.length} retained receipts passed hash, scope, and identity checks; no acquisition was executed`);
  const fingerprint = inputFingerprint();
  let cardCount = 0;
  let lineCount = 0;
  let reused = false;
  if (!finderOnly) {
  startStage('RESEARCH', 'Checking local candidate manifest and content hashes');
  writeState('RESEARCH', 'verified', 'Supplied candidate files are hash-bound; research acquisition was not executed', { inputSha256: fingerprint });
  startStage('EVALUATE_LINES', 'Running the existing offline priced-card builder');
  const builder = fileURLToPath(new URL('./build-local-nba-priced-research-cards.mjs', import.meta.url));
  const reportTarget = path.join(cardsDir, 'priced-cards.json');
  const previousCards = priorCompleted.find(item => item.stage === 'BUILD_CARDS' && item.status === 'passed'
    && item.inputSha256 === fingerprint && /^[a-f0-9]{64}$/.test(item.outputSha256 ?? ''));
  let reportCandidates;
  if (previousCards && existsSync(reportTarget) && hashFile(reportTarget) === previousCards.outputSha256) {
    reportCandidates = reportTarget;
    reused = true;
  } else {
    builderDir = path.join(outputDir, `builder-${randomUUID()}`);
    mkdirSync(builderDir, { mode: 0o700 });
    const execution = spawnSync(process.execPath, [builder, candidateDir, planDir, executionDir, injuryOverlay, injuryPdf], {
      cwd: builderDir, encoding: 'utf8', timeout: 300000, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'development' },
    });
    if (execution.error || execution.status !== 0) fail('CARD_BUILDER_FAILED', execution.error?.message ?? execution.stderr?.slice(-2000));
    reportCandidates = path.join(builderDir, 'reports', `AGENT_3A_NBA_PRICED_CANDIDATES_${plan.slateDate}.json`);
    if (!existsSync(reportCandidates) || realpathSync(reportCandidates) !== reportCandidates) fail('CARD_REPORT_MISSING');
    if (inputFingerprint() !== fingerprint) fail('INPUT_CHANGED_DURING_EXECUTION');
  }
  const report = JSON.parse(readFileSync(reportCandidates, 'utf8'));
  if (!Array.isArray(report.allPricedResearchCards) || report.allPricedResearchCards.length < 1
    || !Array.isArray(report.receipts) || report.receipts.length !== plan.maximumRequests
    || report.v1 !== 'UNVALIDATED') fail('CARD_REPORT_INVALID');
  if (report.planSha256 !== planSha256 || report.approvalScopeSha256 !== scopeSha256
    || report.injuryReport?.sourceSha256 !== injury.sourceSha256
    || report.injuryReport?.reportTime !== injury.reportTime || report.injuryReport?.sourceUrl !== injury.sourceUrl
    || receipts.some(receipt => report.receipts.filter(item => item.eventId === receipt.eventId
      && item.bodySha256 === receipt.bodySha256 && item.actualCredits === receipt.actualCredits).length !== 1)) fail('CARD_REPORT_BINDING_INVALID');
  writeState('EVALUATE_LINES', 'passed', reused ? 'Reused verified output from a previous builder execution' : 'Offline card builder evaluated retained receipts and produced a bound report', { inputSha256: fingerprint, reused });
  startStage('BUILD_CARDS', reused ? 'Verifying existing card artifact' : 'Staging verified card artifact');
  if (!reused) {
    const reportBytes = readFileSync(reportCandidates);
    const temp = path.join(cardsDir, `priced-cards-${randomUUID()}.tmp`);
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { let offset = 0; while (offset < reportBytes.length) offset += writeSync(fd, reportBytes, offset, reportBytes.length - offset); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temp, reportTarget);
    syncDir(cardsDir);
    rmSync(builderDir, { recursive: true });
    builderDir = undefined;
  }
  cardCount = report.allPricedResearchCards.length;
  lineCount = report.allPricedResearchCards.reduce((sum, card) => sum + (card.lineMenu?.length ?? 0), 0);
  writeState('BUILD_CARDS', 'passed', `${cardCount} research cards and ${lineCount} line entries verified`,
    { inputSha256: fingerprint, outputSha256: hashFile(reportTarget), reused });
  } else {
    writeState('RESEARCH', 'deferred', 'Public player preparation runs inside the Finder process');
    writeState('EVALUATE_LINES', 'deferred', 'The Finder evaluates acquired receipts directly');
    writeState('BUILD_CARDS', 'deferred', 'Finder presentation is published directly');
  }
  startStage('REFRESH_FINDER', 'Running the real Finder with network access denied');
  const finderDir = path.join(outputDir, `finder-${randomUUID()}`);
  mkdirSync(finderDir, { mode: 0o700 });
  const snapshot = path.join(finderDir, 'finder-snapshot.json');
  const finderResult = path.join(finderDir, 'finder-result.json');
  const preparedSha256 = preparedHistory ? hashFile(preparedHistory) : null;
  const syntheticFinder = process.env.NODE_ENV === 'test' && process.env.NBA_SYNTHETIC_FINDER_FIXTURE === '1';
  const finder = spawnSync(process.execPath, [...(syntheticFinder ? ['--import', path.join(root, 'scripts', 'nba-finder-synthetic-client.test-helper.mjs')] : []),
    path.join(root, 'scripts', 'run-nba-offline-finder.mjs'),
    planDir, executionDir, preparedHistory, snapshot, finderResult, ...(process.env.NODE_ENV === 'test' ? [] : ['--prepare-public'])], {
    cwd: finderDir, encoding: 'utf8', timeout: 300000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH ?? '', NODE_ENV: syntheticFinder ? 'test' : 'development',
      ...(syntheticFinder ? { NBA_SYNTHETIC_FINDER_FIXTURE: '1' } : {}), ODDS_AUTO_REFRESH: 'false',
      NBA_ODDS_AUTO_REFRESH: 'false', ODDS_ALLOW_PAID_REFRESH: 'false', NBA_FULL_SLATE_PAID_RESEARCH: 'false',
      NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false', PAID_RESEARCH_PRIVATE_DEPLOYMENT: 'false' },
  });
  if (finder.error || finder.status !== 0) fail('FINDER_FAILED', finder.error?.message ?? finder.stderr?.slice(-2000));
  if (inputFingerprint() !== fingerprint || (preparedHistory && hashFile(preparedHistory) !== preparedSha256)) fail('INPUT_CHANGED_DURING_EXECUTION');
  const finderSummary = JSON.parse(readFileSync(finderResult, 'utf8'));
  if (!Number.isSafeInteger(finderSummary.picks) || finderSummary.picks < 0) fail('FINDER_RESULT_INVALID');
  if (finderOnly) { cardCount = finderSummary.picks; lineCount = finderSummary.usableReceiptProps; }
  if (finderSummary.publicInjuryGames > 0) writeState('AVAILABILITY', 'verified',
    'Finder public preparation authenticated official injury reports and roster identities; the separate offline card overlay remains unverified',
    { games: finderSummary.publicInjuryGames, injuryReports: finderSummary.injuryReports });
  let capture = null;
  if (finderSummary.predictions > 0 || finderSummary.picks > 0) {
    const captureDirectory = process.env.NBA_V1_DURABLE_CAPTURE_DIR;
    if (!captureDirectory) fail('DURABLE_CAPTURE_REQUIRED');
    capture = await captureNBAV1Run({ directory: captureDirectory, planPath: path.join(planDir, 'plan.json'), executionDir,
      recordsPath: path.join(finderDir, 'finder-original-records.jsonl.gz'), sourcesPath: path.join(finderDir, 'finder-public-sources.json'),
      recordsSha256: finderSummary.recordsSha256, sourcesSha256: finderSummary.sourcesSha256 });
  }
  if (finderSummary.picks === 0) {
    writeState('REFRESH_FINDER', 'deferred', 'Finder returned no presentation picks; prior publication was not replaced',
      { ...finderSummary, preparedSha256, capture, snapshotSha256: hashFile(snapshot) });
  } else {
  const publication = spawnSync(process.execPath, [path.join(root, 'scripts', 'publish-nba-compact-presentation.mjs'),
    snapshot, path.join(outputDir, 'finder-compact-pointer.json')], {
    cwd: finderDir, encoding: 'utf8', timeout: 30000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'development' },
  });
  if (publication.error || publication.status !== 0) fail('COMPACT_PUBLICATION_FAILED', publication.error?.message ?? publication.stderr?.slice(-2000));
  const compact = JSON.parse(publication.stdout);
  writeState('REFRESH_FINDER', 'partial', 'Real Finder and local compact publisher ran offline with prepared public evidence; historical quotes remain research-only',
    { ...finderSummary, preparedSha256, capture, publicationMs: compact.processingMs, snapshotSha256: hashFile(snapshot), compactSha256: compact.compactSha256 });
  }

  startStage('TRACK_OUTCOMES', 'Checking preserved V1 runs for public final outcomes');
  const captureRoot = process.env.NBA_V1_DURABLE_CAPTURE_DIR;
  let outcomeResults = [];
  if (!captureRoot || !existsSync(captureRoot)) {
    writeState('TRACK_OUTCOMES', 'deferred', 'No configured V1 capture directory; no outcomes were fabricated.');
  } else {
    for (const name of readdirSync(captureRoot).filter(value => /^nba-v1-[a-f0-9]{64}$/.test(value)).sort()) {
      try {
        const result = await processNBAV1Outcomes({ runDirectory: path.join(captureRoot, name),
          outcomeDirectory: path.join(captureRoot, 'outcomes', name) });
        outcomeResults.push({ run: name, status: result.status, report: result.report });
      } catch { outcomeResults.push({ run: name, status: 'UNAVAILABLE' }); }
    }
    writeState('TRACK_OUTCOMES', outcomeResults.some(result => ['UNAVAILABLE', 'CONFLICT'].includes(result.status)) ? 'partial'
      : outcomeResults.length && outcomeResults.every(result => result.status === 'PENDING') ? 'deferred' : 'passed',
      'Processed preserved V1 runs; results are statistical only and sportsbook settlement remains unverified.', { results: outcomeResults });
  }
  console.log(JSON.stringify({ status: 'LOCAL_RESEARCH_BUILT_FINDER_PARTIAL_OUTCOMES_PENDING', planSha256, outputDir,
    stages: completed, cards: cardCount, lineEntries: lineCount, receipts: receipts.length, reused,
    paidRequests: 0, providerCreditsObserved: receipts.reduce((sum, receipt) => sum + receipt.actualCredits, 0),
    validatedPicks: 0, outcomesTracked: outcomeResults.some(result => result.status === 'CREATED' || result.status === 'UNCHANGED') }, null, 2));
} catch (error) {
  if (activeStage) writeState(activeStage, 'failed', String(error.message).slice(0, 2000));
  if (stateReady) for (const stage of stages) {
    if (!completed.some(item => item.stage === stage)) writeState(stage, 'blocked', 'A prerequisite failed; this stage was not executed');
  }
  throw error;
} finally {
  if (builderDir) { try { rmSync(builderDir, { recursive: true, force: true }); } catch { } }
  closeSync(lockFd);
  try { if (lstatSync(lock).ino === lockInode) { rmSync(lock); syncDir(outputDir); } } catch { }
}
