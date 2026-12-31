import { getResearchSession, saveResearchSession } from '../ai/agent/sessionStore';
import type { NBAV1PublicationReference, ResearchSession } from '../ai/agent/session';
import { interpretBettingIntent } from '../../communication/intent';
import { listPermanentPurchasedResearchByDate } from './prediction/purchasedResearchIndexStore';
import { recoverV1UnindexedAcquisitions } from './prediction/v1AcquisitionRecovery';
import { createV1CompletedHistoricalSession, readV1WebsitePublication, readV1WebsitePublicationForDiscovery, recoverV1WebsitePublication,
  v1WebsiteSessionFromPublication } from './prediction/v1WebsiteResearch';
import { matchesNBARequestScope, parseNBARequestScope, requiresNBAPlayerClarification } from './prediction/gameLines/requestScope';
import { scopeNBAResearchMarkets } from './researchMarketScope';
import type { NBAResearchFilter } from './researchMarkets';
import type { PurchasedResearchIndex } from './prediction/purchasedResearchIndex';
import { kvEval } from '../storage/kv';
import { readNBAEligibilitySnapshot, withNBAEligibilitySnapshot } from './gameEligibility';
import type { NBAGameCoverage } from '../finder/nbaEngine';
import { recordManualRunFailure } from './manualRunDiagnostics';
import { coordinateV1FullSlateResearch } from './prediction/v1FullSlateCoordinator';
import { NBA_FULL_SLATE_MARKETS } from './fullSlateScope';
import { withV1ResearchReadConsistency } from './prediction/v1ResearchReadConsistency';

const readSession = `-- nba-manual-completed-session-read
return redis.call('GET', KEYS[1]) or 'NOT_FOUND'`;
const claimSession = `-- nba-manual-completed-session-claim
local current = redis.call('GET', KEYS[1])
if current and current ~= ARGV[3] then return current end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return ARGV[1]`;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

async function currentPublication(runId: string) {
  try {
    return await readV1WebsitePublicationForDiscovery(runId);
  } catch (error) {
    await recordManualRunFailure(runId, 'DISCOVERY', error);
    if (error instanceof Error && ['STALE', 'V1_PUBLICATION_GAME_UNAVAILABLE'].includes(error.message)) return null;
    throw error;
  }
}

function matchesReference(reference: NBAV1PublicationReference, publication: NonNullable<Awaited<ReturnType<typeof readV1WebsitePublication>>>) {
  return !publication.synthetic && !reference.synthetic && publication.runId === reference.runId
    && publication.slateDate === reference.slateDate && publication.game.gameId === reference.gameId
    && publication.game.eventId === reference.eventId && publication.manifestHash === reference.manifestHash
    && publication.candidateHash === reference.candidateHash;
}

function combineCurrentSessions(sessions: ResearchSession[], query: string): ResearchSession {
  const first = sessions[0];
  const ids = new Set<string>();
  for (const session of sessions) {
    const currentIds = new Set([...session.candidates.map(candidate => candidate.candidateId),
      ...(session.nbaPresentationResearch ?? []).map(input => input.candidateId),
      ...(session.gameCandidates ?? []).map(candidate => candidate.candidateId)]);
    for (const id of currentIds) {
      if (ids.has(id)) throw new Error('CURRENT_PUBLICATION_CANDIDATE_CONFLICT');
      ids.add(id);
    }
  }
  return { ...first, queryIntent: query, candidates: sessions.flatMap(session => session.candidates),
    nbaPresentationResearch: sessions.flatMap(session => session.nbaPresentationResearch ?? []),
    gameCandidates: sessions.flatMap(session => session.gameCandidates ?? []),
    modeledGames: sessions.flatMap(session => session.modeledGames ?? []),
    scopeGameIds: sessions.flatMap(session => session.scopeGameIds ?? []),
    toolMeta: { ...first.toolMeta, gamesFound: sessions.length, gamesScheduled: sessions.length,
      candidatesFound: sessions.reduce((sum, session) => sum + session.candidates.length, 0),
      partialCoverage: true, researchComplete: false } };
}

async function discoverCurrent(indexes: PurchasedResearchIndex[], query: string, date: string, filter: NBAResearchFilter,
  pendingGames: ReadonlySet<string>, failedGames: ReadonlySet<string>) {
  const freshIndexes = indexes.filter(index => !(Date.now() > Date.parse(index.capturedAt) + 299_999));
  if (!freshIndexes.length) return null;
  const scope = parseNBARequestScope(query);
  if (scope.clarification) return { status: 'CLARIFY' as const, message: scope.clarification };
  const { schedule, statuses } = await readNBAEligibilitySnapshot(date);
  const eligibleScope = new Set(schedule.filter(game => statuses.get(game.id) === 'SCHEDULED' && !game.completed
    && Number.isFinite(Date.parse(game.gameTime)) && Date.parse(game.gameTime) > Date.now()
    && matchesNBARequestScope(scope, [game.homeTeam.displayName, game.awayTeam.displayName])).map(game => game.id));
  const { publications, recovering, unavailable, failed, failures } = await coordinateV1FullSlateResearch({
    date, gameIds: [...eligibleScope], indexes: freshIndexes, pendingGames, failedGames,
    read: currentPublication, recover: recoverV1WebsitePublication,
    recordFailure: (runId, error) => recordManualRunFailure(runId, 'DISCOVERY', error),
  });
  if (publications.some(publication => 'format' in publication && publication.format === 'FRAMED_SNAPSHOT')) {
    if (failures.length) throw failures[0];
    if (recovering.size) throw new Error('V1_RECOVERY_BUSY');
    const markets = filter.marketIds ?? [...NBA_FULL_SLATE_MARKETS];
    if (!markets.length || markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))) {
      throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    }
    const { discoverV1SnapshotPublications } = await import('./prediction/v1SnapshotDiscovery');
    const result = await discoverV1SnapshotPublications({ date, query, filter, markets, captureMissing: true,
      executions: publications.map(publication => ({ runId: publication.runId, gameId: publication.game.gameId,
        eventId: publication.game.eventId })) });
    if (result?.status === 'LEGACY_SNAPSHOT') throw new Error('V1_SNAPSHOT_APPROVAL_REQUIRED');
    return result;
  }
  const available = publications.map(publication => {
    if ('format' in publication) throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
    const session = v1WebsiteSessionFromPublication(publication, query);
    return { publication, session: { ...session, scopeGameIds: [publication.game.gameId] } };
  });
  if (!available.length) {
    if (failures.length) throw failures[0];
    if (recovering.size) throw new Error('V1_RECOVERY_BUSY');
    return null;
  }
  const intent = interpretBettingIntent(query, available.flatMap(run => run.session.candidates), null, 'nba');
  if (intent.clarification) return { status: 'CLARIFY' as const, message: intent.clarification };
  if (requiresNBAPlayerClarification(query, intent.players, scope.includedTeams)) {
    return { status: 'CLARIFY' as const, message: 'Which player or matchup would you like to research?' };
  }
  const playerNames = new Set(intent.players.map(player => player.toLowerCase()));
  const scoped = available.filter(run => matchesNBARequestScope(scope, [run.publication.game.home, run.publication.game.away])
    && (!playerNames.size || run.session.candidates.some(candidate => playerNames.has(candidate.player.toLowerCase()))));
  if (!scoped.length) return null;
  const scopedGameIds = new Set(scoped.map(run => run.publication.game.gameId));
  const games = schedule.filter(game => matchesNBARequestScope(scope, [game.homeTeam.displayName, game.awayTeam.displayName])
    && (!playerNames.size || scopedGameIds.has(game.id))
    && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > Date.now()) && !game.completed);
  const eligible = new Set(games.filter(game => statuses.get(game.id) === 'SCHEDULED'
    && Number.isFinite(Date.parse(game.gameTime))).map(game => game.id));
  const matching = scoped.filter(run => eligible.has(run.publication.game.gameId));
  if (!matching.length) return null;
  const byCurrentGame = new Map(matching.map(run => [run.publication.game.gameId, run]));
  const coverage: NBAGameCoverage[] = games.flatMap(game => {
    const status = Number.isFinite(Date.parse(game.gameTime)) ? statuses.get(game.id) ?? 'UNKNOWN' : 'UNKNOWN';
    if (status === 'NOT_SCHEDULED') return [];
    const published = byCurrentGame.get(game.id);
    return [{ gameId: game.id, eventId: published?.publication.game.eventId ?? null,
      state: published ? 'RESEARCHED' as const : 'NOT_FETCHED' as const,
      reason: `${game.awayTeam.displayName} at ${game.homeTeam.displayName}: ${status === 'UNKNOWN'
        ? 'official game status or start time could not be verified.'
        : published ? 'current publication available; complete game and market coverage is not yet verified.'
          : recovering.has(game.id) ? 'retained research recovery is already in progress; completed checkpoints are preserved.'
          : failed.has(game.id) ? 'retained research recovery failed verification; diagnostics were recorded and this game is excluded.'
          : pendingGames.has(game.id) ? 'a prior acquisition is pending reconciliation; no duplicate purchase was started.'
          : failedGames.has(game.id) ? 'retained acquisition verification failed; diagnostics were recorded and no duplicate purchase was started.'
          : unavailable.has(game.id) ? 'retained research is no longer current or the game is unavailable; no paid acquisition was started.'
          : 'no current publication was found; no paid acquisition was started.'}` }];
  });
  const combined = combineCurrentSessions(matching.map(run => run.session), query);
  combined.toolMeta = { ...combined.toolMeta, gamesScheduled: coverage.length, nbaGameCoverage: coverage,
    partialCoverage: true, researchComplete: false };
  const session = scopeNBAResearchMarkets({ ...combined,
    candidates: combined.candidates.filter(candidate => !playerNames.size || playerNames.has(candidate.player.toLowerCase())),
    nbaPresentationResearch: combined.nbaPresentationResearch?.filter(input => !playerNames.size
      || input.subject.kind === 'PLAYER_PROP' && playerNames.has(input.subject.player.name.toLowerCase())),
    ...(playerNames.size ? { gameCandidates: [], modeledGames: [] } : {}),
  }, filter);
  const candidateIds = [...new Set([...session.candidates.map(candidate => candidate.candidateId),
    ...(session.nbaPresentationResearch ?? []).map(input => input.candidateId),
    ...(session.gameCandidates ?? []).map(candidate => candidate.candidateId)])];
  if (!candidateIds.length) return null;
  session.nbaV1Discovery = { publications: matching.map(run => run.session.nbaV1Publication!), candidateIds };
  const id = await saveResearchSession(session);
  return { status: 'CURRENT' as const, id, intent, games: matching.length, candidates: candidateIds.length, session };
}

export function restoreDiscoveredCurrentNBAResearch(saved: ResearchSession) {
  return withV1ResearchReadConsistency(saved.date, () => withNBAEligibilitySnapshot(() => restoreCurrentResearch(saved)));
}

async function restoreCurrentResearch(saved: ResearchSession) {
  const discovery = saved.nbaV1Discovery;
  if (!discovery?.publications.length || !discovery.candidateIds.length
    || new Set(discovery.candidateIds).size !== discovery.candidateIds.length
    || discovery.publications.some(reference => reference.slateDate !== saved.date)
    || new Set(discovery.publications.map(reference => reference.gameId)).size !== discovery.publications.length) {
    throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
  }
  const reconciliation = await recoverV1UnindexedAcquisitions(saved.date);
  const pendingGames = new Set(reconciliation.pendingGames);
  const failedGames = new Set(reconciliation.failedGames);
  const resolved = await Promise.all(discovery.publications.map(async reference => {
    if (failedGames.has(reference.gameId)) return { reference, session: null, reason: 'failed' as const };
    if (pendingGames.has(reference.gameId)) return { reference, session: null, reason: 'pending' as const };
    const publication = await currentPublication(reference.runId);
    if (!publication) return { reference, session: null, reason: 'expired' as const };
    if ('format' in publication) throw new Error('V1_FRAMED_SNAPSHOT_REQUIRED');
    if (!matchesReference(reference, publication) || reference.slateDate !== saved.date) throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
    const session = v1WebsiteSessionFromPublication(publication, saved.queryIntent);
    return { reference, session: { ...session, scopeGameIds: [publication.game.gameId] }, reason: null };
  }));
  const publications = resolved.flatMap(row => row.session ? [row.session] : []);
  if (!publications.length) {
    if (resolved.some(row => row.reason === 'failed')) throw new Error('NBA_ACQUISITION_RECONCILIATION_FAILED');
    if (resolved.some(row => row.reason === 'pending')) throw new Error('NBA_ACQUISITION_RECONCILIATION_REQUIRED');
    throw new Error('CURRENT_PUBLICATION_EXPIRED');
  }
  const combined = combineCurrentSessions(publications, saved.queryIntent);
  const ids = new Set(discovery.candidateIds);
  const found = new Set([...combined.candidates.map(candidate => candidate.candidateId),
    ...(combined.nbaPresentationResearch ?? []).map(input => input.candidateId),
    ...(combined.gameCandidates ?? []).map(candidate => candidate.candidateId)]);
  const unavailableGames = new Set(resolved.filter(row => !row.session).map(row => row.reference.gameId));
  const savedGames = new Map<string, string>();
  const rememberGame = (id: string, gameId: string | null | undefined) => {
    if (!ids.has(id) || !gameId) return;
    if (savedGames.has(id) && savedGames.get(id) !== gameId) throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
    savedGames.set(id, gameId);
  };
  for (const candidate of saved.candidates) rememberGame(candidate.candidateId, candidate.gameId);
  for (const input of saved.nbaPresentationResearch ?? []) rememberGame(input.candidateId, input.subject.gameId);
  for (const candidate of saved.gameCandidates ?? []) rememberGame(candidate.candidateId, candidate.gameId);
  for (const row of resolved) if (row.session) {
    const restoredIds = [...row.session.candidates.map(candidate => candidate.candidateId),
      ...(row.session.nbaPresentationResearch ?? []).map(input => input.candidateId),
      ...(row.session.gameCandidates ?? []).map(candidate => candidate.candidateId)];
    if (restoredIds.some(id => ids.has(id) && savedGames.has(id) && savedGames.get(id) !== row.reference.gameId)) {
      throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
    }
  }
  if ([...ids].some(id => !found.has(id) && !unavailableGames.has(savedGames.get(id) ?? ''))) {
    throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
  }
  const unavailableReasons = new Map(resolved.filter(row => !row.session).map(row => [row.reference.gameId,
    row.reason === 'failed' ? 'Retained acquisition verification failed; diagnostics were recorded and no duplicate purchase was started.'
      : row.reason === 'pending' ? 'A prior acquisition is pending reconciliation; no duplicate purchase was started.'
        : 'Previously published research is no longer current or the game is unavailable; no quote refresh was started.']));
  for (const game of saved.toolMeta.nbaGameCoverage ?? []) {
    if (failedGames.has(game.gameId)) unavailableReasons.set(game.gameId,
      'Retained acquisition verification failed; diagnostics were recorded and no duplicate purchase was started.');
    else if (pendingGames.has(game.gameId)) unavailableReasons.set(game.gameId,
      'A prior acquisition is pending reconciliation; no duplicate purchase was started.');
  }
  const coverage = (saved.toolMeta.nbaGameCoverage ?? []).map(game => unavailableReasons.has(game.gameId)
    ? { ...game, state: 'NOT_FETCHED' as const, reason: `Game ${game.gameId}: ${unavailableReasons.get(game.gameId)}` }
    : game);
  for (const row of resolved) if (!row.session && !coverage.some(game => game.gameId === row.reference.gameId)) {
    coverage.push({ gameId: row.reference.gameId, eventId: row.reference.eventId, state: 'NOT_FETCHED',
      reason: `Game ${row.reference.gameId}: ${unavailableReasons.get(row.reference.gameId)}` });
  }
  const savedGamesById = new Map((saved.modeledGames ?? []).map(game => [game.gameId, game]));
  if (savedGamesById.size !== (saved.modeledGames ?? []).length) throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
  const modeledGames = (combined.modeledGames ?? []).flatMap(game => {
    const savedGame = savedGamesById.get(game.gameId);
    if (!savedGame) return [];
    const available = new Set((game.quotes ?? []).map(quote => JSON.stringify(quote)));
    if ((savedGame.quotes ?? []).some(quote => !available.has(JSON.stringify(quote)))) {
      throw new Error('CURRENT_PUBLICATION_REFERENCE_INVALID');
    }
    const selected = new Set((savedGame.quotes ?? []).map(quote => JSON.stringify(quote)));
    return [{ ...game, quotes: game.quotes?.filter(quote => selected.has(JSON.stringify(quote))) }];
  });
  return { ...combined, candidates: combined.candidates.filter(candidate => ids.has(candidate.candidateId)),
    nbaPresentationResearch: combined.nbaPresentationResearch?.filter(input => ids.has(input.candidateId)),
    gameCandidates: combined.gameCandidates?.filter(candidate => ids.has(candidate.candidateId)), modeledGames, nbaV1Discovery: discovery,
    toolMeta: { ...combined.toolMeta, gamesScheduled: saved.toolMeta.gamesScheduled, nbaGameCoverage: coverage,
      partialCoverage: true, researchComplete: false } };
}

async function completedSession(runId: string, date: string, gameId: string) {
  const key = `nba:manual:{nba-manual-acquisition}:completed-session:${runId}`;
  const previous = await kvEval<string>(readSession, [key], []);
  if (typeof previous !== 'string' || previous !== 'NOT_FOUND' && !uuid.test(previous)) {
    throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
  }
  const valid = (session: ResearchSession | null): session is ResearchSession => Boolean(session
    && session.sport === 'nba' && session.date === date && session.nbaHistoricalCapture?.runId === runId
    && session.nbaHistoricalCapture.candidateCount === session.candidates.length
    && session.scopeGameIds?.length === 1 && session.scopeGameIds[0] === gameId);
  const existing = previous === 'NOT_FOUND' ? null : await getResearchSession(previous);
  if (existing && !valid(existing)) throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
  if (existing) return { id: previous, session: existing };
  const completed = await createV1CompletedHistoricalSession(runId, date);
  if (!completed) return null;
  if (!valid(completed.session)) throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
  const created = await saveResearchSession(completed.session);
  const selected = await kvEval<string>(claimSession, [key], [created, 86_400, previous === 'NOT_FOUND' ? '' : previous]);
  if (typeof selected !== 'string' || !uuid.test(selected)) throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
  const session = selected === created ? completed.session : await getResearchSession(selected);
  if (!valid(session)) throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
  return { id: selected, session };
}

export function discoverSavedNBAResearch(query: string, date: string, filter: NBAResearchFilter) {
  return withV1ResearchReadConsistency(date, () => withNBAEligibilitySnapshot(() => discoverSavedResearch(query, date, filter)));
}

async function discoverSavedResearch(query: string, date: string, filter: NBAResearchFilter) {
  const scope = parseNBARequestScope(query);
  if (scope.clarification) return { status: 'CLARIFY' as const, message: scope.clarification };
  const recovery = await recoverV1UnindexedAcquisitions(date);
  const pendingGames = new Set(recovery.pendingGames);
  const failedGames = new Set(recovery.failedGames);
  const indexes = await listPermanentPurchasedResearchByDate(date);
  const current = await discoverCurrent(indexes, query, date, filter, pendingGames, failedGames);
  if (current) return current;
  if (pendingGames.size || failedGames.size) {
    const { schedule, statuses } = await readNBAEligibilitySnapshot(date);
    const relevant = schedule.filter(game => statuses.get(game.id) === 'SCHEDULED' && !game.completed
      && Number.isFinite(Date.parse(game.gameTime)) && Date.parse(game.gameTime) > Date.now()
      && matchesNBARequestScope(scope, [game.homeTeam.displayName, game.awayTeam.displayName]));
    if (relevant.some(game => failedGames.has(game.id))) return { status: 'RECONCILIATION_FAILED' as const };
    if (relevant.some(game => pendingGames.has(game.id))) return { status: 'PENDING_RECONCILIATION' as const };
  }
  const runs = [];
  for (const index of indexes) {
    let completed: Awaited<ReturnType<typeof completedSession>>;
    try { completed = await completedSession(index.runId, date, index.gameId); }
    catch (error) {
      await recordManualRunFailure(index.runId, 'DISCOVERY', error);
      throw error;
    }
    if (completed) runs.push(completed);
  }
  if (!runs.length) return null;
  const records = runs.flatMap(run => run.session.candidates);
  const intent = interpretBettingIntent(query, records, null, 'nba');
  if (intent.clarification) return { status: 'CLARIFY' as const, message: intent.clarification };
  if (requiresNBAPlayerClarification(query, intent.players, scope.includedTeams)) {
    return { status: 'CLARIFY' as const, message: 'Which player or matchup would you like to research?' };
  }
  const scopedRuns = scope.includedTeams.length || scope.excludedGames.length ? runs.filter(run => run.session.candidates.some(candidate =>
    matchesNBARequestScope(scope, [candidate.team, candidate.opponent]))) : runs;
  const playerNames = intent.players.map(name => name.toLowerCase());
  const selected = scopedRuns.flatMap(run => run.session.candidates).filter(candidate =>
    !playerNames.length || playerNames.includes(candidate.player.toLowerCase()));
  const selectedIds = new Set(selected.map(candidate => candidate.candidateId));
  if (selectedIds.size !== selected.length) throw new Error('COMPLETED_SESSION_CANDIDATE_CONFLICT');
  const inputs = scopedRuns.flatMap(run => run.session.nbaPresentationResearch ?? [])
    .filter(input => selectedIds.has(input.candidateId));
  if (!scopedRuns.length || !inputs.length) return { status: 'NO_MATCH' as const };
  const base = scopedRuns[0].session;
  const capture = base.nbaHistoricalCapture!;
  const session = scopeNBAResearchMarkets({ ...base, generatedAt: new Date().toISOString(), queryIntent: query,
    candidates: selected, nbaPresentationResearch: inputs,
    scopeGameIds: [...new Set(scopedRuns.flatMap(run => run.session.scopeGameIds ?? []))],
    nbaHistoricalCapture: { ...capture, ...(scopedRuns.length > 1
      ? { additionalCaptures: scopedRuns.slice(1).map(run => run.session.nbaHistoricalCapture!) } : {}) },
    toolMeta: { ...base.toolMeta, gamesFound: scopedRuns.length, gamesScheduled: scopedRuns.length,
      candidatesFound: selected.length, partialCoverage: true, researchComplete: false },
  }, filter);
  if (!session.nbaPresentationResearch?.length) return { status: 'NO_MATCH' as const };
  if (scopedRuns.length === 1 && selected.length === base.candidates.length
    && inputs.length === base.nbaPresentationResearch?.length
    && session.candidates.length === base.candidates.length
    && session.nbaPresentationResearch.length === inputs.length) {
    return { status: 'FOUND' as const, id: scopedRuns[0].id, intent, games: 1, candidates: inputs.length };
  }
  const id = await saveResearchSession(session);
  return { status: 'FOUND' as const, id, intent, games: scopedRuns.length, candidates: session.nbaPresentationResearch.length };
}
