import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { TARGET, PAID_PATH, sha256, verifyManifest, requirePregame, requireProviderEvent,
  assertIsolatedEnvironment, assertLocalDirectory, createBoundary, createPreflightDiagnostics,
  createPlayerHistoryPool, restrictQuotesToEligiblePlayers, assertBrokerOperation, auditSavedPlayerPoints,
  retainedInputCheckpoint, summarizeAvailabilityEvidence, validateOfficialArchive,
  approvedRunLockPath, claimApprovedRun } from './isolated-nba-test-safety.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifestPath = resolve(root, 'reports/AGENT_3A_ISOLATED_EXECUTION_MANIFEST.json');
const load = () => ({ bytes: readFileSync(manifestPath), manifest: JSON.parse(readFileSync(manifestPath, 'utf8')) });
const cleanEnvironment = key => ({ PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: tmpdir(), TMPDIR: tmpdir(),
  NODE_ENV: 'development', THE_ODDS_API_KEY: key ?? '', ODDS_AUTO_REFRESH: 'false', ODDS_ALLOW_PAID_REFRESH: 'false',
  NBA_ODDS_AUTO_REFRESH: 'false', NBA_FULL_SLATE_PAID_RESEARCH: 'false', NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false' });

export async function processIsolatedResponse({ data, observedAt, identityEvidence, playerPool, deps,
  save = () => {}, healthy = () => {}, now = Date.now }) {
  save('original-response.json', { observedAt, data });
  assert.ok(now() < Date.parse(TARGET.tipoff), 'TARGET_STARTED');
  const quoteAudit = auditSavedPlayerPoints(data, identityEvidence);
  save('quote-identity-audit.json', quoteAudit);
  assert.ok(quoteAudit.eventVerified && quoteAudit.verified.length > 0, 'NO_VERIFIED_QUOTES_REMAIN');
  const normalize = name => name.toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
  const quoteIdentities = new Map(quoteAudit.identities.filter(row => row.status === 'VERIFIED').map(row => [
    normalize(row.providerName), { id: row.playerId } ]));
  const receipt = { observedAt, regions: ['us', 'us2'], requestedMarkets: ['player_points'],
    data: restrictQuotesToEligiblePlayers(quoteAudit.filtered, quoteIdentities, playerPool) };
  const quotes = deps.receiptModule.normalizeNBAResearchReceipt(receipt, { id: TARGET.eventId, tipoff: TARGET.providerTipoff,
    homeTeam: TARGET.home, awayTeam: TARGET.away }, { marketIds: ['player_points'], sides: ['over', 'under'], ranking: 'BEST' }, now());
  assert.ok(quotes.length, 'NO_FRESH_VALID_QUOTES_STOP');
  await deps.receiptModule.storeNBAResearchReceipt(receipt);
  await deps.cache.writePersistentCache('https://api.the-odds-api.com/v4/sports/basketball_nba/events', [
    { id: TARGET.eventId, home_team: TARGET.home, away_team: TARGET.away, commence_time: TARGET.providerTipoff } ], now() + 300000);
  const summary = await deps.client.withCachedOddsOnly(() => deps.finder.runNBAFinderDeepSearch(TARGET.date, {
    gameLines: true, researchMarkets: ['player_points'], validationGameIds: [TARGET.gameId], validationMaxGames: 1 }));
  healthy();
  if (deps.adaptNBAAgent2Context) for (const candidate of summary.nbaCandidates) {
    const input = candidate.nbaProjectionInput;
    if (!input?.researchContext) continue;
    const effective = deps.adaptNBAAgent2Context({ researchContext: input.researchContext, intelligenceSnapshot: input.intelligenceSnapshot,
      playerId: input.playerId, teamId: input.teamId, gameId: input.targetGameId, targetTipoff: input.targetTipoff,
      targetSeason: input.targetSeason, targetPhase: input.targetPhase, market: input.market });
    if (effective) candidate.injuryEvidence = effective.injury;
  }
  save('finder-output.json', summary);
  for (const candidate of summary.nbaCandidates) if (candidate.nbaPrediction) {
    assert.ok(candidate.nbaProjectionInput, 'MODEL_ORIGINAL_INPUT_MISSING');
  }
  const stored = deps.session.buildResearchSessionFromCandidates({ sport: 'nba', date: TARGET.date,
    queryIntent: 'Best NBA player points research', candidates: summary.nbaCandidates.filter(row => row.playerMatch === 'MATCHED' && row.eliteAnalysis)
      .map(deps.tools.nbaFinderCandidateToGeneric), toolMeta: { gamesFound: summary.gamesAnalyzed, gamesScheduled: 1,
      propsFound: summary.propsAnalyzed, booksFound: summary.booksAnalyzed, candidatesFound: summary.nbaCandidates.length,
      cached: true, dataFreshnessSeconds: 0, budgetLimited: summary.budgetLimited } });
  stored.modeledGames = [];
  stored.gameCandidates = [];
  stored.nbaPresentationResearch = deps.bridge.unclassifiedNBAPropResearch(summary.nbaCandidates);
  save('research-session.json', stored);
  const proofs = await deps.bridge.loadNBAEvidenceMatchups(stored, [{ id: TARGET.eventId, homeTeam: TARGET.home,
    awayTeam: TARGET.away, commenceTime: TARGET.providerTipoff }]);
  const results = {};
  const fullPresentations = {};
  for (const [mode, query] of [['BEST', 'Best NBA research'], ['MOST_LIKELY', 'Most likely NBA research'], ['BEST_VALUE', 'Best value NBA research']]) {
    const presentation = deps.bridge.buildNBAResearchPresentation(stored, query, [], now(), proofs.matchups);
    fullPresentations[mode] = presentation;
    results[mode] = deps.delivery.compactNBAResearchDelivery({ reply: 'Isolated provisional research', researchSessionId: null,
      results: [], closestMisses: [], toolTrace: [], nbaPresentation: presentation, meta: { sport: 'nba' } });
  }
  healthy();
  save('research-results.json', results);
  save('full-presentations.json', fullPresentations);
  return { summary, stored, results, fullPresentations, quoteAudit };
}

async function child(mode) {
  assertIsolatedEnvironment(process.env);
  assertLocalDirectory(process.cwd());
  const { manifest, bytes } = load();
  assert.equal(process.env.DEEPSIDE_ISOLATED_MANIFEST_SHA256, sha256(bytes), 'MANIFEST_BOUND_CHILD_REQUIRED');
  const verified = verifyManifest(root, manifest, { execution: true });
  assert.equal(process.env.DEEPSIDE_SANDBOXED_CHILD, 'true', 'SANDBOXED_PARENT_HANDOFF_REQUIRED');
  assert.ok(typeof process.send === 'function', 'PARENT_BROKER_REQUIRED');
  let requestId = 0;
  const pending = new Map();
  process.on('message', message => {
    const callbacks = pending.get(message.id);
    if (!callbacks) return;
    pending.delete(message.id);
    if (message.error) callbacks.reject(new Error('PARENT_BROKER_DENIED'));
    else callbacks.resolve(message);
  });
  const broker = (operation, value) => new Promise((resolveRequest, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve: resolveRequest, reject });
    process.send({ id, operation, value });
  });
  const transport = async (url, init) => {
    const reply = await broker('FETCH', { url: String(url), method: init.method });
    return new Response(reply.body, { status: reply.status, headers: reply.headers });
  };
  const receipts = [];
  const retainedInputs = { players: [], contexts: [] };
  const save = (name, value) => writeFileSync(resolve(process.cwd(), name), JSON.stringify(value, null, 2), { mode: 0o600 });
  mkdirSync(resolve(process.cwd(), 'source-receipts'), { mode: 0o700 });
  const boundary = createBoundary({ transport, recordEvidence: receipt => {
    receipts.push(receipt);
    save(`source-receipts/${receipts.length}.json`, receipt);
  }, save: report => {
    writeFileSync(resolve(process.cwd(), 'execution.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  } });
  globalThis.fetch = mode === '--check' ? async () => { throw new Error('OFFLINE_CHECK_NETWORK_DENIED'); } : boundary.fetch;
  const diagnostics = createPreflightDiagnostics(report => writeFileSync(resolve(process.cwd(), 'preflight.json'),
    JSON.stringify(report, null, 2), { mode: 0o600 }));
  const playerPool = createPlayerHistoryPool();
  const savePlayerPool = () => writeFileSync(resolve(process.cwd(), 'player-eligibility.json'), JSON.stringify({
    eligible: playerPool.eligible, excluded: playerPool.excluded, eligibleCount: playerPool.eligible.length,
    excludedCount: playerPool.excluded.length, modelCoverageSufficientCount: playerPool.eligible.filter(row => row.modelCoverageSufficient).length,
  }, null, 2), { mode: 0o600 });
  const proposal = JSON.parse(readFileSync(resolve(root, manifest.proposalPath), 'utf8'));
  const inventory = JSON.parse(readFileSync(resolve(root, proposal.baselineInventory), 'utf8'));
  const sourceHashes = new Map(inventory.files.map(row => [resolve(root, row.path), row.currentSHA256]));
  for (const row of [...proposal.files, ...proposal.supportingFilesOutsideOldInventory]) sourceHashes.set(resolve(root, row.path), row.proposedSHA256);
  if (manifest.timingPolicy) {
    const timing = JSON.parse(readFileSync(resolve(root, manifest.timingPolicy.path)));
    for (const row of timing.files) sourceHashes.set(resolve(root, row.path), row.sha256);
  }
  const hooks = [registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const direct = new URL(specifier, context.parentURL);
      if (!/\.[a-z]+$/.test(direct.pathname) && existsSync(`${direct.pathname}.ts`)) return nextResolve(`${direct.href}.ts`, context);
      const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
      if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  }, load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts') && fileURLToPath(url).startsWith(root)
      && !url.includes('/node_modules/')) {
      const filename = fileURLToPath(url);
      const content = readFileSync(filename);
      if (sourceHashes.has(filename)) assert.equal(sha256(content), sourceHashes.get(filename), 'LOADED_SOURCE_HASH_CHANGED');
      const result = ts.transpileModule(content.toString(), { fileName: filename,
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
      return { format: 'module', source: result.outputText, shortCircuit: true };
    }
    return nextLoad(url, context);
  } })];
  try {
    diagnostics.enter('MODEL_READINESS');
    const finder = await import('../lib/finder/nbaEngine.ts');
    const tools = await import('../lib/ai/agent/tools.ts');
    const session = await import('../lib/ai/agent/session.ts');
    const bridge = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');
    const delivery = await import('../lib/nba/researchDelivery.ts');
    const receiptModule = await import('../lib/nba/prediction/researchReceipt.ts');
    const cache = await import('../lib/odds/persistentCache.ts');
    const cachedProps = await import('../lib/nba/prediction/cachedProps.ts');
    const client = await import('../lib/odds/client.ts');
    assert.equal(client.estimatedPaidCredits(PAID_PATH.slice(3), { markets: 'player_points', regions: 'us,us2' }), 2);
    diagnostics.pass();
    if (mode === '--check') {
      const stamp = new Date().toISOString();
      const key = receiptModule.nbaResearchReceiptKey(TARGET.eventId);
      await cache.writePersistentCache(key, { observedAt: stamp, regions: ['us', 'us2'], requestedMarkets: ['player_points'],
        data: { id: TARGET.eventId, sport_key: 'basketball_nba', home_team: TARGET.home, away_team: TARGET.away,
          commence_time: TARGET.providerTipoff, bookmakers: [{ key: 'synthetic-only', title: 'Synthetic readiness fixture',
            markets: [{ key: 'player_points', last_update: stamp, outcomes: [
              { name: 'Over', description: 'Synthetic readiness player', point: 20.5, price: -110 },
              { name: 'Under', description: 'Synthetic readiness player', point: 20.5, price: -110 } ] }] }] } }, Date.now() + 300000);
      const props = await cachedProps.loadCachedNBAPlayerProps(TARGET.eventId, TARGET.providerTipoff);
      assert.equal(props.length, 1);
      assert.equal(props[0].marketKey, 'points');
      console.log(JSON.stringify({ status: 'OFFLINE_READY_NO_SPEND', ...verified, pipelineImported: true,
        existingCacheNormalizerVerified: true, paidRequests: 0, productionWrites: 0, livePregameVerified: false,
        outputDirectory: process.cwd() }));
      return;
    }
    const key = process.env.THE_ODDS_API_KEY;
    assert.ok(key && !/\[(SENSITIVE|REDACTED)\]/.test(key), 'LOCAL_PROVIDER_CREDENTIAL_REQUIRED');
    const site = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
    const get = async url => (await boundary.fetch(url)).json();
    const scoreboardURL = `${site}/scoreboard?dates=20261104`;
    diagnostics.enter('PREGAME');
    const board = await get(scoreboardURL);
    retainedInputs.scoreboard = board;
    requirePregame(board);
    diagnostics.pass();
    diagnostics.enter('PROVIDER_BINDING');
    const events = await get(`https://api.the-odds-api.com/v4/sports/basketball_nba/events?apiKey=${encodeURIComponent(key)}`);
    requireProviderEvent(events);
    diagnostics.pass();
    const identities = new Map();
    const profileEvidence = [];
    const profiles = await import('../lib/nba/players.ts');
    const stats = await import('../lib/nba/stats.ts');
    const { auditNBAHistoryCoverage } = await import('../lib/nba/prediction/historyCoverage.ts');
    const { nbaObservedGamesFromLogs, adaptNBAAgent2Context } = await import('../lib/nba/prediction/contextAdapter.ts');
    const rosters = new Map();
    for (const teamId of [TARGET.homeId, TARGET.awayId]) {
      diagnostics.enter('ROSTER_LOADING', { teamId });
      const roster = await get(`${site}/teams/${teamId}/roster`);
      assert.ok(Array.isArray(roster.athletes) && roster.athletes.length > 0 && roster.athletes.length <= 30, 'ROSTER_UNAVAILABLE');
      rosters.set(teamId, roster);
      diagnostics.pass();
    }
    for (const [teamId, roster] of rosters) {
      for (const athlete of roster.athletes) {
        diagnostics.enter('PLAYER_IDENTITY', { teamId, playerId: Number(athlete.id) });
        const player = await profiles.getNBAPlayer(athlete.id);
        profileEvidence.push(await get(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${athlete.id}`));
        assert.equal(player.id, Number(athlete.id));
        assert.equal(player.team?.id, teamId, 'PLAYER_PROFILE_TEAM_MISMATCH');
        const normalize = name => name.toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
        assert.equal(normalize(player.name), normalize(athlete.fullName ?? athlete.displayName), 'ROSTER_PROFILE_NAME_MISMATCH');
        assert.ok(!identities.has(normalize(player.name)), 'AMBIGUOUS_PLAYER_NAME');
        identities.set(normalize(player.name), player);
        const matched = await finder.matchNBAPlayer(player.name);
        assert.equal(matched.state, 'MATCHED', 'FINDER_PLAYER_IDENTITY_NOT_READY');
        assert.equal(matched.playerId, player.id, 'FINDER_PLAYER_IDENTITY_MISMATCH');
        diagnostics.pass();
        diagnostics.enter('PLAYER_HISTORY', { teamId, playerId: player.id });
        await stats.getNBAPlayerGameLogs(player.id);
        const history = await stats.getNBAPlayerGameLogs(player.id, 2027);
        diagnostics.details({ sampleSize: Array.isArray(history) ? history.length : 0,
          qualifyingRows: Array.isArray(history) ? history.filter(row => Number.isFinite(row.stats?.points)
            && Number.isFinite(row.stats?.minutes)).length : 0 });
        const coverage = auditNBAHistoryCoverage({ playerId: player.id, playerName: player.name, teamId,
          market: 'points', targetGameId: TARGET.gameId, targetSeason: 2027, targetPhase: 'REGULAR',
          targetTipoff: TARGET.tipoff, observations: nbaObservedGamesFromLogs(history), injury: 'UNKNOWN' });
        const eligible = playerPool.add(player, coverage);
        savePlayerPool();
        const priorHistory = eligible ? await stats.getNBAPlayerGameLogs(player.id, 2026) : [];
        retainedInputs.players.push({ identity: player, currentHistory: history, priorHistory, coverage, eligible });
        diagnostics.pass();
      }
    }
    playerPool.requireNonempty();
    diagnostics.enter('ARCHIVE_VALIDATION');
    assert.ok(manifest.officialAvailabilityArchive, 'LOCAL_OFFICIAL_ARCHIVE_REQUIRED');
    const archive = validateOfficialArchive(root, manifest.officialAvailabilityArchive, [...identities.values()]);
    process.env.NBA_GAME_INTELLIGENCE_ARCHIVE = archive.path;
    retainedInputs.officialArchive = archive;
    save('official-archive-validation.json', archive);
    diagnostics.pass();
    const { createNBAContextProvider } = await import('../lib/nba/context/provider.ts');
    const { buildNBAResearchContext } = await import('../lib/nba/context/engine.ts');
    const { buildNBAIntelligence } = await import('../lib/nba/intelligence/engine.ts');
    const { loadNBAGameIntelligence } = await import('../lib/nba/prediction/gameLines/intelligenceArchive.ts');
    const context = createNBAContextProvider({ maxRequests: 100, maxGamesPerTeam: 15 });
    for (const teamId of [8, 20]) {
      diagnostics.enter('MATCHUP_CONTEXT', { teamId });
      const snapshot = await context.loadSnapshot({ gameId: TARGET.gameId, teamId });
      assert.equal(snapshot.target.gameId, TARGET.gameId);
      assert.ok(snapshot.games.length > 0 && snapshot.calendar.length > 0, 'TEAM_CONTEXT_NOT_READY_NO_SPEND');
      retainedInputs.contexts.push({ teamId, snapshot });
      diagnostics.pass();
    }
    boundary.healthy();
    diagnostics.enter('SOURCE_RECHECK');
    verifyManifest(root, manifest, { execution: true });
    diagnostics.pass();
    diagnostics.enter('PAID_REQUEST_READINESS');
    boundary.invalidateSchedule();
    requirePregame(await get(scoreboardURL));
    retainedInputs.rosters = [...rosters.values()];
    retainedInputs.profiles = profileEvidence;
    retainedInputs.manifestSHA256 = sha256(bytes);
    retainedInputs.modelSourceHashes = Object.fromEntries(['engine', 'minutes', 'distribution', 'pricing', 'historyCoverage']
      .map(name => { const path = `lib/nba/prediction/${name}.ts`; return [path, sourceHashes.get(resolve(root, path))]; }));
    const reviewedIntelligence = new Map();
    for (const context of retainedInputs.contexts) reviewedIntelligence.set(context.teamId,
      await loadNBAGameIntelligence(context.snapshot, archive.path));
    retainedInputs.quoteIndependentModelInputs = retainedInputs.players.filter(row => row.eligible).map(row => {
      const snapshot = retainedInputs.contexts.find(context => context.teamId === row.identity.team.id).snapshot;
      const researchContext = buildNBAResearchContext({ playerId: row.identity.id, teamId: row.identity.team.id,
        gameId: TARGET.gameId, asOf: snapshot.asOf }, snapshot);
      const intelligenceSnapshot = reviewedIntelligence.get(row.identity.team.id) ?? buildNBAIntelligence({
        target: { gameId: TARGET.gameId, homeTeamId: 8, awayTeamId: 20, startsAt: TARGET.tipoff,
          basketballDate: TARGET.date, matchupAliases: ['20@8'] }, asOf: researchContext.asOf,
        documents: [], claims: [], identities: [], sources: [], researchContexts: [researchContext],
        missing: ['No authorized reviewed NBA intelligence archive or dated identity directory is configured; no news/coaching claims were inferred.'] });
      const effective = adaptNBAAgent2Context({ researchContext, intelligenceSnapshot, playerId: row.identity.id,
        teamId: row.identity.team.id, gameId: TARGET.gameId, targetTipoff: TARGET.tipoff,
        targetSeason: 2027, targetPhase: 'REGULAR', market: 'points' });
      const status = effective.injury === 'REPORTED_AVAILABLE' ? 'AVAILABLE'
        : effective.injury === 'REPORT_MISSING' ? 'NOT_REPORTED'
          : ['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'PROBABLE'].includes(effective.injury) ? effective.injury : 'UNKNOWN';
      const official = intelligenceSnapshot.claims.filter(claim => claim.claim.playerIds.includes(row.identity.id)
        && claim.claim.topic === 'INJURY' && claim.claim.gameId === TARGET.gameId && claim.state === 'CURRENT' && claim.verification === 'OFFICIAL');
      return { playerId: row.identity.id, playerName: row.identity.name, teamId: row.identity.team.id, market: 'points',
        targetGameId: TARGET.gameId, targetTipoff: TARGET.tipoff, targetPhase: 'REGULAR', targetSeason: 2027,
        observations: finder.mergeModelObservations(row.currentHistory, snapshot, row.identity.id, row.identity.team.id),
        researchContext, intelligenceSnapshot, effectiveAvailability: { status,
          state: ['NOT_REPORTED', 'UNKNOWN'].includes(status) ? 'UNKNOWN' : 'AVAILABLE',
          explicitCurrentOfficial: official.some(claim => claim.claim.value === status),
          source: official.length ? 'VERIFIED_OFFICIAL_NBA_REPORT' : 'ESPN_CONTEXT',
          officialClaims: official.map(claim => ({ value: claim.claim.value, reportedAt: claim.claim.reportedAt })) },
        quoteBinding: 'UNAVAILABLE_BEFORE_ACQUISITION' };
    });
    const checkpoint = retainedInputCheckpoint(retainedInputs, receipts);
    save('pre-dispatch-inputs.json', checkpoint);
    assert.equal(sha256(JSON.stringify(JSON.parse(readFileSync(resolve(process.cwd(), 'pre-dispatch-inputs.json'))).snapshot)),
      checkpoint.sha256, 'RETAINED_CHECKPOINT_WRITE_MISMATCH');
    const availabilityEvidence = summarizeAvailabilityEvidence(checkpoint.snapshot);
    save('availability-evidence.json', availabilityEvidence);
    diagnostics.pass();
    diagnostics.complete();
    if (mode === '--diagnose') {
      console.log(JSON.stringify({ ...boundary.report, status: 'LIVE_PREFLIGHT_PASSED_NO_SPEND', preflight: diagnostics.report,
        eligiblePlayers: playerPool.eligible.length, excludedPlayers: playerPool.excluded,
        modelCoverageSufficientPlayers: playerPool.eligible.filter(row => row.modelCoverageSufficient).length,
        availabilityCounts: availabilityEvidence.statusCounts,
        descriptiveEvidenceEligiblePlayers: availabilityEvidence.descriptiveEvidenceEligiblePlayers,
        modelEvidenceReadyPlayers: availabilityEvidence.modelEvidenceReadyPlayers,
        paidRequests: 0, outputDirectory: process.cwd() }));
      return;
    }
    await broker('ARM', Date.now() + 30000);
    boundary.arm(Date.now() + 30000);
    const url = new URL(`https://api.the-odds-api.com${PAID_PATH}`);
    for (const [name, value] of Object.entries({ apiKey: key, markets: 'player_points', regions: 'us,us2', oddsFormat: 'american' })) url.searchParams.set(name, value);
    const data = await get(url);
    const observedAt = new Date().toISOString();
    save('original-response.json', { observedAt, data });
    diagnostics.enter('RESPONSE_IDENTITY');
    assert.equal(data.id, TARGET.eventId);
    assert.equal(data.sport_key, 'basketball_nba');
    assert.equal(data.home_team, TARGET.home);
    assert.equal(data.away_team, TARGET.away);
    assert.equal(Date.parse(data.commence_time), Date.parse(TARGET.providerTipoff));
    diagnostics.enter('RESEARCH_EVALUATION');
    const { summary, results } = await processIsolatedResponse({ data, observedAt,
      identityEvidence: { rosters: [...rosters.values()], profiles: profileEvidence,
        targetSummary: await get(`${site}/summary?event=${TARGET.gameId}`) }, playerPool,
      deps: { finder, tools, session, bridge, delivery, receiptModule, cache, client, adaptNBAAgent2Context }, save, healthy: boundary.healthy });
    console.log(JSON.stringify({ ...boundary.report, status: 'COMPLETED_LOCAL_PROVISIONAL_RESEARCH',
      candidatesEvaluated: summary.nbaCandidates.length, researchCardsProduced: results.BEST.nbaPresentation.picks.length,
      rankedCandidates: Object.fromEntries(Object.entries(results).map(([mode, value]) => [mode, value.nbaPresentation.researchRankings.length])),
      validatedRecommendations: 0, outputDirectory: process.cwd() }));
  } catch (error) {
    diagnostics.fail(error, boundary.report);
    throw error;
  } finally { for (const hook of hooks.reverse()) hook.deregister();
    if (process.connected) process.disconnect(); }
}

export async function main(args = process.argv.slice(2)) {
  if (args.includes('--execute')) throw new Error('ISOLATED_DIRECT_ACQUISITION_RETIRED');
  if (args[0] === '--isolated-child' && args.length === 2 && ['--check', '--diagnose', '--execute'].includes(args[1])) return child(args[1]);
  const checking = args.length === 1 && args[0] === '--check';
  const diagnosing = args.length === 1 && args[0] === '--diagnose';
  const { bytes, manifest } = load();
  const digest = sha256(bytes);
  const executing = args.length === 2 && args.includes('--execute') && args.includes(`--manifest-sha256=${digest}`);
  assert.ok(checking || diagnosing || executing, 'USE_CHECK_DIAGNOSE_OR_EXACT_MANIFEST_BOUND_EXECUTION');
  verifyManifest(root, manifest, { execution: true });
  const key = executing || diagnosing ? process.env.THE_ODDS_API_KEY?.trim() : '';
  if (executing) assert.ok(!existsSync(approvedRunLockPath(root, manifest)), 'APPROVED_RUN_ALREADY_CONSUMED');
  assert.ok(checking || key && !/[\s\[\]]/.test(key), 'EXPORT_PROVIDER_KEY_PRIVATELY_IN_TERMINAL_DO_NOT_SEND_IN_CHAT');
  const directory = realpathSync(mkdtempSync(resolve(tmpdir(), 'deepside-nba-isolated-')));
  assertLocalDirectory(directory);
  assert.ok(existsSync('/usr/bin/sandbox-exec'), 'ENFORCEABLE_SANDBOX_REQUIRED');
  let claimed = false;
  const parentBoundary = createBoundary({ transport: globalThis.fetch, save: report => {
    if (report.paidRequests === 1 && !claimed) {
      assert.ok(executing, 'NEW_APPROVAL_EXECUTION_REQUIRED');
      claimApprovedRun(root, manifest, digest);
      claimed = true;
    }
    writeFileSync(resolve(directory, 'parent-execution.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  } });
  const profile = `(version 1)(allow default)(deny network*)(deny file-write*)(allow file-write* (subpath ${JSON.stringify(directory)}))`;
  const processChild = spawn('/usr/bin/sandbox-exec', ['-p', profile, process.execPath, fileURLToPath(import.meta.url),
    '--isolated-child', checking ? '--check' : diagnosing ? '--diagnose' : '--execute'], { cwd: directory,
    env: { ...cleanEnvironment(checking ? '' : 'broker-owned-provider-key'), DEEPSIDE_ISOLATED_MANIFEST_SHA256: digest,
      DEEPSIDE_SANDBOXED_CHILD: 'true' }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let output = '';
  processChild.stdout.on('data', chunk => { output += chunk; if (output.length > 4 * 1024 * 1024) processChild.kill(); });
  processChild.stderr.on('data', () => {});
  processChild.on('message', async message => {
    try {
      assertBrokerOperation(checking ? '--check' : diagnosing ? '--diagnose' : '--execute', message.operation, message.value?.url);
      if (message.operation === 'ARM') {
        verifyManifest(root, manifest, { execution: true });
        assert.ok(!existsSync(approvedRunLockPath(root, manifest)), 'APPROVED_RUN_ALREADY_CONSUMED');
        parentBoundary.arm(message.value);
        processChild.send({ id: message.id });
      } else {
        assert.equal(message.operation, 'FETCH');
        assert.equal(message.value.method, 'GET');
        const url = new URL(message.value.url);
        if (url.origin === 'https://api.the-odds-api.com') url.searchParams.set('apiKey', key);
        const response = await parentBoundary.fetch(url);
        processChild.send({ id: message.id, body: await response.text(), status: response.status,
          headers: Object.fromEntries(response.headers) });
      }
    } catch { if (processChild.connected) processChild.send({ id: message.id, error: true }); }
  });
  const timeout = setTimeout(() => processChild.kill(), 600000);
  let code;
  try { code = await new Promise((resolveExit, reject) => { processChild.once('error', reject); processChild.once('exit', resolveExit); }); }
  finally { clearTimeout(timeout); }
  if (code === 0) console.log(output.trim().split('\n').findLast(value => value.startsWith('{')));
  else { const path = resolve(directory, 'preflight.json');
    const preflight = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
    const poolPath = resolve(directory, 'player-eligibility.json');
    const playerEligibility = existsSync(poolPath) ? JSON.parse(readFileSync(poolPath, 'utf8')) : null;
    console.log(JSON.stringify({ status: 'ISOLATED_CHILD_FAILED_STOP_NO_RETRY', outputDirectory: directory, preflight, playerEligibility,
    paidCharge: 'Read parent-execution.json and execution.json; unknown charge is not zero' })); process.exitCode = 1; }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { await main(); } catch { console.error('ISOLATED_TEST_BLOCKED_NO_RETRY_NO_SECRET_OUTPUT'); process.exitCode = 1;
    if (process.connected) process.disconnect(); }
}