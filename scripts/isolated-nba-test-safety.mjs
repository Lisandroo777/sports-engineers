import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, readdirSync, lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const sha256 = content => createHash('sha256').update(content).digest('hex');
export const TARGET = Object.freeze({ date: '2026-11-04', gameId: '401909922',
  eventId: '91df86557819598ca270ba35410cfcfa', home: 'Detroit Pistons', away: 'Philadelphia 76ers',
  homeId: 8, awayId: 20, tipoff: '2026-11-05T00:00:00Z', providerTipoff: '2026-11-05T00:00:00Z' });
export const PAID_PATH = `/v4/sports/basketball_nba/events/${TARGET.eventId}/odds`;

export const APPROVED_RUN = Object.freeze({
  runId: 'first-real-cards-2026-11-04-01',
  authorization: 'USER_APPROVED_ONE_NEW_REQUEST_MAX_TWO_CREDITS_NO_RETRIES',
  lockPath: `reports/.isolated-nba-test-locks/${TARGET.eventId}-first-real-cards-2026-11-04-01.json`,
  previousLockSHA256: '388e4cb9362d82b25bc083098b53d55478cfcb3157091455be7ad7031896e95f',
});

export function approvedRunLockPath(root, manifest) {
  assert.deepEqual(manifest.approvedRun, APPROVED_RUN, 'EXACT_USER_APPROVED_RUN_REQUIRED');
  assert.equal(sha256(readFileSync(resolve(root, `reports/.isolated-nba-test-locks/${TARGET.eventId}.json`))),
    APPROVED_RUN.previousLockSHA256, 'PREVIOUS_CONSUMED_LOCK_CHANGED');
  return resolve(root, APPROVED_RUN.lockPath);
}

export function claimApprovedRun(root, manifest, manifestSHA256) {
  const path = approvedRunLockPath(root, manifest);
  mkdirSync(resolve(root, 'reports/.isolated-nba-test-locks'), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ ...APPROVED_RUN, manifestSHA256,
    eventId: TARGET.eventId, markets: ['player_points'], regions: ['us', 'us2'], maximumCredits: 2,
    maximumPaidRequests: 1, retries: 0, claimedAt: new Date().toISOString(), status: 'DISPATCH_CLAIMED_NO_RETRY' }),
  { flag: 'wx', mode: 0o600 });
  return path;
}

export function archiveTreeDigest(path) {
  const rows = [];
  const visit = (directory, prefix = '') => {
    for (const name of readdirSync(directory).sort()) {
      assert.ok(!name.startsWith('.') && !lstatSync(resolve(directory, name)).isSymbolicLink(), 'ARCHIVE_UNSAFE_PATH');
      const local = prefix + name;
      if (lstatSync(resolve(directory, name)).isDirectory()) visit(resolve(directory, name), local + '/');
      else rows.push({ path: local, sha256: sha256(readFileSync(resolve(directory, name))) });
    }
  };
  visit(path);
  return { sha256: sha256(JSON.stringify(rows)), files: rows };
}

export function validateOfficialArchive(root, config, freshPlayers, now = Date.now()) {
  assert.ok(config?.path?.startsWith('.cache/nba-official-availability/') && !config.path.includes('..'), 'LOCAL_OFFICIAL_ARCHIVE_REQUIRED');
  const path = resolve(root, config.path);
  assert.equal(realpathSync(path), path, 'ARCHIVE_UNSAFE_PATH');
  const tree = archiveTreeDigest(path);
  assert.equal(tree.sha256, config.treeSHA256, 'OFFICIAL_ARCHIVE_FILES_CHANGED');
  assert.equal(sha256(readFileSync(resolve(root, config.reportPath))), config.reportSHA256, 'OFFICIAL_REPORT_BYTES_CHANGED');
  const identities = JSON.parse(readFileSync(resolve(path, 'identities.json')));
  const normalize = name => name.toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
  for (const entry of identities) {
    const matches = freshPlayers.filter(player => player.id === entry.espnId && player.team?.id === entry.teamId
      && normalize(player.name) === normalize(entry.name));
    assert.equal(matches.length, 1, 'ARCHIVE_CURRENT_ROSTER_IDENTITY_MISMATCH');
    assert.ok(Date.parse(entry.validFrom) <= now && Date.parse(entry.validFrom) <= Date.parse(TARGET.tipoff)
      && (!entry.validTo || Date.parse(TARGET.tipoff) < Date.parse(entry.validTo)), 'ARCHIVE_IDENTITY_DATE_MISMATCH');
  }
  const claims = tree.files.filter(row => row.path.startsWith('claims/')).map(row => JSON.parse(readFileSync(resolve(path, row.path))));
  assert.ok(claims.length > 0, 'OFFICIAL_ARCHIVE_NO_CLAIMS');
  for (const claim of claims) {
    assert.ok(claim.gameId === TARGET.gameId && [8, 20].includes(claim.teamId)
      && claim.sourceId === 'nba-official-injuries' && claim.qualifier === 'EXPLICIT', 'OFFICIAL_ARCHIVE_TARGET_MISMATCH');
    const at = Date.parse(claim.reportedAt);
    assert.ok(Number.isFinite(at) && at <= now && now - at <= 6 * 3600000, 'OFFICIAL_ARCHIVE_STALE_OR_FUTURE');
    assert.ok(Date.parse(claim.appliesFrom) <= Date.parse(TARGET.tipoff)
      && Date.parse(TARGET.tipoff) < Date.parse(claim.appliesUntil), 'OFFICIAL_ARCHIVE_GAME_WINDOW_MISMATCH');
    for (const id of claim.playerIds) assert.ok(identities.some(entry => entry.espnId === id && entry.teamId === claim.teamId), 'OFFICIAL_ARCHIVE_PLAYER_UNVERIFIED');
  }
  return { path, treeSHA256: tree.sha256, verifiedIdentities: identities.length, verifiedClaims: claims.length };
}

export function evidenceReceipt(url, body, observedAt = new Date().toISOString()) {
  const endpoint = new URL(url);
  assert.ok(['site.api.espn.com', 'site.web.api.espn.com'].includes(endpoint.hostname));
  for (const key of [...endpoint.searchParams.keys()]) if (!['dates', 'season', 'seasontype', 'event', 'limit'].includes(key)) endpoint.searchParams.delete(key);
  return { url: endpoint.href, observedAt, sha256: sha256(body), body };
}

export function retainedInputCheckpoint(inputs, receipts, retainedAt = new Date().toISOString()) {
  const at = Date.parse(retainedAt);
  assert.ok(Number.isFinite(at) && receipts.length > 0);
  for (const row of receipts) {
    assert.equal(sha256(row.body), row.sha256, 'RETAINED_SOURCE_DIGEST_MISMATCH');
    assert.ok(Date.parse(row.observedAt) <= at, 'FUTURE_RETAINED_SOURCE');
  }
  assert.ok(inputs.players?.length > 0 && inputs.contexts?.length === 2, 'RETAINED_INPUTS_INCOMPLETE');
  assert.deepEqual(inputs.contexts.map(row => row.teamId).sort((first, second) => first - second), [8, 20], 'RETAINED_CONTEXT_IDENTITIES_INVALID');
  for (const row of inputs.contexts) assert.ok(row.snapshot?.target?.gameId === TARGET.gameId
    && Date.parse(row.snapshot.target.startsAt) === Date.parse(TARGET.tipoff)
    && row.snapshot.target.homeTeamId === 8 && row.snapshot.target.awayTeamId === 20
    && row.snapshot.games?.length > 0 && row.snapshot.calendar?.length > 0, 'RETAINED_CONTEXT_INPUTS_INCOMPLETE');
  for (const row of inputs.players) assert.ok(row.identity?.id != null && Array.isArray(row.currentHistory)
    && Array.isArray(row.priorHistory), 'RETAINED_PLAYER_INPUTS_INCOMPLETE');
  const snapshot = structuredClone({ retainedAt, target: TARGET, inputs, receipts });
  return { sha256: sha256(JSON.stringify(snapshot)), snapshot };
}

export function summarizeAvailabilityEvidence(checkpoint) {
  const { inputs, retainedAt } = checkpoint;
  const at = Date.parse(retainedAt);
  const event = inputs.scoreboard?.events?.find(row => row.id === TARGET.gameId);
  const pregame = event?.status?.type?.state === 'pre' && event?.status?.type?.completed !== true
    && Date.parse(event.date) === Date.parse(TARGET.tipoff) && at < Date.parse(TARGET.tipoff);
  const players = (inputs.quoteIndependentModelInputs ?? []).map(input => {
    const identity = inputs.players.find(row => row.identity.id === input.playerId);
    const context = input.researchContext;
    const teamSnapshot = inputs.contexts.find(row => row.teamId === input.teamId)?.snapshot;
    const roster = inputs.rosters?.find(row => Number(row.team?.id) === input.teamId);
    const profile = inputs.profiles?.find(row => Number(row.athlete?.id) === input.playerId)?.athlete;
    const rosterVerified = roster?.athletes?.some(row => Number(row.id) === input.playerId) === true
      && Number(profile?.team?.id) === input.teamId;
    const linked = (teamSnapshot?.injuries ?? []).filter(row => row.playerId === input.playerId && row.teamId === input.teamId);
    const adapted = input.effectiveAvailability;
    const status = adapted?.status ?? context.sections.availability.status;
    const state = adapted?.state ?? context.sections.availability.state;
    const asOf = Date.parse(context.asOf);
    const contextFresh = Number.isFinite(asOf) && asOf <= at && at - asOf <= 300000;
    const sourced = ids => ids.some(id => context.evidence.some(row => row.id === id && row.state === 'AVAILABLE'
      && row.sourceRefs.some(source => source.freshness === 'FRESH' && source.url
        && Date.parse(source.fetchedAt) <= at && at - Date.parse(source.fetchedAt) <= 300000)));
    const covered = identity?.coverage?.sufficient === true;
    const role = context.sections.rotation.recentRole;
    const descriptive = pregame && rosterVerified && identity?.coverage?.availableSampleSize > 0
      && contextFresh && !['OUT', 'DOUBTFUL', 'MINUTES_RESTRICTED'].includes(status);
    const availabilityConfirmed = status === 'AVAILABLE' && state === 'AVAILABLE'
      && (adapted?.explicitCurrentOfficial === true || sourced(context.sections.availability.evidenceIds));
    const modelEvidenceReady = descriptive && covered && availabilityConfirmed && role !== 'UNKNOWN'
      && sourced(context.sections.rotation.evidenceIds) && sourced(context.sections.opponent.evidenceIds);
    return { playerId: input.playerId, player: input.playerName, teamId: input.teamId,
      rosterMembership: rosterVerified ? 'VERIFIED' : 'UNVERIFIED', gameStatus: pregame ? 'PREGAME' : 'UNVERIFIED',
      historyUsableGames: identity?.coverage?.availableSampleSize ?? 0, eightGameCoverage: covered,
      injuryFeed: teamSnapshot?.injuryFeed?.state ?? 'UNAVAILABLE', status, state, contextAsOf: context.asOf, contextFresh,
      availabilitySource: adapted?.source ?? 'ESPN_CONTEXT',
      reportedInjuryRows: linked.map(row => ({ rawStatus: row.rawStatus, normalizedStatus: row.status,
        publishedAt: row.source.publishedAt, updatedAt: row.source.updatedAt, observedAt: row.source.fetchedAt })),
      statusReason: status === 'NOT_REPORTED' ? 'NO_LINKED_PLAYER_REPORT_IN_FRESH_FEED_NOT_CLEARANCE'
        : status === 'UNKNOWN' ? linked.length ? 'LINKED_REPORT_STALE_UNKNOWN_OR_UNVERIFIABLE' : 'FEED_OR_PLAYER_REPORT_UNVERIFIABLE'
          : `EXPLICIT_REPORTED_${status}`,
      observedRole: role, upcomingLineupConfirmed: false,
      descriptiveEvidenceEligible: descriptive, availabilityConfirmed, modelEvidenceReady,
      limitations: [...(linked.some(row => row.status === 'OUT') && status === 'UNKNOWN' ? ['OLDER_OUT_REPORT_REMAINS_UNRESOLVED'] : []),
        ...(!availabilityConfirmed ? ['NO_CONFIRMED_AVAILABILITY_NO_MODEL_RANK'] : []),
        ...(status === 'PROBABLE' || status === 'QUESTIONABLE' ? ['REPORTED_PARTICIPATION_UNCERTAINTY'] : []),
        'Roster membership is not injury clearance; historical role is not the next starting lineup',
        'Fresh exact odds and remaining model/replay/evidence gates are required before producing cards'] };
  });
  const statusCounts = Object.fromEntries([...new Set(players.map(row => row.status))].map(status => [status, players.filter(row => row.status === status).length]));
  return { observedAt: retainedAt, players, historyEligiblePlayers: players.length, statusCounts,
    descriptiveEvidenceEligiblePlayers: players.filter(row => row.descriptiveEvidenceEligible).length,
    eightGameCoveragePlayers: players.filter(row => row.eightGameCoverage).length,
    confirmedAvailablePlayers: players.filter(row => row.availabilityConfirmed).length,
    modelEvidenceReadyPlayers: players.filter(row => row.modelEvidenceReady).length,
    actualResearchCards: 0, actualModelRankings: 0,
    caveat: 'Counts describe preflight evidence only, not evaluated/qualified picks. Unreported is never available; fresh odds and all remaining gates still apply.' };
}

export function requirePreflightPlayerHistory(history) {
  assert.ok(Array.isArray(history) && history.some(row => Number.isFinite(row.stats?.points)
    && Number.isFinite(row.stats?.minutes)), 'PLAYER_HISTORY_NOT_READY_NO_SPEND');
}

export function createPlayerHistoryPool() {
  const eligible = [];
  const excluded = [];
  const seen = new Set();
  return { eligible, excluded, add(player, coverage) {
    assert.ok(Number.isSafeInteger(player.id) && !seen.has(player.id), 'PLAYER_POOL_IDENTITY_INVALID');
    assert.equal(coverage.playerId, player.id, 'PLAYER_POOL_IDENTITY_INVALID');
    assert.equal(coverage.targetGameId, TARGET.gameId);
    assert.equal(coverage.targetSeason, 2027);
    assert.equal(coverage.targetPhase, 'REGULAR');
    assert.equal(coverage.market, 'points');
    assert.equal(coverage.minimumGames, 8, 'MODEL_COVERAGE_GATE_CHANGED');
    assert.equal(coverage.sufficient, coverage.availableSampleSize >= 8);
    assert.ok(Number.isSafeInteger(coverage.availableSampleSize) && coverage.availableSampleSize >= 0);
    seen.add(player.id);
    const row = { playerId: player.id, teamId: player.team.id, usableCurrentGames: coverage.availableSampleSize,
      modelCoverageSufficient: coverage.sufficient };
    if (coverage.availableSampleSize > 0) eligible.push(row);
    else excluded.push({ ...row, reason: coverage.completedGames === 0 ? 'NO_QUALIFYING_CURRENT_REGULAR_SEASON_HISTORY'
      : coverage.marketSampleSize === 0 ? 'NO_VALID_CURRENT_POINTS_HISTORY' : 'NO_USABLE_CURRENT_MINUTES_HISTORY' });
    return coverage.availableSampleSize > 0;
  }, requireNonempty() { assert.ok(eligible.length > 0, 'NO_HISTORY_ELIGIBLE_PLAYERS_NO_SPEND'); },
  includes(playerId) { return eligible.some(row => row.playerId === playerId); } };
}

export function restrictQuotesToEligiblePlayers(data, identities, pool) {
  const normalize = name => name.toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
  const filtered = structuredClone(data);
  for (const book of filtered.bookmakers ?? []) for (const market of book.markets ?? []) {
    assert.equal(market.key, 'player_points', 'UNREQUESTED_MARKET_RESPONSE');
    market.outcomes = (market.outcomes ?? []).filter(outcome => {
      const player = identities.get(normalize(outcome.description ?? ''));
      assert.ok(player, 'QUOTED_PLAYER_IDENTITY_UNVERIFIED');
      return pool.includes(player.id);
    });
  }
  return filtered;
}

export function auditSavedPlayerPoints(data, { rosters, profiles, targetSummary }) {
  const normalize = name => String(name ?? '').toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();
  const competition = targetSummary?.header?.competitions?.[0];
  const targetTeams = (competition?.competitors ?? []).map(row => Number(row.team?.id));
  const home = (competition?.competitors ?? []).filter(row => row.homeAway === 'home');
  const away = (competition?.competitors ?? []).filter(row => row.homeAway === 'away');
  const eventVerified = targetSummary?.header?.id === TARGET.gameId
    && targetSummary.header.season?.year === 2027 && targetSummary.header.season?.type === 2
    && Date.parse(competition?.date ?? '') === Date.parse(TARGET.tipoff)
    && targetTeams.length === 2 && targetTeams.includes(8) && targetTeams.includes(20)
    && home.length === 1 && away.length === 1 && Number(home[0].team?.id) === 8 && Number(away[0].team?.id) === 20
    && home[0].team?.displayName === TARGET.home && away[0].team?.displayName === TARGET.away
    && data.id === TARGET.eventId && data.sport_key === 'basketball_nba'
    && data.home_team === TARGET.home && data.away_team === TARGET.away
    && Date.parse(data.commence_time) === Date.parse(TARGET.providerTipoff);
  const identities = new Map();
  const names = [...new Set((data.bookmakers ?? []).flatMap(book => (book.markets ?? []).flatMap(market =>
    (market.outcomes ?? []).map(outcome => outcome.description))))];
  for (const name of names) {
    const matches = [];
    for (const roster of rosters) {
      const teamId = Number(roster.team?.id);
      if (![8, 20].includes(teamId)) continue;
      for (const athlete of roster.athletes ?? []) {
        const profile = profiles.find(row => String(row.athlete?.id) === String(athlete.id))?.athlete;
        if (!profile || !/^\d+$/.test(String(athlete.id)) || Number(athlete.id) <= 0 || Number(profile.team?.id) !== teamId) continue;
        const rosterNames = [athlete.fullName, athlete.displayName].filter(Boolean).map(normalize);
        const profileNames = [profile.fullName, profile.displayName].filter(Boolean).map(normalize);
        if (!rosterNames.some(value => profileNames.includes(value))) continue;
        if (rosterNames.includes(normalize(name)) || profileNames.includes(normalize(name))) {
          matches.push({ playerId: Number(athlete.id), teamId, canonicalName: profile.fullName ?? profile.displayName,
            nameEvidence: 'EXPLICIT_ROSTER_OR_PROFILE_NAME' });
        }
      }
    }
    const unique = [...new Map(matches.map(row => [row.playerId, row])).values()];
    identities.set(name, { providerName: name, status: !eventVerified ? 'UNVERIFIED_EVENT'
      : unique.length === 1 ? 'VERIFIED' : unique.length > 1 ? 'AMBIGUOUS_IDENTITY' : 'NO_SOURCE_BACKED_TARGET_PLAYER',
      ...(unique.length === 1 ? unique[0] : {}) });
  }
  const verified = [];
  const quarantined = [];
  const filtered = structuredClone(data);
  for (const book of filtered.bookmakers ?? []) for (const market of book.markets ?? []) {
    market.outcomes = (market.outcomes ?? []).filter(outcome => {
      const identity = identities.get(outcome.description);
      const reason = market.key !== 'player_points' ? 'UNREQUESTED_MARKET' : identity.status !== 'VERIFIED' ? identity.status
        : !['Over', 'Under'].includes(outcome.name) || !Number.isFinite(outcome.point)
          || !Number.isInteger(outcome.price) || Math.abs(outcome.price) < 100 || !book.key || !book.title
          || !Number.isFinite(Date.parse(market.last_update ?? '')) ? 'INVALID_EXACT_QUOTE' : null;
      const row = { player: outcome.description, side: outcome.name, line: outcome.point, price: outcome.price,
        sportsbook: book.title, originalTimestamp: market.last_update, ...identity, ...(reason ? { reason } : {}) };
      (reason ? quarantined : verified).push(row);
      return reason == null;
    });
  }
  return { eventVerified, identities: [...identities.values()], verified, quarantined, filtered };
}

export function assertBrokerOperation(mode, operation, input) {
  assert.notEqual(mode, '--check', 'OFFLINE_CHECK_BROKER_DENIED');
  if (operation === 'ARM') assert.equal(mode, '--execute', 'DIAGNOSTIC_PAID_ARM_DENIED');
  else {
    assert.equal(operation, 'FETCH');
    const url = new URL(input);
    if (mode !== '--execute' && url.origin === 'https://api.the-odds-api.com') {
      assert.equal(url.pathname, '/v4/sports/basketball_nba/events', 'DIAGNOSTIC_PAID_REQUEST_DENIED');
    }
  }
}

export function createPreflightDiagnostics(save = () => {}) {
  const stages = new Set(['MODEL_READINESS', 'PREGAME', 'PROVIDER_BINDING', 'ROSTER_LOADING',
    'PLAYER_IDENTITY', 'PLAYER_HISTORY', 'MATCHUP_CONTEXT', 'SOURCE_RECHECK', 'PAID_REQUEST_READINESS',
    'RESPONSE_IDENTITY', 'RESEARCH_EVALUATION', 'ARCHIVE_VALIDATION']);
  const codes = new Set(['ROSTER_UNAVAILABLE', 'PLAYER_PROFILE_TEAM_MISMATCH', 'ROSTER_PROFILE_NAME_MISMATCH',
    'AMBIGUOUS_PLAYER_NAME', 'FINDER_PLAYER_IDENTITY_NOT_READY', 'FINDER_PLAYER_IDENTITY_MISMATCH',
    'PLAYER_HISTORY_NOT_READY_NO_SPEND', 'TEAM_CONTEXT_NOT_READY_NO_SPEND', 'LOCAL_PROVIDER_CREDENTIAL_REQUIRED',
    'TARGET_NOT_PREGAME', 'TARGET_STARTED', 'TARGET_SCHEDULE_MISSING_OR_AMBIGUOUS', 'TARGET_TIPOFF_CHANGED',
    'REGULAR_SEASON_REQUIRED', 'SEASON_IDENTITY_REQUIRED', 'PROVIDER_EVENT_AMBIGUOUS_OR_MISSING',
    'PARENT_BROKER_DENIED', 'ESPN_SCOPE_DENIED', 'NETWORK_LATCHED_STOP_NO_RETRY', 'LOADED_SOURCE_HASH_CHANGED',
    'QUOTED_PLAYER_IDENTITY_UNVERIFIED', 'NO_VERIFIED_QUOTES_REMAIN', 'NO_FRESH_VALID_QUOTES_STOP', 'MODEL_ORIGINAL_INPUT_MISSING']);
  codes.add('NO_HISTORY_ELIGIBLE_PLAYERS_NO_SPEND');
  for (const code of ['OFFICIAL_ARCHIVE_FILES_CHANGED', 'OFFICIAL_REPORT_BYTES_CHANGED', 'ARCHIVE_CURRENT_ROSTER_IDENTITY_MISMATCH',
    'OFFICIAL_ARCHIVE_STALE_OR_FUTURE', 'OFFICIAL_ARCHIVE_TARGET_MISMATCH']) codes.add(code);
  const report = { status: 'PREFLIGHT_STARTED', stages: [], failedStage: null, errorCode: null };
  let current;
  return { report, enter(stage, context = {}) {
    assert.ok(stages.has(stage));
    current = { stage, status: 'STARTED' };
    for (const key of ['playerId', 'teamId', 'sampleSize', 'rosterSize']) if (Number.isSafeInteger(context[key]) && context[key] >= 0) current[key] = context[key];
    report.stages.push(current);
    save(report);
  }, details(context) {
    for (const key of ['sampleSize', 'qualifyingRows']) if (Number.isSafeInteger(context[key]) && context[key] >= 0) current[key] = context[key];
    save(report);
  }, pass() { current.status = 'PASSED'; save(report); }, fail(error, dispatch = {}) {
    report.paidRequests = dispatch.paidRequests ?? 0;
    report.creditsCharged = report.paidRequests > 0 ? dispatch.creditsCharged ?? null : 0;
    report.status = report.paidRequests > 0 ? 'FAILED_AFTER_PAID_DISPATCH_NO_RETRY' : 'PREFLIGHT_FAILED_NO_PAID_DISPATCH';
    report.failedStage = current?.stage ?? 'MODEL_READINESS';
    report.errorCode = codes.has(error?.message) ? error.message
      : error?.code === 'ERR_ASSERTION' ? 'PREFLIGHT_ASSERTION_FAILED' : 'PREFLIGHT_OPERATION_FAILED';
    if (current) current.status = 'FAILED';
    save(report);
  }, complete() { report.status = 'PREFLIGHT_PASSED_NO_SPEND'; save(report); } };
}

export function verifyManifest(root, manifest, { read = path => readFileSync(resolve(root, path)), execution = false } = {}) {
  assert.equal(manifest.scope, 'ISOLATED_LOCAL_TEST_ONLY');
  assert.deepEqual(manifest.target, TARGET);
  assert.equal(manifest.maximumPaidRequests, 1);
  assert.equal(manifest.maximumCredits, 2);
  assert.equal(manifest.retries, 0);
  assert.deepEqual(manifest.markets, ['player_points']);
  assert.deepEqual(manifest.regions, ['us', 'us2']);
  assert.equal(manifest.productionWrites, false);
  approvedRunLockPath(root, manifest);
  const proposalBytes = read(manifest.proposalPath);
  assert.equal(sha256(proposalBytes), manifest.proposalSHA256, 'REVIEWED_PROPOSAL_CHANGED');
  const proposal = JSON.parse(proposalBytes);
  const inventory = JSON.parse(read(proposal.baselineInventory));
  assert.equal(inventory.files.length, 270);
  assert.equal(sha256(JSON.stringify(inventory.files)), manifest.baselineFilesSHA256, 'HISTORICAL_INVENTORY_CHANGED');
  assert.equal(proposal.files.length, 25);
  assert.equal(proposal.supportingFilesOutsideOldInventory.length, 7);
  const local = [...proposal.files, ...proposal.supportingFilesOutsideOldInventory];
  assert.equal(new Set(local.map(row => row.path)).size, 32);
  const timing = new Map();
  if (manifest.timingPolicy) {
    const bytes = read(manifest.timingPolicy.path);
    assert.equal(sha256(bytes), manifest.timingPolicy.sha256, 'TIMING_POLICY_MANIFEST_CHANGED');
    const policy = JSON.parse(bytes);
    assert.equal(policy.scope, 'USER_AUTHORIZED_NBA_V1_EVALUATION_AGE_TIMING_ONLY');
    assert.equal(policy.quoteMaxAgeMs, 300000);
    assert.equal(policy.paidRequestsAuthorized, 0);
    assert.deepEqual(policy.files.map(row => row.path).sort(), [
      'lib/nba/prediction/engine.ts', 'lib/nba/prediction/types.ts', 'lib/finder/nbaEngine.ts',
      'lib/nba/provisionalEstimates.ts', 'components/NBAPresentationCards.tsx',
      'lib/nba/prediction/quoteTiming.ts', 'lib/nba/prediction/v1Forward.ts' ].sort(), 'TIMING_POLICY_SOURCE_SET_CHANGED');
    for (const row of policy.files) {
      assert.ok(!timing.has(row.path), 'TIMING_POLICY_DUPLICATE_SOURCE');
      const previous = local.find(entry => entry.path === row.path)?.proposedSHA256
        ?? inventory.files.find(entry => entry.path === row.path)?.currentSHA256 ?? null;
      assert.equal(row.previousSHA256, previous, 'TIMING_POLICY_PARENT_MISMATCH');
      assert.equal(sha256(read(row.path)), row.sha256, `SOURCE_CHANGED:${row.path}`);
      timing.set(row.path, row.sha256);
    }
  }
  const overrides = new Map(proposal.files.map(row => [row.path, row]));
  for (const row of inventory.files) {
    const changed = overrides.get(row.path);
    if (changed) assert.equal(changed.previousSHA256, row.currentSHA256);
    assert.equal(sha256(read(row.path)), timing.get(row.path) ?? changed?.proposedSHA256 ?? row.currentSHA256, `SOURCE_CHANGED:${row.path}`);
  }
  for (const row of local) assert.equal(sha256(read(row.path)), timing.get(row.path) ?? row.proposedSHA256, `SOURCE_CHANGED:${row.path}`);
  assert.deepEqual(manifest.executionFiles.map(row => row.path).sort(), [
    'scripts/isolated-nba-test-safety.mjs', 'scripts/run-isolated-nba-points-test.mjs' ].sort(), 'EXACT_EXECUTION_SOURCE_SET_REQUIRED');
  for (const row of manifest.executionFiles) assert.equal(sha256(read(row.path)), row.sha256, `EXECUTION_SOURCE_CHANGED:${row.path}`);
  if (execution) assert.equal(manifest.executionFiles.length, 2, 'RUNNER_NOT_FROZEN');
  if (manifest.officialAvailabilityArchive) {
    const config = manifest.officialAvailabilityArchive;
    assert.ok(config.path.startsWith('.cache/nba-official-availability/') && !config.path.includes('..'));
    assert.equal(archiveTreeDigest(resolve(root, config.path)).sha256, config.treeSHA256, 'OFFICIAL_ARCHIVE_FILES_CHANGED');
    assert.equal(sha256(readFileSync(resolve(root, config.reportPath))), config.reportSHA256, 'OFFICIAL_REPORT_BYTES_CHANGED');
  }
  return { reviewedFiles: local.length, baselineFiles: inventory.files.length, executionFiles: manifest.executionFiles.length };
}

export function requirePregame(scoreboard, now = Date.now()) {
  const matches = (scoreboard.events ?? []).filter(event => event.id === TARGET.gameId);
  assert.equal(matches.length, 1, 'TARGET_SCHEDULE_MISSING_OR_AMBIGUOUS');
  const event = matches[0];
  assert.equal(event.status?.type?.state, 'pre', 'TARGET_NOT_PREGAME');
  assert.notEqual(event.status?.type?.completed, true);
  assert.equal(event.season?.type ?? scoreboard.season?.type, 2, 'REGULAR_SEASON_REQUIRED');
  assert.equal(event.season?.year ?? scoreboard.season?.year, 2027, 'SEASON_IDENTITY_REQUIRED');
  assert.equal(Date.parse(event.date), Date.parse(TARGET.tipoff), 'TARGET_TIPOFF_CHANGED');
  assert.ok(now < Date.parse(TARGET.tipoff), 'TARGET_STARTED');
  const teams = event.competitions?.[0]?.competitors ?? [];
  for (const [homeAway, id, name] of [['home', TARGET.homeId, TARGET.home], ['away', TARGET.awayId, TARGET.away]]) {
    const found = teams.filter(row => row.homeAway === homeAway);
    assert.equal(found.length, 1);
    assert.equal(Number(found[0].team.id), id);
    assert.equal(found[0].team.displayName, name);
  }
}

export function requireProviderEvent(events, now = Date.now()) {
  const matches = events.filter(event => event.home_team === TARGET.home && event.away_team === TARGET.away
    && Math.abs(Date.parse(event.commence_time) - Date.parse(TARGET.tipoff)) <= 15 * 60000);
  assert.equal(matches.length, 1, 'PROVIDER_EVENT_AMBIGUOUS_OR_MISSING');
  assert.equal(matches[0].id, TARGET.eventId);
  assert.equal(Date.parse(matches[0].commence_time), Date.parse(TARGET.providerTipoff));
  assert.ok(now < Date.parse(TARGET.tipoff));
}

export function assertIsolatedEnvironment(environment) {
  for (const key of Object.keys(environment)) if (/^(KV_|UPSTASH_|VERCEL_|AWS_|AZURE_|GOOGLE_|DATABASE_URL|REDIS_|OPENAI_|PAID_RESEARCH_OPERATOR_SECRET|DEEPSIDE_LOCAL_OPERATOR_SECRET)/.test(key)) {
    assert.ok(!environment[key], `PRODUCTION_CREDENTIAL_PRESENT:${key}`);
  }
  assert.equal(environment.NODE_ENV, 'development');
  for (const key of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH',
    'NBA_FULL_SLATE_PAID_RESEARCH', 'NBA_PROSPECTIVE_COLLECTION_ENABLED']) assert.equal(environment[key], 'false');
}

export function verifiedScheduleSummaryGames(data, teamId, phase, now = Date.now()) {
  assert.ok([8, 20].includes(teamId) && [1, 2, 3].includes(phase), 'TARGET_SCHEDULE_SCOPE_REQUIRED');
  assert.equal(Number(data.team?.id), teamId, 'SCHEDULE_TEAM_IDENTITY_UNVERIFIED');
  assert.ok(Array.isArray(data.events), 'SCHEDULE_EVENTS_UNAVAILABLE');
  return data.events.flatMap(event => {
    const competition = event.competitions?.[0];
    const teams = competition?.competitors ?? [];
    const home = teams.filter(row => row.homeAway === 'home');
    const away = teams.filter(row => row.homeAway === 'away');
    const homeId = Number(home[0]?.team?.id);
    const awayId = Number(away[0]?.team?.id);
    const date = Date.parse(event.date ?? competition?.date ?? '');
    if (!/^\d+$/.test(event.id ?? '') || event.id === TARGET.gameId || Number(event.season?.year) !== 2027
      || Number(event.seasonType?.type ?? event.season?.type) !== phase
      || home.length !== 1 || away.length !== 1 || !Number.isSafeInteger(homeId) || !Number.isSafeInteger(awayId)
      || homeId <= 0 || awayId <= 0 || homeId === awayId || ![homeId, awayId].includes(teamId)
      || competition?.status?.type?.completed !== true || !Number.isFinite(date)
      || date >= Math.min(now, Date.parse(TARGET.tipoff))) return [];
    return [{ gameId: event.id, date, phase }];
  });
}

export function createBoundary({ transport, save = () => {}, recordEvidence = () => {}, now = Date.now, maxFreeRequests = 400 }) {
  let stopped = false;
  let armed = false;
  let readyUntil = 0;
  let queue = Promise.resolve();
  const cache = new Map();
  const permittedPlayers = new Set();
  const rosterPlayers = new Map();
  const permittedSummaries = new Set([TARGET.gameId]);
  const historicalGames = new Map([[8, new Map()], [20, new Map()]]);
  const report = { paidRequests: 0, creditsCharged: 0, freeRequests: 0, writes: 0, status: 'PREPARING' };
  const deny = reason => { stopped = true; report.status = reason; save(report); throw new Error(reason); };
  const fetcher = async (input, init = {}) => {
    if (stopped) throw new Error('NETWORK_LATCHED_STOP_NO_RETRY');
    try {
      const request = input instanceof Request ? input : null;
      const url = new URL(request ? request.url : input);
      const method = (init.method ?? request?.method ?? 'GET').toUpperCase();
      assert.equal(method, 'GET', 'NETWORK_WRITES_DENIED');
      assert.ok(!init.body && !request?.body && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash);
      let paid = false;
      if (url.origin === 'https://api.the-odds-api.com') {
        paid = url.pathname !== '/v4/sports/basketball_nba/events';
        assert.equal(url.pathname, paid ? PAID_PATH : '/v4/sports/basketball_nba/events', 'PAID_DISCOVERY_OR_OTHER_EVENT_DENIED');
        const keys = [...url.searchParams.keys()];
        assert.equal(new Set(keys).size, keys.length);
        assert.ok(keys.every(key => (paid ? ['apiKey', 'markets', 'regions', 'oddsFormat'] : ['apiKey']).includes(key)));
        assert.ok(url.searchParams.get('apiKey'));
        if (paid) {
          assert.ok(armed && now() <= readyUntil && now() < Date.parse(TARGET.tipoff), 'PIPELINE_NOT_READY_OR_PREGAME_EXPIRED');
          assert.equal(url.searchParams.get('markets'), 'player_points');
          assert.equal(url.searchParams.get('regions'), 'us,us2');
          assert.equal(url.searchParams.get('oddsFormat'), 'american');
          assert.equal(report.paidRequests, 0, 'ONE_REQUEST_ALREADY_USED');
          report.paidRequests = 1;
          report.creditsCharged = null;
          report.status = 'SENT_NO_RETRY';
          save(report);
          armed = false;
        }
      } else {
        const site = url.hostname === 'site.api.espn.com' && url.pathname.startsWith('/apis/site/v2/sports/basketball/nba/');
        const web = url.hostname === 'site.web.api.espn.com' && url.pathname.startsWith('/apis/');
        assert.ok(site || web, 'PRODUCTION_OR_UNRELATED_HOST_DENIED');
        const path = site ? url.pathname.slice('/apis/site/v2/sports/basketball/nba/'.length) : url.pathname.slice('/apis/'.length);
        const player = path.match(/^common\/v3\/sports\/basketball\/nba\/athletes\/(\d+)(?:\/gamelog)?$/);
        const category = player ? path.endsWith('/gamelog') ? 'PLAYER_HISTORY' : 'PLAYER_PROFILE'
          : path === 'search/v2' ? 'PLAYER_SEARCH' : path === 'summary' ? 'GAME_SUMMARY'
            : /^teams\/(8|20)\/roster$/.test(path) ? 'TEAM_ROSTER' : 'OTHER_ESPN_ENDPOINT';
        const allowed = site && (path === 'scoreboard' && url.searchParams.get('dates') === '20261104'
          || path === 'injuries' || /^teams\/(8|20)\/(roster|schedule|statistics)$/.test(path)
          || path === 'summary' && permittedSummaries.has(url.searchParams.get('event')))
          || web && (player && permittedPlayers.has(player[1]) || path === 'search/v2');
        if (!allowed) report.deniedESPN = { category, playerId: player?.[1] ?? null,
          ...(category === 'GAME_SUMMARY' ? { gameId: /^\d+$/.test(url.searchParams.get('event') ?? '') ? url.searchParams.get('event') : null } : {}),
          reason: player ? 'PLAYER_ID_NOT_IN_VERIFIED_TARGET_ROSTERS' : 'ENDPOINT_OUTSIDE_TARGET_ALLOWLIST' };
        assert.ok(allowed, 'ESPN_SCOPE_DENIED');
        const allowedQuery = [...url.searchParams.keys()].every(key => ['dates', 'season', 'seasontype', 'limit', 'event', 'query'].includes(key));
        if (!allowedQuery) report.deniedESPN = { category, playerId: player?.[1] ?? null,
          ...(category === 'GAME_SUMMARY' ? { gameId: /^\d+$/.test(url.searchParams.get('event') ?? '') ? url.searchParams.get('event') : null } : {}),
          reason: 'QUERY_PARAMETER_NOT_ALLOWLISTED' };
        assert.ok(allowedQuery, 'ESPN_QUERY_DENIED');
        if (site && /^teams\/(8|20)\/schedule$/.test(path)) {
          assert.equal(url.searchParams.get('season'), '2027', 'TARGET_SCHEDULE_SEASON_REQUIRED');
          assert.ok(['1', '2', '3'].includes(url.searchParams.get('seasontype')), 'TARGET_SCHEDULE_PHASE_REQUIRED');
        }
      }
      const identity = url.origin === 'https://api.the-odds-api.com' ? url.origin + url.pathname : url.href;
      const cached = cache.get(identity);
      if (!paid && cached && now() - cached.observedAt <= 300000) return new Response(cached.body, { status: 200 });
      if (!paid) { assert.ok(report.freeRequests < maxFreeRequests, 'FREE_REQUEST_LIMIT'); report.freeRequests += 1; }
      const previous = queue;
      let release;
      queue = new Promise(resolveQueue => { release = resolveQueue; });
      await previous;
      let response;
      try {
        if (stopped) throw new Error('NETWORK_LATCHED_STOP_NO_RETRY');
        if (paid) assert.ok(now() <= readyUntil && now() < Date.parse(TARGET.tipoff), 'DISPATCH_READINESS_EXPIRED');
        response = await transport(url, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
        if (url.origin === 'https://api.the-odds-api.com') {
          const cost = response.headers.get('x-requests-last');
          assert.ok(cost != null && /^\d+$/.test(cost), 'PROVIDER_COST_UNKNOWN_STOP');
          if (paid) { report.creditsCharged = Number(cost); save(report); assert.ok(Number(cost) <= 2, 'PROVIDER_COST_EXCEEDED_STOP'); }
          else assert.equal(Number(cost), 0, 'FREE_ENDPOINT_COST_NOT_ZERO');
        }
        assert.ok(response.ok && !response.redirected, 'NETWORK_RESPONSE_FAILED_NO_RETRY');
        const text = await response.text();
        assert.ok(Buffer.byteLength(text) <= 8 * 1024 * 1024, 'RESPONSE_TOO_LARGE');
        const data = JSON.parse(text);
        if (['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)) {
          recordEvidence(evidenceReceipt(url, text, new Date(now()).toISOString()));
        }
        const rosterTeam = url.pathname.match(/\/teams\/(8|20)\/roster$/)?.[1];
        if (rosterTeam) {
          const ids = new Set();
          for (const athlete of data.athletes ?? []) {
            assert.ok(/^\d+$/.test(String(athlete.id)));
            ids.add(String(athlete.id));
          }
          rosterPlayers.set(rosterTeam, ids);
          permittedPlayers.clear();
          for (const rows of rosterPlayers.values()) for (const id of rows) permittedPlayers.add(id);
        }
        const scheduleTeam = url.pathname.match(/\/teams\/(8|20)\/schedule$/)?.[1];
        if (scheduleTeam) {
          const records = historicalGames.get(Number(scheduleTeam));
          for (const game of verifiedScheduleSummaryGames(data, Number(scheduleTeam), Number(url.searchParams.get('seasontype')), now())) {
            records.set(game.gameId, game);
          }
          permittedSummaries.clear();
          permittedSummaries.add(TARGET.gameId);
          for (const rows of historicalGames.values()) {
            const selected = [...rows.values()].sort((first, second) => Number(second.phase === 2) - Number(first.phase === 2)
              || second.date - first.date).slice(0, 15);
            for (const game of selected) permittedSummaries.add(game.gameId);
          }
          report.authorizedHistoricalSummaryIds = [...permittedSummaries].filter(id => id !== TARGET.gameId).sort();
        }
        if (url.hostname === 'site.web.api.espn.com' && url.pathname === '/apis/search/v2') {
          for (const group of data.results ?? []) if (group.type === 'player') {
            group.contents = (group.contents ?? []).filter(entry => {
              const id = entry.link?.web?.match(/\/id\/(\d+)\//)?.[1];
              return id != null && permittedPlayers.has(id);
            });
          }
        }
        const safeText = JSON.stringify(data);
        if (!paid) cache.set(identity, { body: safeText, observedAt: now() });
        return new Response(safeText, { status: 200, headers: response.headers });
      } finally { release(); }
    } catch (error) { return deny(error instanceof Error ? error.message : 'NETWORK_DENIED'); }
  };
  return { fetch: fetcher, report,
    arm: until => { assert.ok(!stopped && !armed && !report.paidRequests && until > now() && until <= now() + 30000); readyUntil = until; armed = true; },
    invalidateSchedule: () => { cache.delete('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261104'); },
    healthy: () => { assert.ok(!stopped, 'NETWORK_LATCHED_STOP_NO_RETRY'); },
  };
}

export function assertLocalDirectory(directory) {
  assert.equal(realpathSync(directory), resolve(directory));
  assert.ok(/deepside-nba-isolated-/.test(directory), 'LOCAL_OUTPUT_DIRECTORY_REQUIRED');
}