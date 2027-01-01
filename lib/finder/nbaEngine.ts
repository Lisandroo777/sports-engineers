import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { getNBASchedule, type NBAScheduleStatus } from '../nba/schedule';
import { verifyNBAUpcomingGame } from '../nba/gameEligibility';
import { searchNBAPlayers, getNBAPlayer, getNBATeamRoster, resolveNBAEventPlayer, type NBAEventPlayerResolution } from '../nba/players';
import { getNBAPlayerGameLogs } from '../nba/stats';
import { getNBAMarketMetadata, NBA_ALTERNATE_MARKET_SUFFIX } from '../nba/oddsTypes';
import { NBA_MARKET_LABELS, type NBAAnalyzableMarket } from '../nba/market';
import { findNBAOddsEvent } from '../nba/odds';
import type { NBAInjuryTier } from '../nba/injuries';
import {
  getOddsEventsForSport, getDiscoveredEventPlayerProps, getLastOddsCreditInfo,
  OddsBudgetGuardError, OddsRefreshNotAuthorizedError,
  beginOddsSpendTracking, beginOddsSpendTrackingAsync, getActiveOddsSpendTracker, withCachedOddsOnly,
  inspectEventPlayerPropsCacheState, isPaidRefreshAllowed, refreshOddsProviderBalance,
} from '../odds/client';
import { isAutomaticOddsRefreshEnabled } from '../odds/autoRefreshLedger';
import { classifyPriceFreshness, analyzePickCandidate, type PriceFreshness, type EliteResearchAnalysis } from '../ai/eliteResearchFilter';
import { buildNBAEliteCandidate, type NBAResearchCandidate } from '../nba/research';
import { estimateExpectedMinutes } from '../nba/projection';
import { buildNBAHistory, type NBAMarketHistory } from '../nba/history';
import { computeNBAOutlierDependency, type NBAOutlierDependency } from '../nba/outlierAnalysis';
import { buildNBAOpponentContextCache, getNBAOpponentContext, type NBAOpponentContext } from '../nba/opponentContext';
import { computeAlternateLineOptimizer, type AlternateLineOptimizerResult } from './alternateLineOptimizer';
import { computeCrossBookThreshold, type CrossBookThresholdResult } from './crossBookThreshold';
import { computeMarketMovement, type MarketMovementSignal } from './marketMovement';
import { buildNBAFailureModes } from '../nba/failureModes';
import { createNBAContextProvider } from '../nba/context/provider';
import { buildNBAResearchContext } from '../nba/context/engine';
import { buildNBAIntelligence } from '../nba/intelligence/engine';
import type { NBAContextSnapshot } from '../nba/context/types';
import type { NBAIntelligenceSnapshot } from '../nba/intelligence/types';
import { nbaObservedGamesFromAgent2Snapshot, nbaObservedGamesFromLogs, seasonNumberFromAgent2, seasonPhaseForAgent2 } from '../nba/prediction/contextAdapter';
import { predictNBAMarket, reuseNBAProjection } from '../nba/prediction/engine';
import { resolvePreparedFinderHistory, type PreparedFinderHistory } from '../nba/prediction/preparedFinderHistory';
import type { NBAInjuryEvidence, NBAProjectionInput, NBAProjectionResult, NBAObservedGame } from '../nba/prediction/types';
import { selectNBAAsOfHistory } from '../nba/prediction/history';
import { archivedPlayerAvailability, preparedPlayerAvailability } from '../nba/prediction/preparedPlayerAvailability';
import { canResearchPlayerAvailability, type PlayerAvailability } from '../nba/prediction/playerAvailability';
import { researchNBAGameLines } from '../nba/prediction/gameLines/pipeline';
import { hasCachedNBAEventOdds, loadCachedNBAPlayerProps } from '../nba/prediction/cachedProps';
import { loadNBAGameIntelligence } from '../nba/prediction/gameLines/intelligenceArchive';
import { buildNBAResearchEvidence, type NBAResearchEvidence } from '../nba/researchEvidence';
import { buildNBASeasonalResearch, type NBASeasonalResearchEvidence, type NBASeasonalResearchInput } from '../nba/seasonalResearch';
import { loadFinderOfficialInjuries, finderOfficialPlayer, withFinderOfficialInjury } from '../nba/prediction/finderOfficialInjuries';
import { officialInjuryMatchup } from '../nba/prediction/localVerifiedInjuries';
import type { OfficialInjuryTarget } from '../nba/intelligence/currentOfficialInjuries';
import { nbaArchivedEvidenceAsOf, readNBAArchivedPublicEvidence, serializeNBAStrictPublicEvidence,
  readNBAPreparedGameStatuses, readNBAPublicEvidence, readNBAStrictPublicEvidence, type NBAArchivedPublicEvidence,
  type NBAPreparedPublicEvidence } from './nbaPreparedPublicEvidence';
import { isV1FinderProgressBound, type V1FinderProgress } from '../nba/prediction/v1FinderProgress';
import { isNBAEvidenceRefreshReuseBound, type NBAEvidenceRefreshReuse } from '../nba/prediction/evidenceRefreshComparison';
import { updateFinderCandidateDigest } from '../nba/prediction/finderCandidateDigest';
import type { EliteCandidateInput } from '../ai/eliteResearchFilter';
import { todaySlateDate } from '../dateModel';
import type { SportProjection } from '../projection/types';
import type { FinderRunSummary, FinderValidationOptions, ValidationPreflight } from './engine';
import { VALIDATION_COST_PER_EVENT, canAffordNextValidationGame } from './engine';
import { assertV1AcquisitionConsistencyProven } from '../nba/prediction/v1AcquisitionConsistencyGate';

export const NBA_ODDS_SPORT_KEY = 'basketball_nba';

/** Canonical NBA prop markets used when paid market-discovery is unavailable. */
const NBA_FALLBACK_MARKETS = [
  'player_points', 'player_rebounds', 'player_assists', 'player_threes',
  'player_blocks', 'player_steals', 'player_turnovers',
  'player_points_rebounds_assists', 'player_points_rebounds', 'player_points_assists', 'player_rebounds_assists',
];

export type NBAPlayerMatchState = 'MATCHED' | 'AMBIGUOUS' | 'UNMATCHED';

export interface NBACandidate {
  sport: 'nba';
  id: string;
  eventId: string;
  gameId: string;
  playerId: number | null;
  playerName: string;
  playerMatch: NBAPlayerMatchState;
  team: string | null;
  teamId?: number | null;
  opponent: string | null;
  market: NBAAnalyzableMarket;
  marketLabel: string;
  historicalSupport: 'full' | 'partial' | 'unsupported';
  line: number;
  side: 'over' | 'under';
  book: string;
  oddsAmerican: number;
  isAlternate: boolean;
  priceTimestamp: string | null;
  priceFreshness: PriceFreshness;
  history: NBAMarketHistory | null;
  projection: SportProjection | null;
  injuryTier: NBAInjuryTier | null;
  injuryEvidence: NBAInjuryEvidence;
  availabilityEvidence?: PlayerAvailability | null;
  nbaPrediction: NBAProjectionResult | null;
  modelFailure?: { code: string; frames: string[] } | null;
  historicalReplay?: true;
    nbaProjectionInput?: NBAProjectionInput | null;
  preparedHistoryUsed?: boolean;
  researchContext: import('../nba/context/types').NBAResearchContext | null;
  intelligenceSnapshot: NBAIntelligenceSnapshot | null;
  researchEvidence?: NBAResearchEvidence;
  outlierDependency: NBAOutlierDependency | null;
  alternateLines: AlternateLineOptimizerResult | null;
  crossBookThreshold: CrossBookThresholdResult | null;
  /** Always UNAVAILABLE today: the NBA engine never records timestamped price snapshots (only
   *  MLB's engine.ts does). Reported honestly rather than inferred from a single price observation. */
  marketMovement: MarketMovementSignal;
  howItLoses: string[];
  /** Real ESPN position (e.g. G/F/C), when the player was confidently matched. Never guessed. */
  position: string | null;
  /** Real ESPN team defensive/pace context for the opponent, from a slate-level cache (one request
   *  per unique team, never per candidate). Null when the player's own team could not be resolved. */
  opponentContext: NBAOpponentContext | null;
  /** Fail-closed Elite analysis; null only when the player isn't confidently matched (no official research). */
  eliteAnalysis: EliteResearchAnalysis | null;
  seasonalResearch?: NBASeasonalResearchEvidence;
  seasonalAnalysis?: EliteResearchAnalysis & { seasonalEvidence: NBASeasonalResearchEvidence };
}

export async function analyzeNBASeasonalCandidate(
  input: Omit<NBASeasonalResearchInput, 'priorLogs'>,
  candidate: EliteCandidateInput,
  loadPrior: (playerId: number, season: number) => Promise<NBASeasonalResearchInput['priorLogs']>,
): Promise<Pick<NBACandidate, 'seasonalResearch' | 'seasonalAnalysis'>> {
  let evidence = buildNBASeasonalResearch({ ...input, priorLogs: [] });
  if (!evidence.blockedReasons.includes('INVALID_TARGET') && evidence.currentGames < 10 && input.targetPhase === 'REGULAR') {
    const priorLogs = await loadPrior(input.playerId, input.targetSeason - 1).catch(() => []);
    evidence = buildNBASeasonalResearch({ ...input, priorLogs });
  }
  if (!evidence.eligibleForResearch) return { seasonalResearch: evidence };
  const observations = evidence.provenance.records.flatMap(record => record.observations);
  const mass = observations.reduce((sum, observation) => sum + observation.weight, 0);
  const hitMass = observations.reduce((sum, observation) => sum + (candidate.line != null
    && (candidate.direction === 'over' ? observation.stat > candidate.line : observation.stat < candidate.line)
    ? observation.weight : 0), 0);
  const { nbaProbabilityOverride: ignoredOverride, ...researchInput } = candidate;
  void ignoredOverride;
  const analysis = analyzePickCandidate({ ...researchInput, sport: 'nba',
    projection: evidence.expectedStat, projectionUncertainty: evidence.statUncertainty,
    sampleSize: Math.min(evidence.currentGames + evidence.priorGames, 40),
    historicalRates: candidate.line != null && mass > 0 ? [100 * hitMass / mass] : [],
  });
  return { seasonalResearch: evidence, seasonalAnalysis: { ...analysis,
    eliteQualified: false, valueQualified: false, researchQualified: false, qualification: 'REJECT',
    trueProbability: null, evPercent: null, modelVersion: evidence.version, validationStatus: evidence.label,
    rejectedReasons: [...analysis.rejectedReasons, `${evidence.version}: research only, UNVALIDATED, not publishable`],
    seasonalEvidence: evidence,
  } };
}

export interface NBAGameCoverage {
  gameId: string;
  eventId: string | null;
  reason?: string;
  state: 'RESEARCHED' | 'INCOMPLETE_RESEARCH' | 'NO_MARKETS' | 'PROVIDER_ERROR' | 'BUDGET_BLOCKED' | 'AUTHORIZATION_REQUIRED' | 'NOT_FETCHED';
}

export interface NBAFinderSummary extends FinderRunSummary {
  streamedCandidateCount?: number;
  /** SHA-256 of length-prefixed canonical UTF-8 candidate JSON, in emission order; not a completion proof. */
  streamedCandidateDigest?: string;
  provisionalAvailability?: boolean;
  researchTiming?: { modelAndPricingMs: number; qualificationMs: number };
  researchReuse?: { sourceRunId: string; sourceManifestHash: string; sourceAnalyzedAt: string };
  marketCoverage?: import('../nba/prediction/v1MarketCoverage').V1MarketCoverageRecord[];
  nbaResearchPreflight?: Awaited<ReturnType<typeof import('../nba/prediction/researchPreflight').preflightNBAResearch>> | null;
  nbaGameCoverage?: NBAGameCoverage[];
  partialCoverage?: boolean;
  researchComplete?: boolean;
  gameCandidates?: import('../nba/prediction/gameLines/recommendations').GameRecommendation[];
  modeledGames?: import('../nba/prediction/gameLines/recommendations').ModeledGameResearch[];
  nbaCandidates: NBACandidate[];
  staleQuoteOmissions?: number;
  playerMatching: { matched: number; ambiguous: number; unmatched: number };
  marketSupport: { full: number; partial: number; unsupported: number };
}

export function mergeModelObservations(logs: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>, snapshot: NBAContextSnapshot | null, playerId: number, teamId: number): NBAObservedGame[] {
  const byGame = new Map<string, NBAObservedGame>(nbaObservedGamesFromLogs(logs).map((row) => [row.log.gameId, row]));
  if (snapshot) {
    for (const row of nbaObservedGamesFromAgent2Snapshot(snapshot, playerId, teamId)) {
      if (row.phase === 'UNKNOWN') continue;
      const previous = byGame.get(row.log.gameId);
      if (previous && (previous.season !== row.season || previous.phase !== row.phase)) continue;
      byGame.set(row.log.gameId, previous ? { ...row, log: { ...previous.log, ...row.log,
        stats: { ...previous.log.stats, ...row.log.stats } } } : row);
    }
  }
  return [...byGame.values()].sort((first, second) => Date.parse(first.log.date) - Date.parse(second.log.date) || first.log.gameId.localeCompare(second.log.gameId));
}

function toSportProjection(result: NBAProjectionResult | null): SportProjection | null {
  if (!result) return null;
  return {
    status: result.expectedStat == null ? 'UNAVAILABLE' : 'OK',
    projection: result.expectedStat,
    uncertainty: result.statUncertainty,
    sampleSize: result.sampleSize,
    reliability: result.reliability,
    reliabilityReasons: result.reasons as SportProjection['reliabilityReasons'],
    method: 'nba_model_v1_rate_minutes_distribution',
    inputs: { modelVersion: result.modelVersion, validationStatus: result.validationStatus, expectedMinutes: result.expectedMinutes,
      minutesUncertainty: result.minutesUncertainty, quoteStatus: result.quoteStatus },
  };
}

/**
 * Resolves a sportsbook player name to one ESPN athlete.
 * Exactly one match = MATCHED. Several plausible matches = AMBIGUOUS (never guessed). None =
 * UNMATCHED. Only MATCHED players carry history/projection into official research.
 */
export async function matchNBAPlayer(
  name: string,
  search: (q: string) => Promise<Array<{ id: number; name: string; position?: string | null }>> = searchNBAPlayers,
): Promise<{ state: NBAPlayerMatchState; playerId: number | null; position: string | null }> {
  const cleaned = name.trim();
  if (cleaned.length < 2) return { state: 'UNMATCHED', playerId: null, position: null };
  let matches: Array<{ id: number; name: string; position?: string | null }>;
  try {
    matches = await search(cleaned);
  } catch {
    return { state: 'UNMATCHED', playerId: null, position: null };
  }
  if (matches.length === 0) return { state: 'UNMATCHED', playerId: null, position: null };
  const exact = matches.filter((m) => m.name.toLowerCase() === cleaned.toLowerCase());
  if (exact.length === 1) return { state: 'MATCHED', playerId: exact[0].id, position: exact[0].position ?? null };
  if (exact.length > 1) return { state: 'AMBIGUOUS', playerId: null, position: null };
  if (matches.length === 1) return { state: 'MATCHED', playerId: matches[0].id, position: matches[0].position ?? null };
  return { state: 'AMBIGUOUS', playerId: null, position: null };
}

/**
 * Real NBA Finder run: schedule -> odds event match -> cached props -> normalization -> player
 * matching -> ESPN game-log history/injury status -> rate x minutes projection -> probability ->
 * Elite analysis.
 *
 * Cost behaviour is identical to MLB/NFL: every sportsbook read goes through the shared odds
 * client, so the persistent cache, freshness states, reserve guard and paid-refresh authorization
 * all apply. With ODDS_ALLOW_PAID_REFRESH=false this can only serve cached data and spends 0 credits.
 */
export async function runNBAFinderDeepSearch(
  slateDate: string = todaySlateDate(),
  options: FinderValidationOptions & NBAReceiptFinderOptions & { gameLines?: boolean; gameLinesOnly?: boolean; researchMarkets?: string[] } = {},
): Promise<NBAFinderSummary> {
  if (options.streamFreshCandidates) {
    const receipt = options.receiptProps;
    const eventId = Array.isArray(receipt?.events) && receipt.events.length === 1 ? receipt.events[0]?.id : null;
    if (options.strictPreparedEvidence !== true || !options.preparedPublicEvidence || options.archivedPublicEvidence
      || options.archivedPlayer !== undefined || options.streamArchivedCandidates || options.historicalReplay || options.historicalGameLogs
      || options.preflight || options.gameLines || options.gameLinesOnly
      || !Array.isArray(options.validationGameIds) || options.validationGameIds.length !== 1
      || typeof options.validationGameIds[0] !== 'string' || !options.validationGameIds[0].trim()
      || !receipt || receipt.sourceOrigin !== 'LOCALLY_SUPPLIED_RECEIPT' || typeof eventId !== 'string' || !eventId.trim()
      || !receipt.propsByEventId || Object.keys(receipt.propsByEventId).length !== 1
      || !Array.isArray(receipt.propsByEventId[eventId])
      || receipt.propsByEventId[eventId].some(prop => prop.eventId !== eventId)
      || !options.finderProgress || typeof options.finderProgress.find !== 'function'
      || typeof options.finderProgress.flush !== 'function' || typeof options.onStrictCandidate !== 'function'
      || options.onStrictCandidate !== options.finderProgress.append) {
      throw new Error('NBA_FRESH_STREAM_SCOPE_INVALID');
    }
  }
  if (options.historicalGameLogs && !options.historicalReplay) throw new Error('NBA_HISTORICAL_INPUT_REQUIRED');
  if (options.archivedPublicEvidence && (!options.strictPreparedEvidence || options.historicalReplay || options.preparedPublicEvidence)) {
    throw new Error('NBA_STRICT_PREPARED_INPUT_REQUIRED');
  }
  if (options.archivedPlayer !== undefined && (!options.archivedPublicEvidence || typeof options.archivedPlayer !== 'string'
    || !options.archivedPlayer.trim() || options.archivedPlayer.length > 200)) throw new Error('NBA_ARCHIVED_PLAYER_INVALID');
  if (options.streamArchivedCandidates && (!options.archivedPublicEvidence || !options.archivedPlayer
    || !options.onStrictCandidate || options.validationGameIds?.length !== 1 || options.receiptProps?.events.length !== 1
    || options.finderProgress || options.evidenceRefreshReuse)) throw new Error('NBA_ARCHIVED_PLAYER_INVALID');
  if (options.onStrictCandidate && !options.strictPreparedEvidence) throw new Error('NBA_STRICT_PREPARED_INPUT_REQUIRED');
  if (options.finderProgress || options.evidenceRefreshReuse) {
    const gameId = options.validationGameIds?.length === 1 ? options.validationGameIds[0] : null;
    const eventId = options.receiptProps?.events.length === 1 ? options.receiptProps.events[0].id : null;
    if (!options.strictPreparedEvidence || !options.preparedPublicEvidence || options.archivedPublicEvidence || !gameId || !eventId) {
      throw new Error('NBA_FINDER_PROGRESS_SCOPE_INVALID');
    }
    const evidenceKey = createHash('sha256').update(serializeNBAStrictPublicEvidence(options.preparedPublicEvidence, slateDate)).digest('hex');
    if (options.finderProgress && !isV1FinderProgressBound(options.finderProgress, evidenceKey, gameId, eventId)
      || options.evidenceRefreshReuse && !isNBAEvidenceRefreshReuseBound(options.evidenceRefreshReuse, evidenceKey, gameId, eventId)) {
      throw new Error('NBA_FINDER_PROGRESS_SCOPE_INVALID');
    }
  }
  if (options.historicalReplay) {
    if (!options.receiptProps || options.receiptProps.sourceOrigin !== 'LOCALLY_SUPPLIED_RECEIPT'
      || options.gameLines || options.gameLinesOnly || options.strictPreparedEvidence) throw new Error('NBA_HISTORICAL_INPUT_REQUIRED');
    return withCachedOddsOnly(() => runNBAFinderDeepSearchInternal(slateDate, options));
  }
  if (options.strictPreparedEvidence) {
    if (Boolean(options.preparedPublicEvidence) === Boolean(options.archivedPublicEvidence) || !options.receiptProps) {
      throw new Error('NBA_STRICT_PREPARED_INPUT_REQUIRED');
    }
    const isGameLineMarket = (market: string) => /^(?:alternate_)?(?:h2h|moneyline|spreads?|totals?|team_totals?)(?:_|$)/i.test(market);
    if (options.gameLines || options.gameLinesOnly || options.preparedHistories
      || options.researchMarkets?.some(isGameLineMarket)
      || Object.values(options.receiptProps.propsByEventId).some(props => props.some(prop =>
        isGameLineMarket(prop.sourceMarketKey ?? prop.marketKey)))) throw new Error('NBA_STRICT_PREPARED_INPUT_UNSUPPORTED');
    if (options.archivedPublicEvidence) readNBAArchivedPublicEvidence(options.archivedPublicEvidence, slateDate);
    else readNBAStrictPublicEvidence(options.preparedPublicEvidence!, slateDate);
    if (options.receiptProps.sourceOrigin !== 'LOCALLY_SUPPLIED_RECEIPT') throw new Error('NBA_RECEIPT_SOURCE_UNVERIFIED');
    return withCachedOddsOnly(() => runNBAFinderDeepSearchInternal(slateDate, options));
  }
  return runNBAFinderDeepSearchInternal(slateDate, options);
}

async function runNBAFinderDeepSearchInternal(
  slateDate: string,
  options: FinderValidationOptions & NBAReceiptFinderOptions & { gameLines?: boolean; gameLinesOnly?: boolean; researchMarkets?: string[] },
): Promise<NBAFinderSummary> {
  const archived = options.archivedPublicEvidence;
  const researchNow = () => archived ? nbaArchivedEvidenceAsOf(archived) : Date.now();
  const readStrict = () => archived ? readNBAArchivedPublicEvidence(archived, slateDate)
    : readNBAStrictPublicEvidence(options.preparedPublicEvidence!, slateDate);
  const availability = (input: Parameters<typeof preparedPlayerAvailability>[2]) => archived
    ? archivedPlayerAvailability(archived, slateDate, input)
    : preparedPlayerAvailability(options.preparedPublicEvidence!, slateDate, input);
  if (options.strictPreparedEvidence) beginOddsSpendTracking();
  else await beginOddsSpendTrackingAsync();
  const contextProvider = options.strictPreparedEvidence || options.historicalReplay ? null : createNBAContextProvider({ maxRequests: 100, maxGamesPerTeam: 15 });
  const contextSnapshotCache = new Map<string, Promise<NBAContextSnapshot>>();
  const contextBundleCache = new Map<string, Promise<{ context: import('../nba/context/types').NBAResearchContext; intelligence: NBAIntelligenceSnapshot } | null>>();
  let scheduleFailed = false;
  let modelAndPricingMs = 0;
  let qualificationMs = 0;
  const preparedPublic = options.strictPreparedEvidence ? readStrict() : options.preparedPublicEvidence
    ? readNBAPublicEvidence(options.preparedPublicEvidence, slateDate) : null;
  let scheduleStatuses = new Map<string, NBAScheduleStatus>();
  const scheduled = preparedPublic?.schedule ?? await getNBASchedule(slateDate, undefined, statuses => { scheduleStatuses = statuses; })
    .catch(() => { scheduleFailed = true; return []; });
  if (preparedPublic && !archived && !options.historicalReplay) {
    scheduleStatuses = readNBAPreparedGameStatuses(options.preparedPublicEvidence!, slateDate);
  }
  const scopedFuture = scheduled.filter(game => {
    const status = scheduleStatuses.get(game.id);
    return !game.completed && status !== 'NOT_SCHEDULED' && status !== 'IN_PROGRESS'
      && (!Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) > researchNow())
      && !options.excludedGameIds?.includes(game.id)
      && (options.validationGameIds == null || options.validationGameIds.includes(game.id));
  });
  const unknownStatus = options.historicalReplay || archived ? [] : scopedFuture.filter(game =>
    (scheduleStatuses.get(game.id) ?? 'UNKNOWN') === 'UNKNOWN' || !Number.isFinite(Date.parse(game.gameTime)));
  const bettable = scheduled.filter((game) => (options.historicalReplay || !game.completed)
    && (options.historicalReplay || Date.parse(game.gameTime) > researchNow())
    && (options.historicalReplay || archived || scheduleStatuses.get(game.id) === 'SCHEDULED')
    && !options.excludedGameIds?.includes(game.id)
    && (options.validationGameIds == null || options.validationGameIds.includes(game.id)));
  const oddsSportKeys = [...new Set(bettable.map(game => game.phase === 'PRESEASON' ? 'basketball_nba_preseason' : NBA_ODDS_SPORT_KEY))];
  const eventSportKeys = new Map<string, string>();
  const refreshFailures = new Map<string, string>();
  const slateComplete = scheduled.length > 0 && bettable.length === 0 && unknownStatus.length === 0;
  const unknownCoverage: NBAGameCoverage[] = unknownStatus.map(game => ({
    gameId: game.id, eventId: null, state: 'NOT_FETCHED',
    reason: Number.isFinite(Date.parse(game.gameTime))
      ? 'Official game status could not be verified; no sportsbook data was requested.'
      : 'Official game start time could not be verified; no sportsbook data was requested.',
  }));

  const receiptMode = options.receiptProps != null;
  if (receiptMode) {
    if (options.receiptProps?.sourceOrigin !== 'LOCALLY_SUPPLIED_RECEIPT') throw new Error('NBA_RECEIPT_SOURCE_UNVERIFIED');
  }
  const oddsEvents: Awaited<ReturnType<typeof getOddsEventsForSport>> = [];
  let budgetLimited = false;
  let blockReason: 'RESERVE' | 'NOT_AUTHORIZED' | 'VALIDATION_CREDIT_CAP' | null = null;
  if (!receiptMode) {
  try {
    for (const sportKey of oddsSportKeys) {
      const events = await getOddsEventsForSport(sportKey);
      for (const event of events) eventSportKeys.set(event.id, sportKey);
      oddsEvents.push(...events);
    }
  } catch (error) {
    if (error instanceof OddsBudgetGuardError) { budgetLimited = true; blockReason = 'RESERVE'; }
    else if (error instanceof OddsRefreshNotAuthorizedError) { budgetLimited = true; blockReason = 'NOT_AUTHORIZED'; }
    else if (!options.gameLines && !options.gameLinesOnly) throw error;
  }
  }
  if (receiptMode) {
    for (const event of options.receiptProps!.events) {
      oddsEvents.push(event);
      eventSportKeys.set(event.id, NBA_ODDS_SPORT_KEY);
    }
  }

  const selectable = bettable
    .map((game) => ({ game, event: findNBAOddsEvent(
      game.homeTeam.displayName.replace(/^LA /, 'Los Angeles '),
      game.awayTeam.displayName.replace(/^LA /, 'Los Angeles '),
      // Sportsbooks list actual tipoff, typically minutes after the scheduled start.
      oddsEvents.filter(event => Math.abs(Date.parse(event.commenceTime) - Date.parse(game.gameTime)) <= 15 * 60000),
    ) }))
    .filter((entry): entry is { game: (typeof bettable)[number]; event: NonNullable<ReturnType<typeof findNBAOddsEvent>> } => entry.event != null);
  const games = options.validationMaxGames != null && options.validationMaxGames > 0
    ? selectable.slice(0, options.validationMaxGames)
    : selectable;

  const officialTargets: OfficialInjuryTarget[] = games.flatMap(({ game }) => {
    const matchup = officialInjuryMatchup(game.awayTeam.displayName, game.homeTeam.displayName);
    return matchup ? [{ gameId: game.id, slateDate, tipoff: game.gameTime, matchup,
      teams: [{ teamId: game.awayTeam.id, reportName: game.awayTeam.displayName },
        { teamId: game.homeTeam.id, reportName: game.homeTeam.displayName }] }] : [];
  });

  if (options.preflight && receiptMode) {
    const preflight: ValidationPreflight = {
      eligibleGames: bettable.length,
      matchedEvents: selectable.length,
      selectedValidationGames: games.length,
      cacheHits: games.length,
      cacheMisses: 0,
      estimatedPaidSubRequests: 0,
      estimatedCreditCostLow: 0,
      estimatedCreditCostExpected: 0,
      estimatedCreditCostHigh: 0,
      paidRefreshAuthorized: false,
      games: games.map((entry) => ({
        gameId: entry.game.id,
        matchup: `${entry.game.awayTeam.displayName} @ ${entry.game.homeTeam.displayName}`,
        gameTime: entry.game.gameTime ?? null,
        status: entry.game.completed ? 'Final' : 'Scheduled',
        eventId: entry.event.id,
        marketsCacheState: 'RECEIPT_SUPPLIED',
        selected: true,
      })),
    };
    return {
      results: [], nbaCandidates: [], playerMatching: { matched: 0, ambiguous: 0, unmatched: 0 }, marketSupport: { full: 0, partial: 0, unsupported: 0 },
      gamesAnalyzed: 0, gamesEligible: bettable.length, gamesScheduled: scheduled.length, slateComplete,
      propsAnalyzed: 0, eventsMatched: selectable.length, rawPropsTotal: 0, booksAnalyzed: 0,
      analyzedAt: new Date().toISOString(), slateDate, credits: options.strictPreparedEvidence ? null : getLastOddsCreditInfo(),
      fromCache: false, cacheAgeMs: null, budgetLimited: false, blockReason: null, oddsSpend: getActiveOddsSpendTracker(),
      validationPreflight: preflight, nbaGameCoverage: unknownCoverage, partialCoverage: scheduleFailed || unknownCoverage.length > 0,
    };
  }

  if (options.preflight) {
    const needsPaid = (await Promise.all(games.map(async (entry) => ({ entry, state: await inspectEventPlayerPropsCacheState(entry.event.id, eventSportKeys.get(entry.event.id) ?? NBA_ODDS_SPORT_KEY) }))))
      .filter(({ state }) => state.props !== 'CACHE_FRESH')
      .map(({ entry }) => entry);
    const preflight: ValidationPreflight = {
      eligibleGames: bettable.length,
      matchedEvents: selectable.length,
      selectedValidationGames: games.length,
      cacheHits: games.length - needsPaid.length,
      cacheMisses: needsPaid.length,
      estimatedPaidSubRequests: needsPaid.length * 2,
      estimatedCreditCostLow: needsPaid.length * VALIDATION_COST_PER_EVENT.low,
      estimatedCreditCostExpected: needsPaid.length * VALIDATION_COST_PER_EVENT.expected,
      estimatedCreditCostHigh: needsPaid.length * VALIDATION_COST_PER_EVENT.high,
      paidRefreshAuthorized: isPaidRefreshAllowed(),
      games: await Promise.all(games.map(async (entry) => ({
        gameId: entry.game.id,
        matchup: `${entry.game.awayTeam.displayName} @ ${entry.game.homeTeam.displayName}`,
        gameTime: entry.game.gameTime ?? null,
        status: entry.game.completed ? 'Final' : 'Scheduled',
        eventId: entry.event.id,
        marketsCacheState: (await inspectEventPlayerPropsCacheState(entry.event.id, eventSportKeys.get(entry.event.id) ?? NBA_ODDS_SPORT_KEY)).props,
        selected: true,
      }))),
    };
    return {
      results: [], nbaCandidates: [], playerMatching: { matched: 0, ambiguous: 0, unmatched: 0 }, marketSupport: { full: 0, partial: 0, unsupported: 0 },
      gamesAnalyzed: 0, gamesEligible: bettable.length, gamesScheduled: scheduled.length, slateComplete,
      propsAnalyzed: 0, eventsMatched: selectable.length, rawPropsTotal: 0, booksAnalyzed: 0,
      analyzedAt: new Date().toISOString(), slateDate, credits: getLastOddsCreditInfo(),
      fromCache: true, cacheAgeMs: null, budgetLimited: false, blockReason: null, oddsSpend: getActiveOddsSpendTracker(),
      validationPreflight: preflight, nbaGameCoverage: unknownCoverage, partialCoverage: scheduleFailed || unknownCoverage.length > 0,
    };
  }

  const { NBA_VERIFIED_RESEARCH_MARKETS } = await import('../nba/prediction/researchReceipt');
  const { preflightNBAResearch } = await import('../nba/prediction/researchPreflight');
  const { getRemainingOddsSearchCredits } = await import('../odds/client');
  const researchPreflight = options.gameLines || options.gameLinesOnly ? await preflightNBAResearch(
    games.map(({ event }) => event), options.researchMarkets ?? NBA_VERIFIED_RESEARCH_MARKETS,
    getRemainingOddsSearchCredits(), isPaidRefreshAllowed('nba')) : null;
  if (!receiptMode && (options.gameLines || options.gameLinesOnly) && isAutomaticOddsRefreshEnabled('nba') && isPaidRefreshAllowed('nba')
    && researchPreflight?.games.some(game => game.allowed && game.refreshMarkets.length > 0)) {
    // The free balance observation also writes ledger state. Block before it.
    assertV1AcquisitionConsistencyProven();
    if (games.some(({ game }) => game.phase === 'REGULAR')) {
      try {
        await refreshOddsProviderBalance('basketball_nba');
      } catch {
        // Cached verified quotes remain usable; paid reservations still fail closed on unknown quota.
      }
    }
    for (const { game, event } of games) {
      if (game.phase !== 'REGULAR' || eventSportKeys.get(event.id) !== NBA_ODDS_SPORT_KEY) continue;
      if (!options.historicalReplay && Math.min(Date.parse(game.gameTime), Date.parse(event.commenceTime)) <= researchNow()) {
        refreshFailures.set(game.id, 'Game started before acquisition; no refresh was performed.');
        continue;
      }
      const planned = researchPreflight?.games.find(entry => entry.eventId === event.id);
      if (planned && !planned.allowed) {
        refreshFailures.set(game.id, planned.status === 'BUDGET_BLOCKED'
          ? 'SEARCH_BUDGET: selected markets not acquired for this game.' : planned.reason ?? 'Invalid NBA event; selected markets were not acquired.');
        if (planned.status === 'BUDGET_BLOCKED') budgetLimited = true;
        continue;
      }
      try {
        const { acquireNBAResearchReceipt } = await import('../nba/prediction/researchAcquisition');
        await acquireNBAResearchReceipt(event, options.researchMarkets ?? NBA_VERIFIED_RESEARCH_MARKETS, async () => {
          if (!await verifyNBAUpcomingGame(slateDate, game) || Date.parse(event.commenceTime) <= Date.now()) {
            throw new OddsRefreshNotAuthorizedError('NBA schedule or game status changed; stop with no quote request.');
          }
        });
      } catch (error) {
        const cause = error instanceof Error ? error.cause : null;
        refreshFailures.set(game.id, cause && typeof cause === 'object' && 'reason' in cause
          ? String(cause.reason) : error instanceof Error ? error.message : 'Provider refresh failed.');
        if (error instanceof OddsBudgetGuardError) { budgetLimited = true; blockReason = 'RESERVE'; }
        else if (error instanceof OddsRefreshNotAuthorizedError) { blockReason ??= 'NOT_AUTHORIZED'; }
      }
    }
  }
  if (researchPreflight) {
    const { loadNBAResearchReceipt, nbaResearchMarketCoverage } = await import('../nba/prediction/researchReceipt');
    for (const planned of researchPreflight.games) {
      const binding = games.find(entry => entry.event.id === planned.eventId);
      if (!binding) continue;
      const receipt = await loadNBAResearchReceipt(planned.eventId);
      planned.markets = nbaResearchMarketCoverage(receipt, { id: planned.eventId, tipoff: binding.event.commenceTime,
        homeTeam: binding.event.homeTeam, awayTeam: binding.event.awayTeam }, options.researchMarkets ?? NBA_VERIFIED_RESEARCH_MARKETS);
      const error = refreshFailures.get(binding.game.id);
      Object.assign(planned, { reason: error ?? (planned.markets.some(market => market.needsRefresh)
        ? 'Selected quotes are missing or stale; refresh was unavailable or not authorized.' : null),
        completed: !error && planned.markets.every(market => !market.needsRefresh && market.state !== 'NOT_POSTED') });
    }
  }
  const matchedEventByGameId = new Map(selectable.map(({ game, event }) => [game.id, event]));
  const gameResearch = (options.gameLines || options.gameLinesOnly)
    && (!options.researchMarkets || options.researchMarkets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)))
    ? await researchNBAGameLines(bettable.filter(game => {
      if (options.historicalReplay) return true;
      const event = matchedEventByGameId.get(game.id);
      return Date.parse(game.gameTime) > researchNow()
        && (!event || Date.parse(event.commenceTime) > researchNow());
    }), oddsEvents) : null;
  if (options.gameLinesOnly) {
    const coverage: NBAGameCoverage[] = [...bettable.map(game => {
      const event = matchedEventByGameId.get(game.id);
      const model = gameResearch?.modeledGames.find(row => row.gameId === game.id);
      const plan = researchPreflight?.games.find(row => row.eventId === event?.id);
      const started = !options.historicalReplay && (Date.parse(game.gameTime) <= researchNow()
        || event != null && Date.parse(event.commenceTime) <= researchNow());
      const reason = started ? 'Game started before game-line research was completed.'
        : refreshFailures.get(game.id) ?? (!event ? 'No matching sportsbook event was found.'
          : !model ? 'Game-line research did not complete.'
            : model.status === 'RESEARCH_UNAVAILABLE' ? model.reason
              : !plan || plan.markets.some(market => market.needsRefresh || market.state === 'NOT_POSTED')
                ? 'Selected markets lack current verified quotes.' : undefined);
      const state: NBAGameCoverage['state'] = !reason ? 'RESEARCHED' : started ? 'NOT_FETCHED'
        : plan?.status === 'AUTHORIZATION_REQUIRED' || /NOT_AUTHORIZED|authorization|not authorized/i.test(reason) ? 'AUTHORIZATION_REQUIRED'
          : plan?.status === 'BUDGET_BLOCKED' || /SEARCH_BUDGET|DAILY_CAP|RESERVE|RATE_LIMIT|ceiling/i.test(reason)
            ? 'BUDGET_BLOCKED' : 'NOT_FETCHED';
      return { gameId: game.id, eventId: event?.id ?? null,
        state, ...(reason ? { reason } : {}) };
    }), ...unknownCoverage];
    const researchComplete = !scheduleFailed && coverage.every(game => game.state === 'RESEARCHED');
    return {
      nbaResearchPreflight: researchPreflight, nbaGameCoverage: coverage,
      partialCoverage: !researchComplete, researchComplete,
      results: [], nbaCandidates: [], gameCandidates: gameResearch?.recommendations ?? [], modeledGames: gameResearch?.modeledGames ?? [],
      playerMatching: { matched: 0, ambiguous: 0, unmatched: 0 }, marketSupport: { full: 0, partial: 0, unsupported: 0 },
      gamesAnalyzed: coverage.filter(game => game.state === 'RESEARCHED').length,
      gamesEligible: bettable.length, gamesScheduled: scheduled.length, slateComplete,
      propsAnalyzed: 0, eventsMatched: selectable.length, rawPropsTotal: 0, booksAnalyzed: 0,
      analyzedAt: new Date().toISOString(), slateDate, credits: getLastOddsCreditInfo(), fromCache: true, cacheAgeMs: null,
      budgetLimited, blockReason, oddsSpend: getActiveOddsSpendTracker(),
    };
  }

  const officialInjuries = preparedPublic?.injuries ?? await loadFinderOfficialInjuries(slateDate, officialTargets).catch(() => new Map());

  const candidates: NBACandidate[] = [];
  const streamingCandidates = options.streamArchivedCandidates === true || options.streamFreshCandidates === true;
  const freshStreamDigest = options.streamFreshCandidates ? createHash('sha256') : null;
  let strictQuoteDeadline = Infinity;
  const requireCurrentQuoteSelection = () => {
    if (options.streamFreshCandidates && researchNow() > strictQuoteDeadline) throw new Error('V1_FINDER_YIELD');
  };
  const streamedPlayers = new Map<string, Pick<NBACandidate, 'gameId' | 'teamId' | 'playerId'>>();
  let streamedCount = 0;
  let streamedIncomplete = 0;
  const streamedMatching = { matched: 0, ambiguous: 0, unmatched: 0 };
  const streamedSupport = { full: 0, partial: 0, unsupported: 0 };
  async function emitCandidate(candidate: NBACandidate) {
    requireCurrentQuoteSelection();
    if (freshStreamDigest) updateFinderCandidateDigest(freshStreamDigest, candidate);
    if (streamingCandidates) {
      streamedCount += 1;
      if (candidate.playerMatch !== 'MATCHED' || !candidate.history?.supported || candidate.eliteAnalysis == null) streamedIncomplete += 1;
      if (candidate.playerMatch === 'MATCHED') streamedMatching.matched += 1;
      else if (candidate.playerMatch === 'AMBIGUOUS') streamedMatching.ambiguous += 1;
      else if (candidate.playerMatch === 'UNMATCHED') streamedMatching.unmatched += 1;
      if (candidate.historicalSupport === 'full') streamedSupport.full += 1;
      else if (candidate.historicalSupport === 'partial') streamedSupport.partial += 1;
      if (candidate.playerId != null && candidate.teamId != null) {
        streamedPlayers.set(`${candidate.gameId}:${candidate.teamId}:${candidate.playerId}`,
          { gameId: candidate.gameId, teamId: candidate.teamId, playerId: candidate.playerId });
      }
    } else candidates.push(candidate);
    if (options.onStrictCandidate) await options.onStrictCandidate(candidate);
  }
  const booksSeen = new Set<string>();
  const matchCache = new Map<string, NBAEventPlayerResolution>();
  const rosterCache = new Map<string, ReturnType<typeof getNBATeamRoster>>();
  const profileCache = new Map<number, ReturnType<typeof getNBAPlayer>>();
  const identityDependencies = {
    roster: (teamId: string, team?: Parameters<typeof getNBATeamRoster>[1]) => {
      if (options.strictPreparedEvidence && !preparedPublic?.rosters.has(teamId)) throw new Error('NBA_PREPARED_ROSTER_MISSING');
      if (!rosterCache.has(teamId)) rosterCache.set(teamId, preparedPublic
        ? Promise.resolve(preparedPublic.rosters.get(teamId) ?? []) : getNBATeamRoster(teamId, team));
      return rosterCache.get(teamId)!;
    },
    profile: (playerId: number | string) => {
      const id = Number(playerId);
      if (!profileCache.has(id)) profileCache.set(id, preparedPublic
        ? preparedPublic.profiles.has(id) ? Promise.resolve(preparedPublic.profiles.get(id)!) : Promise.reject(new Error('NBA_PREPARED_PROFILE_MISSING'))
        : getNBAPlayer(id));
      return profileCache.get(id)!;
    },
  };
  const logCache = new Map<string, Awaited<ReturnType<typeof getNBAPlayerGameLogs>>>();
  const preparedHistoryKeys = new Set<string>();
  const seasonalLogCache = new Map<string, Promise<Awaited<ReturnType<typeof getNBAPlayerGameLogs>>>>();
  const loadSeasonalLogs = (playerId: number, season: number) => {
    const key = `${playerId}:${season}`;
    if (!seasonalLogCache.has(key)) seasonalLogCache.set(key, options.strictPreparedEvidence || options.historicalReplay
      ? Promise.resolve([]) : getNBAPlayerGameLogs(playerId, season).catch(() => []));
    return seasonalLogCache.get(key)!;
  };
  // Player-team resolution, cached once per player, never once per candidate — needed only to
  // determine which of the game's two teams is the real opponent.
  const playerTeamCache = new Map<number, number | null>();
  // Slate-level opponent-context cache: ONE real ESPN request per unique team across the whole
  // run, reused for every candidate facing that team (never one request per candidate).
  const opponentContextCache = options.strictPreparedEvidence || options.historicalReplay ? new Map<number, NBAOpponentContext>()
    : await buildNBAOpponentContextCache(games.flatMap(({ game }) => [game.homeTeam.id, game.awayTeam.id]));
  let rawPropsTotal = 0;
  let propsAnalyzed = 0;
  let eventsMatched = 0;
  let sawNetworkCall = false;
  let gamesSkippedByCreditCap = 0;
  let estimatedNextGameCostReported: number | undefined;
  let creditsRemainingInValidationBudgetReported: number | undefined;
  const nbaGameCoverage: NBAGameCoverage[] = bettable.map(game => {
    const event = matchedEventByGameId.get(game.id);
    return { gameId: game.id, eventId: event?.id ?? null,
      state: event && budgetLimited ? 'BUDGET_BLOCKED' : 'NOT_FETCHED',
      ...(!event ? { reason: 'No unique matching sportsbook event was available for this scheduled game; no sportsbook request was made.' } : {}) };
  });
  nbaGameCoverage.push(...unknownCoverage);

  for (const { game, event } of games) {
    if (options.strictPreparedEvidence) readStrict();
    const coverage = nbaGameCoverage.find((entry) => entry.gameId === game.id)!;
    if (!options.historicalReplay && Math.min(Date.parse(game.gameTime), Date.parse(event.commenceTime)) <= researchNow()) {
      coverage.reason = 'Game started before research; no sportsbook data was requested.';
      continue;
    }
    // TRUE hard ceiling, computed BEFORE any paid work starts for this game.
    if (options.validationMaxCredits != null) {
      const spent = getActiveOddsSpendTracker()?.creditsSpent ?? 0;
      const estimatedNextGameCost = VALIDATION_COST_PER_EVENT.high;
      if (!canAffordNextValidationGame(spent, options.validationMaxCredits, estimatedNextGameCost)) {
        budgetLimited = true;
        blockReason = 'VALIDATION_CREDIT_CAP';
        estimatedNextGameCostReported = estimatedNextGameCost;
        creditsRemainingInValidationBudgetReported = options.validationMaxCredits - spent;
        gamesSkippedByCreditCap += 1;
        coverage.state = 'BUDGET_BLOCKED';
        continue;
      }
    }
    let props;
    try {
      const sportKey = eventSportKeys.get(event.id) ?? NBA_ODDS_SPORT_KEY;
      props = receiptMode
        ? (options.receiptProps?.propsByEventId[event.id] ?? [])
        : options.gameLines && sportKey === NBA_ODDS_SPORT_KEY ? await loadCachedNBAPlayerProps(event.id, event.commenceTime)
          : options.gameLines ? [] : await getDiscoveredEventPlayerProps(event.id, undefined, sportKey, NBA_FALLBACK_MARKETS, async () => {
            if (!await verifyNBAUpcomingGame(slateDate, game) || Date.parse(event.commenceTime) <= Date.now()) {
              throw new Error('NBA_GAME_NO_LONGER_ELIGIBLE');
            }
          });
      if (options.researchMarkets) props = props.filter(prop => prop.sourceMarketKey != null && options.researchMarkets!.includes(prop.sourceMarketKey));
          if (options.strictPreparedEvidence) props = props.map(prop => ({ ...prop }));
      if (!options.strictPreparedEvidence && getLastOddsCreditInfo()?.source === 'network') sawNetworkCall = true;
    } catch (error) {
      if (error instanceof OddsBudgetGuardError) { budgetLimited = true; blockReason = 'RESERVE'; }
      else if (error instanceof OddsRefreshNotAuthorizedError) { blockReason ??= 'NOT_AUTHORIZED'; }
      coverage.state = error instanceof OddsRefreshNotAuthorizedError ? 'AUTHORIZATION_REQUIRED'
        : error instanceof OddsBudgetGuardError ? 'BUDGET_BLOCKED' : 'PROVIDER_ERROR';
      if (error instanceof Error && error.message === 'NBA_GAME_NO_LONGER_ELIGIBLE') {
        coverage.reason = 'Official NBA game status or start time changed; no further sportsbook requests were made.';
      }
      continue;
    }
    eventsMatched += 1;
    rawPropsTotal += props.length;
    if (!props.length && options.gameLines && !(await hasCachedNBAEventOdds(event.id).catch(() => false))) {
      const planned = researchPreflight?.games.find(entry => entry.eventId === event.id);
      coverage.state = planned?.status === 'AUTHORIZATION_REQUIRED' ? 'AUTHORIZATION_REQUIRED' : coverage.state;
      coverage.reason = planned?.status === 'AUTHORIZATION_REQUIRED'
        ? 'No current cached quotes; paid refresh requires separate server authorization and approval.'
        : 'No sportsbook quotes have been retrieved for this game; refresh was not performed.';
      continue;
    }

    // Collapse identical player-market-line rows across sportsbooks. The full
    // prop list remains available to alternate-line and cross-book analysis,
    // while projection and eligibility are calculated once per side. Prefer
    // valid, current prices before comparing odds; an expired or malformed
    // price must not hide a usable quote from another book.
    if (options.streamFreshCandidates) {
      for (const prop of props) {
        const updatedAt = Date.parse(prop.lastUpdate ?? '');
        if (!Number.isFinite(updatedAt)) throw new Error('NBA_FRESH_STREAM_SCOPE_INVALID');
        const ttl = (prop.sourceMarketKey ?? prop.marketKey).endsWith('_q1') ? 120000 : 300000;
        strictQuoteDeadline = Math.min(strictQuoteDeadline, updatedAt + ttl);
      }
      requireCurrentQuoteSelection();
    }
    const candidateProps: typeof props = [];
    const propGroups = new Map<string, (typeof props)[number][]>();
    for (const prop of props) {
      const groupKey = JSON.stringify([prop.player, prop.sourceMarketKey ?? prop.marketKey, prop.line,
        prop.isAlternate ?? false]);
      const group = propGroups.get(groupKey);
      if (group) group.push(prop);
      else propGroups.set(groupKey, [prop]);
    }
    const sideSelections = new Map<string, { odds: number; quote: (typeof props)[number] }>();
    for (const [groupKey, group] of propGroups) {
      for (const side of ['over', 'under'] as const) {
        let best: (typeof props)[number] | null = null;
        let bestRank = -1;
        for (const prop of group) {
          const odds = side === 'over' ? prop.overOdds : prop.underOdds;
          if (odds == null) continue;
          const valid = Number.isSafeInteger(odds) && Math.abs(odds) >= 100;
          const freshness = classifyPriceFreshness(prop.lastUpdate ?? null);
          const current = !options.historicalReplay && options.archivedPlayer === undefined
            && (freshness === 'LIVE' || freshness === 'FRESH');
          const rank = valid ? 2 + Number(current) : 0;
          if (!best || rank > bestRank || rank === bestRank && odds > (side === 'over' ? best.overOdds! : best.underOdds!)) {
            best = prop;
            bestRank = rank;
          }
        }
        if (best) {
          const odds = side === 'over' ? best.overOdds! : best.underOdds!;
          sideSelections.set(`${groupKey}:${side}`, { odds, quote: best });
        }
      }
      // This row supplies contract identity only. Never synthesize a paired
      // quote from two books: each side retains its original complete row.
      candidateProps.push(group[0]);
    }

    const previousPropsAnalyzed = propsAnalyzed;
    const previousCandidates = candidates.length;
    const previousStreamedIncomplete = streamedIncomplete;
    const seen = new Set<string>();
    const alternateCache = new Map<string, AlternateLineOptimizerResult>();
    const thresholdCache = new Map<string, CrossBookThresholdResult>();
    for (const prop of candidateProps) {
      if (options.archivedPlayer !== undefined && prop.player !== options.archivedPlayer) continue;
      const meta = getNBAMarketMetadata(prop.sourceMarketKey ?? prop.marketKey);
      // Unsupported markets fail closed — never turned into fake zero-history candidates.
      if (!meta || meta.historicalSupport === 'unsupported') continue;

      const groupKey = JSON.stringify([prop.player, prop.sourceMarketKey ?? prop.marketKey, prop.line,
        prop.isAlternate ?? false]);
      for (const side of ['over', 'under'] as const) {
        requireCurrentQuoteSelection();
        const selection = sideSelections.get(`${groupKey}:${side}`);
        if (!selection) continue;
        const { odds, quote: selectedQuote } = selection;
        const sportsbookKey = selectedQuote.sportsbookKey;
        const sportsbookName = selectedQuote.sportsbookName;
        const priceTimestamp = selectedQuote.lastUpdate ?? null;
        const oppositeOdds = side === 'over' ? selectedQuote.underOdds : selectedQuote.overOdds;
        const oppositeQuote: NBAProjectionInput['oppositeQuote'] = oppositeOdds == null ? null : {
          market: meta.canonicalMarketKey, line: prop.line, direction: side === 'over' ? 'under' : 'over',
          americanOdds: oppositeOdds, sportsbook: sportsbookName, quoteTimestamp: priceTimestamp ?? '',
        };
        const key = JSON.stringify([prop.player, meta.canonicalMarketKey, prop.line, side]);
        if (seen.has(key)) continue;
        seen.add(key);
        propsAnalyzed += 1;
        if (options.strictPreparedEvidence && propsAnalyzed % 8 === 0) {
          await new Promise<void>(resolve => setImmediate(resolve));
        }
        for (const groupProp of propGroups.get(groupKey) ?? []) booksSeen.add(groupProp.sportsbookKey);

        const candidateId = `${event.id}|${prop.player}|${meta.canonicalMarketKey}|${prop.line}|${side}|${sportsbookKey}`;
        const previous = options.finderProgress ? await options.finderProgress.find(candidateId) : null;
        if (previous && previous.gameId === game.id && previous.eventId === event.id && previous.playerName === prop.player
          && previous.market === meta.canonicalMarketKey && previous.line === prop.line && previous.side === side
          && previous.book === sportsbookName && previous.oddsAmerican === odds && previous.priceTimestamp === priceTimestamp
          && previous.priceFreshness === classifyPriceFreshness(priceTimestamp) && previous.historicalReplay !== true
          && previous.nbaProjectionInput?.sportsbook === sportsbookName && previous.nbaProjectionInput.americanOdds === odds
          && previous.nbaProjectionInput.quoteTimestamp === priceTimestamp
          && isDeepStrictEqual(previous.nbaProjectionInput.oppositeQuote ?? null, oppositeQuote)
          && previous.playerId != null && previous.teamId != null && [game.homeTeam.id, game.awayTeam.id].includes(previous.teamId)) {
          const currentTime = researchNow();
          const previousTime = previous.nbaProjectionInput?.evaluatedAt;
          const previousTimeMs = Date.parse(previousTime ?? '');
          const officialAt = (evaluatedAt: string) => finderOfficialPlayer({ game: officialInjuries.get(game.id),
            playerId: previous.playerId!, teamId: previous.teamId!, gameId: game.id, tipoff: game.gameTime, evaluatedAt });
          const currentAvailability = options.provisionalAvailability || Date.parse(game.gameTime) - currentTime <= 6 * 3600000
            ? availability({ playerId: previous.playerId, teamId: previous.teamId, gameId: game.id, now: currentTime }) : null;
          if (previousTime && Number.isFinite(previousTimeMs) && previousTimeMs >= preparedPublic!.observedAt
            && previousTimeMs <= currentTime && previousTimeMs < Date.parse(game.gameTime)
            && JSON.stringify(officialAt(previousTime)) === JSON.stringify(officialAt(new Date(currentTime).toISOString()))
            && JSON.stringify(currentAvailability) === JSON.stringify(previous.availabilityEvidence)) {
            if (!currentAvailability) readStrict();
            await emitCandidate(previous);
            continue;
          }
        }
        const identityKey = `${game.id}:${prop.player}`;
        if (!matchCache.has(identityKey)) matchCache.set(identityKey,
          await resolveNBAEventPlayer(prop.player, [game.homeTeam, game.awayTeam], identityDependencies, options.strictPreparedEvidence));
        const resolved = matchCache.get(identityKey)!;
        let match = { state: resolved.status === 'MATCHED' ? 'MATCHED' as const
          : resolved.status === 'AMBIGUOUS' ? 'AMBIGUOUS' as const : 'UNMATCHED' as const,
          playerId: resolved.player?.id ?? null, position: resolved.player?.position ?? null };
        let identityFailure: string | null = resolved.status === 'MATCHED' ? null : `PLAYER_IDENTITY_${resolved.status}`;
        if (resolved.player?.team) playerTeamCache.set(resolved.player.id, resolved.player.team.id);
        if (match.state === 'MATCHED' && match.playerId != null) {
          if (!playerTeamCache.has(match.playerId)) {
            playerTeamCache.set(match.playerId, await (options.strictPreparedEvidence ? identityDependencies.profile(match.playerId) : getNBAPlayer(match.playerId))
              .then(player => player.team?.id ?? null).catch(() => null));
          }
          const teamId = playerTeamCache.get(match.playerId);
          if (teamId == null || ![game.homeTeam.id, game.awayTeam.id].includes(teamId)) {
            identityFailure = teamId == null ? 'PLAYER_EVENT_TEAM_UNVERIFIED' : 'PLAYER_EVENT_TEAM_MISMATCH';
            match = { state: 'UNMATCHED', playerId: null, position: null };
          }
        }

        const market = meta.canonicalMarketKey;
        let history: NBAMarketHistory | null = null;
        let projection: SportProjection | null = null;
        let injuryTier: NBAInjuryTier | null = null;
        let injuryEvidence: NBAInjuryEvidence = 'FEED_UNAVAILABLE';
        let availabilityEvidence: PlayerAvailability | null = null;
        let eliteAnalysis: EliteResearchAnalysis | null = null;
        let seasonal: Pick<NBACandidate, 'seasonalResearch' | 'seasonalAnalysis'> = {};
        let nbaPrediction: NBAProjectionResult | null = null;
        let modelFailure: NBACandidate['modelFailure'] = null;
        let nbaProjectionInput: NBAProjectionInput | null = null;
        let researchContext: import('../nba/context/types').NBAResearchContext | null = null;
        let intelligenceSnapshot: NBAIntelligenceSnapshot | null = null;
        let candidateTeamId: number | null = null;
        let outlierDependency: NBAOutlierDependency | null = null;
        let howItLoses: string[] = identityFailure ? [identityFailure] : [];
        let opponentContext: NBAOpponentContext | null = null;
        // Reuses the MLB-proven, already sport-agnostic optimizer/cross-book functions — they operate
        // on NormalizedProp[] only, never on MLB-specific types.
        const alternateKey = JSON.stringify([prop.player, market, side]);
        const thresholdKey = JSON.stringify([prop.player, market]);
        if (!alternateCache.has(alternateKey)) alternateCache.set(alternateKey, computeAlternateLineOptimizer(props, prop.player, market, side));
        if (!thresholdCache.has(thresholdKey)) thresholdCache.set(thresholdKey, computeCrossBookThreshold(props, prop.player, market));
        const alternateLines = structuredClone(alternateCache.get(alternateKey)!);
        const crossBookThreshold = structuredClone(thresholdCache.get(thresholdKey)!);

        if (match.state === 'MATCHED' && match.playerId != null) {
          const historyKey = `${game.id}:${match.playerId}`;
          if (preparedHistoryKeys.has(historyKey)) {
            const teamId = playerTeamCache.get(match.playerId);
            const opponentTeamId = teamId === game.homeTeam.id ? game.awayTeam.id : teamId === game.awayTeam.id ? game.homeTeam.id : null;
            const preparedHistories = preparedPublic?.histories ?? options.preparedHistories;
            if (teamId == null || opponentTeamId == null || !preparedHistories
              || resolvePreparedFinderHistory(preparedHistories, { playerId: match.playerId, teamId, opponentTeamId,
                gameId: game.id, tipoff: game.gameTime, now: researchNow() }) == null) {
              preparedHistoryKeys.delete(historyKey);
              logCache.delete(historyKey);
            }
          }
          if (!logCache.has(historyKey)) {
            const teamId = playerTeamCache.get(match.playerId);
            const opponentTeamId = teamId === game.homeTeam.id ? game.awayTeam.id : teamId === game.awayTeam.id ? game.homeTeam.id : null;
            const preparedHistories = preparedPublic?.histories ?? options.preparedHistories;
            const prepared = teamId != null && opponentTeamId != null && preparedHistories
              ? resolvePreparedFinderHistory(preparedHistories, { playerId: match.playerId, teamId, opponentTeamId,
                gameId: game.id, tipoff: game.gameTime, now: researchNow() }) : null;
            if (options.strictPreparedEvidence && !prepared?.length) throw new Error('NBA_PREPARED_HISTORY_MISSING_OR_EXPIRED');
            if (prepared != null) preparedHistoryKeys.add(historyKey);
            logCache.set(historyKey, options.historicalReplay && options.historicalGameLogs
              ? options.historicalGameLogs[match.playerId] ?? [] : prepared ?? await getNBAPlayerGameLogs(match.playerId).catch(() => []));
          }
          const logs = logCache.get(historyKey)!;
          if (!playerTeamCache.has(match.playerId)) {
            const playerTeamId = await (options.strictPreparedEvidence ? identityDependencies.profile(match.playerId) : getNBAPlayer(match.playerId)).then((p) => p.team?.id ?? null).catch(() => null);
            playerTeamCache.set(match.playerId, playerTeamId);
          }
          const playerTeamId = playerTeamCache.get(match.playerId) ?? null;
          candidateTeamId = playerTeamId;
          const evaluatedAt = new Date(researchNow()).toISOString();
          let official = playerTeamId == null ? null : finderOfficialPlayer({ game: officialInjuries.get(game.id),
            playerId: match.playerId, teamId: playerTeamId, gameId: game.id, tipoff: game.gameTime, evaluatedAt });
          const contextKey = `${game.id}:${playerTeamId ?? 'unknown'}:${match.playerId}`;
          if (!archived) contextBundleCache.delete(contextKey);
          if (!options.historicalReplay && playerTeamId != null && !contextBundleCache.has(contextKey)) {
            contextBundleCache.set(contextKey, (async () => {
              try {
                const snapshotKey = `${game.id}:${playerTeamId}`;
                if (!contextSnapshotCache.has(snapshotKey)) contextSnapshotCache.set(snapshotKey,
                  (preparedPublic ? preparedPublic.contexts.has(snapshotKey)
                    ? Promise.resolve(preparedPublic.contexts.get(snapshotKey)!) : Promise.reject(new Error('NBA_PREPARED_CONTEXT_MISSING'))
                    : contextProvider!.loadSnapshot({ gameId: game.id, teamId: playerTeamId }))
                    .catch((error) => { contextSnapshotCache.delete(snapshotKey); throw error; }));
                const rawSnapshot = await contextSnapshotCache.get(snapshotKey)!;
                if (options.strictPreparedEvidence && (rawSnapshot.target.gameId !== game.id
                  || rawSnapshot.target.homeTeamId !== game.homeTeam.id || rawSnapshot.target.awayTeamId !== game.awayTeam.id
                  || Date.parse(rawSnapshot.target.startsAt) !== Date.parse(game.gameTime)
                  || rawSnapshot.target.completed || !Number.isFinite(Date.parse(rawSnapshot.asOf))
                  || Date.parse(rawSnapshot.asOf) < preparedPublic!.observedAt || Date.parse(rawSnapshot.asOf) > researchNow())) {
                  throw new Error('NBA_PREPARED_CONTEXT_INVALID');
                }
                const contextSnapshot = !official && options.provisionalAvailability
                  ? { ...rawSnapshot, asOf: new Date(researchNow()).toISOString() }
                  : withFinderOfficialInjury(rawSnapshot, match.playerId!, playerTeamId, official, new Date(researchNow()).toISOString());
                const builtContext = buildNBAResearchContext({ playerId: match.playerId!, teamId: playerTeamId, gameId: game.id, asOf: contextSnapshot.asOf }, contextSnapshot);
                const intelligenceTarget = { gameId: contextSnapshot.target.gameId, homeTeamId: contextSnapshot.target.homeTeamId,
                  awayTeamId: contextSnapshot.target.awayTeamId, startsAt: contextSnapshot.target.startsAt,
                  basketballDate: slateDate, matchupAliases: [`${contextSnapshot.target.awayTeamId}@${contextSnapshot.target.homeTeamId}`] };
                const archivedIntelligence = options.strictPreparedEvidence ? null : await loadNBAGameIntelligence(contextSnapshot).catch(() => null);
                const builtIntelligence = archivedIntelligence ?? buildNBAIntelligence({ target: intelligenceTarget, asOf: builtContext.asOf, documents: [], claims: [], identities: [],
                  sources: [], researchContexts: [builtContext], missing: ['No authorized reviewed NBA intelligence archive or dated identity directory is configured; no news/coaching claims were inferred.'] });
                return { context: builtContext, intelligence: builtIntelligence };
              } catch (error) {
                contextBundleCache.delete(contextKey);
                if (options.strictPreparedEvidence) throw error;
                return null;
              }
            })());
          }
          const contextBundle = playerTeamId == null ? null : await contextBundleCache.get(contextKey) ?? null;
          if (options.strictPreparedEvidence) {
            const requiresAvailability = options.provisionalAvailability || Date.parse(game.gameTime) - researchNow() <= 6 * 3600000;
            if (requiresAvailability && playerTeamId != null) {
              availabilityEvidence = availability({ playerId: match.playerId, teamId: playerTeamId, gameId: game.id, now: researchNow() });
            } else {
              readStrict();
            }
            if (requiresAvailability
              && (!availabilityEvidence || !(options.provisionalAvailability ? canResearchPlayerAvailability(availabilityEvidence) : availabilityEvidence.researchEligible))) {
              throw new Error('NBA_PREPARED_INJURY_MISSING_OR_EXPIRED');
            }
          }
          researchContext = contextBundle?.context ?? null;
          intelligenceSnapshot = contextBundle?.intelligence ?? null;
          if (official && playerTeamId != null && !finderOfficialPlayer({ game: officialInjuries.get(game.id), playerId: match.playerId,
            teamId: playerTeamId, gameId: game.id, tipoff: game.gameTime, evaluatedAt: new Date(researchNow()).toISOString() })) {
            official = null;
            researchContext = null;
            intelligenceSnapshot = null;
          }
          injuryEvidence = official?.status === 'AVAILABLE' ? 'REPORTED_AVAILABLE' : official?.status ?? 'FEED_UNAVAILABLE';
          if (availabilityEvidence?.state === 'NOT_LISTED_ON_SUBMITTED_REPORT') injuryEvidence = 'NOT_LISTED';
          injuryTier = official?.status === 'OUT' ? 'OUT' : official?.status === 'DOUBTFUL' ? 'DOUBTFUL'
            : official?.status === 'QUESTIONABLE' || official?.status === 'PROBABLE' ? 'QUESTIONABLE'
              : official?.status === 'AVAILABLE' ? 'ACTIVE' : 'UNKNOWN';
          const mergedObservations = mergeModelObservations(logs, contextBundle ? await contextSnapshotCache.get(`${game.id}:${playerTeamId}`)! : null, match.playerId, playerTeamId ?? -1);
          const targetSeason = game.season ?? seasonNumberFromAgent2(researchContext?.seasonId ?? null);
          const targetPhase = game.phase && game.phase !== 'UNKNOWN'
            ? game.phase : researchContext ? seasonPhaseForAgent2(researchContext.sections.season.phase, researchContext.sections.season.round) : 'UNKNOWN';
          const modelPhase = targetPhase === 'PRESEASON' || targetPhase === 'ALL_STAR' ? 'UNKNOWN' : targetPhase;
          const safeHistory = targetSeason == null ? [] : selectNBAAsOfHistory({ observations: mergedObservations, targetTipoff: game.gameTime,
            targetGameId: game.id, targetSeason, targetPhase: modelPhase });
          const phaseLogs = safeHistory.map((row) => row.log);
          const marketHistory = buildNBAHistory(phaseLogs, market, prop.line, side);
          history = marketHistory;
          if (targetSeason != null) nbaProjectionInput = { playerId: match.playerId, teamId: playerTeamId ?? -1,
              evaluatedAt: new Date(researchNow()).toISOString(), gameCompleted: game.completed,
              playerName: prop.player, market, targetPhase: modelPhase, targetSeason, targetGameId: game.id, targetTipoff: game.gameTime,
              observations: mergedObservations, injury: injuryEvidence, researchContext, researchOnly: options.strictPreparedEvidence === true,
              ...(availabilityEvidence ? { availabilityEvidence } : {}),
              ...(official && playerTeamId != null ? { officialInjuryProvenance: { gameId: game.id, teamId: playerTeamId,
                playerId: match.playerId, tipoff: game.gameTime, status: official.status, report: official.report, identity: official.identity } } : {}),
              intelligenceSnapshot: official?.status === 'OUT' ? null : intelligenceSnapshot, line: prop.line, direction: side,               americanOdds: odds, sportsbook: sportsbookName,
              quoteTimestamp: priceTimestamp, oppositeQuote };
          const modelStarted = performance.now();
          const prior = nbaProjectionInput && options.evidenceRefreshReuse ? await options.evidenceRefreshReuse.find(candidateId) : null;
          try {
            const reused = prior?.nbaProjectionInput && prior.nbaPrediction && nbaProjectionInput
              ? reuseNBAProjection(prior.nbaProjectionInput, nbaProjectionInput, prior.nbaPrediction) : null;
            nbaPrediction = nbaProjectionInput == null ? null : reused ?? predictNBAMarket(nbaProjectionInput);
          } catch (error) {
            nbaPrediction = null;
            const code = error instanceof TypeError ? 'MODEL_TYPE_ERROR' : error instanceof RangeError ? 'MODEL_RANGE_ERROR' : 'MODEL_FAILED';
            const frames = error instanceof Error ? (error.stack?.match(/lib\/nba\/[A-Za-z0-9/._-]+\.ts:\d+:\d+/g) ?? []).slice(0, 3) : [];
            modelFailure = { code, frames };
          }
          if ((options.historicalReplay || archived) && nbaPrediction) nbaPrediction = { ...nbaPrediction,
            eligibleForReview: false, valueQualified: false, expectedValuePercent: null, quoteStatus: 'UNAVAILABLE',
            reasons: [...nbaPrediction.reasons, 'HISTORICAL_REPLAY_NOT_PROSPECTIVE'] };
          modelAndPricingMs += performance.now() - modelStarted;
          projection = toSportProjection(nbaPrediction);
          outlierDependency = computeNBAOutlierDependency(phaseLogs, market);
          const minutesEstimate = estimateExpectedMinutes(phaseLogs, injuryTier);
          const opponentTeamId = playerTeamId != null
            ? (playerTeamId === game.homeTeam.id ? game.awayTeam.id : playerTeamId === game.awayTeam.id ? game.homeTeam.id : null)
            : null;
          opponentContext = getNBAOpponentContext(opponentContextCache, opponentTeamId);

          const researchCandidate: NBAResearchCandidate = {
            candidateId,
            playerId: match.playerId,
            player: prop.player,
            market,
            line: prop.line,
            direction: side,
            projection: projection?.status === 'OK' ? projection.projection : null,
            projectionUncertainty: projection?.status === 'OK' ? projection.uncertainty : null,
            logs: phaseLogs,
            matchupAvailable: opponentContext != null && opponentContext.status !== 'UNAVAILABLE',
            injuryTier,
            oddsAmerican: odds,
            lastUpdatedAt: priceTimestamp,
            isAlternate: prop.isAlternate ?? prop.marketKey?.endsWith?.(NBA_ALTERNATE_MARKET_SUFFIX) ?? false,
            marketSupport: meta.historicalSupport,
            opponentContextAvailable: opponentContext != null && opponentContext.status !== 'UNAVAILABLE',
          };
          const eliteInput = buildNBAEliteCandidate(researchCandidate);
          const modelRates = nbaPrediction?.historyRates;
          const qualificationStarted = performance.now();
          eliteAnalysis = analyzePickCandidate({ ...eliteInput,
            ...(options.strictPreparedEvidence ? { sourceRejectionReasons: ['Strict prepared evidence excludes uncaptured opponent and intelligence sources'] } : {}),
            projection: nbaPrediction?.expectedStat ?? null,
            projectionUncertainty: nbaPrediction?.statUncertainty ?? null,
            sampleSize: nbaPrediction?.sampleSize ?? 0,
            historicalRates: modelRates ? [modelRates.l5, modelRates.l10, modelRates.l20, modelRates.season].map((rate) => rate == null ? null : rate * 100) : [],
            matchupAvailable: researchCandidate.matchupAvailable,
            usageAvailable: (nbaPrediction?.opportunitiesUsed.length ?? 0) > 0,
            roleKnown: researchContext?.sections.rotation.recentRole !== 'UNKNOWN' && researchContext != null,
            gameContextAvailable: researchContext != null,
            statusKnown: researchContext?.sections.availability.state === 'AVAILABLE' && researchContext.sections.availability.status !== 'UNKNOWN',
            marketFairProbability: nbaPrediction?.noVigMarketProbability ?? null,
            nbaProbabilityOverride: nbaPrediction?.probabilities == null ? undefined : {
              over: nbaPrediction.probabilities.over, under: nbaPrediction.probabilities.under, push: nbaPrediction.probabilities.push,
              expectedValuePercent: nbaPrediction.expectedValuePercent, fairAmericanOdds: nbaPrediction.fairAmericanOdds,
              noVigMarketProbability: nbaPrediction.noVigMarketProbability, eligibleForReview: nbaPrediction.eligibleForReview, modelVersion: nbaPrediction.modelVersion,
              validationStatus: nbaPrediction.validationStatus,
            },
          });
          if (options.strictPreparedEvidence || options.historicalReplay) eliteAnalysis = { ...eliteAnalysis,
            eliteQualified: false, valueQualified: false, researchQualified: false, qualification: 'REJECT' };
          qualificationMs += performance.now() - qualificationStarted;
          if (targetSeason != null && playerTeamId != null && [game.homeTeam.id, game.awayTeam.id].includes(playerTeamId)
            && (modelPhase === 'REGULAR' || modelPhase === 'PLAY_IN' || modelPhase === 'POSTSEASON')) {
            const rotation = researchContext?.sections.rotation;
            const roleEvidence = rotation?.evidenceIds.map(id => researchContext?.evidence.find(entry => entry.id === id)?.detail)
              .filter((detail): detail is string => !!detail) ?? [];
            const availability = researchContext?.sections.availability;
            seasonal = await analyzeNBASeasonalCandidate({ playerId: match.playerId, playerName: prop.player,
              market, targetSeason, targetPhase: modelPhase, targetTipoff: game.gameTime, currentTeamId: playerTeamId,
              logs, expectedMinutes: nbaPrediction?.expectedMinutes,
              injuryStatus: availability?.state === 'AVAILABLE' ? availability.status : 'UNKNOWN',
              roleStatus: rotation?.recentRole ?? 'UNKNOWN', roleEvidence,
              opponentEvidence: opponentContext?.status !== 'UNAVAILABLE' ? opponentContext?.evidence : undefined,
            }, { ...eliteInput,
              matchupAvailable: opponentContext != null && opponentContext.status !== 'UNAVAILABLE' && opponentContext.evidence.length > 0,
              usageAvailable: (nbaPrediction?.opportunitiesUsed.length ?? 0) > 0,
              roleKnown: rotation != null && rotation.recentRole !== 'UNKNOWN' && roleEvidence.length > 0,
              gameContextAvailable: researchContext != null,
              statusKnown: availability?.state === 'AVAILABLE' && availability.status !== 'UNKNOWN',
            }, loadSeasonalLogs);
          }
          howItLoses = buildNBAFailureModes({
            rawEdge: eliteAnalysis.rawEdge,
            sampleSize: history?.windows.season.total ?? null,
            projection: researchCandidate.projection,
            projectionUncertainty: researchCandidate.projectionUncertainty,
            outlierDependency,
            minutesTrend: minutesEstimate.minutesTrend,
            injuryTier,
          });
        }

        const candidate: NBACandidate = {
          sport: 'nba',
          id: candidateId,
          eventId: event.id,
          gameId: game.id,
          playerId: match.playerId,
          playerName: prop.player,
          playerMatch: match.state,
          team: candidateTeamId === game.homeTeam.id ? game.homeTeam.displayName : candidateTeamId === game.awayTeam.id ? game.awayTeam.displayName : null,
          teamId: candidateTeamId != null && [game.homeTeam.id, game.awayTeam.id].includes(candidateTeamId) ? candidateTeamId : null,
          opponent: candidateTeamId === game.homeTeam.id ? game.awayTeam.displayName
            : candidateTeamId === game.awayTeam.id ? game.homeTeam.displayName : `${game.awayTeam.displayName} @ ${game.homeTeam.displayName}`,
          market,
          marketLabel: NBA_MARKET_LABELS[market] ?? market,
          historicalSupport: meta.historicalSupport,
          line: prop.line,
          side,
          book: sportsbookName,
          oddsAmerican: odds,
          isAlternate: prop.isAlternate,
          priceTimestamp,
          priceFreshness: options.historicalReplay || archived ? 'STALE' : classifyPriceFreshness(priceTimestamp),
          history,
          projection,
          injuryTier,
          outlierDependency,
          alternateLines,
          crossBookThreshold,
          position: match.position,
          opponentContext,
          injuryEvidence,
          availabilityEvidence,
          nbaPrediction,
          modelFailure,
          ...(options.historicalReplay || archived ? { historicalReplay: true as const } : {}),
                    nbaProjectionInput,
          preparedHistoryUsed: match.playerId != null && preparedHistoryKeys.has(`${game.id}:${match.playerId}`),
          researchContext,
          intelligenceSnapshot,
          researchEvidence: buildNBAResearchEvidence({ gameId: game.id, market, playerId: match.playerId ?? -1,
            teamIds: [game.homeTeam.id, game.awayTeam.id], context: researchContext, intelligence: intelligenceSnapshot,
            asOf: researchContext?.asOf ?? new Date(researchNow()).toISOString(), targetTipoff: game.gameTime,
            contextUnavailableReason: 'Cutoff-safe ESPN player context unavailable or player/team identity unresolved.',
            intelligenceUnavailableReason: 'No matching reviewed, timestamped intelligence archive was established.' }),
          marketMovement: computeMarketMovement([]),
          howItLoses,
          eliteAnalysis,
          ...seasonal,
        };
        // Progress replay is append-only by identity. If reuse was not safe,
        // permit recomputation only when it exactly matches the retained row.
        if (previous && options.streamFreshCandidates
          && !isDeepStrictEqual(JSON.parse(JSON.stringify(candidate)), JSON.parse(JSON.stringify(previous)))) {
          throw new Error('NBA_FRESH_STREAM_PROGRESS_CONFLICT');
        }
        await emitCandidate(candidate);
      }
    }
    const incomplete = streamingCandidates ? streamedIncomplete - previousStreamedIncomplete
      : candidates.slice(previousCandidates).filter(candidate =>
        candidate.playerMatch !== 'MATCHED' || !candidate.history?.supported || candidate.eliteAnalysis == null).length;
    const planned = researchPreflight?.games.find(entry => entry.eventId === event.id);
    const incompleteMarkets = !options.strictPreparedEvidence && !options.historicalReplay
      && (!planned || refreshFailures.has(game.id)
        || planned.markets.some(market => market.needsRefresh || market.state === 'NOT_POSTED'));
    coverage.state = propsAnalyzed === previousPropsAnalyzed ? 'NO_MARKETS'
      : incomplete || incompleteMarkets ? 'INCOMPLETE_RESEARCH' : 'RESEARCHED';
    const reasons = [
      incomplete ? `${incomplete} evaluated selection(s) lack verified player identity or individual performance history.` : null,
      incompleteMarkets ? 'Complete requested-market quote coverage has not been verified.' : null,
    ].filter((reason): reason is string => reason != null);
    if (reasons.length) coverage.reason = reasons.join(' ');
  }

  for (const entry of nbaGameCoverage) {
    const reason = refreshFailures.get(entry.gameId);
    if (reason && entry.state !== 'RESEARCHED') {
      entry.reason = reason;
      entry.state = /NOT_AUTHORIZED|authorization|not authorized/i.test(reason) ? 'AUTHORIZATION_REQUIRED'
        : /SEARCH_BUDGET|DAILY_CAP|RESERVE|RATE_LIMIT|ceiling/i.test(reason) ? 'BUDGET_BLOCKED' : 'PROVIDER_ERROR';
    }
  }
  // Persist the final partial batch before the existing strict freshness and
  // player checks. Checkpoints remain incomplete, not publication authority.
  if (options.streamFreshCandidates) await options.finderProgress!.flush();
  if (options.strictPreparedEvidence) {
    readStrict();
    const checkedPlayers = new Set<string>();
    for (const candidate of streamingCandidates ? streamedPlayers.values() : candidates) {
      if (candidate.playerId == null || candidate.teamId == null) continue;
      const playerKey = `${candidate.gameId}:${candidate.teamId}:${candidate.playerId}`;
      if (checkedPlayers.has(playerKey)) continue;
      if (checkedPlayers.size > 0 && checkedPlayers.size % 8 === 0) {
        await new Promise<void>(resolve => setImmediate(resolve));
      }
      const game = games.find(entry => entry.game.id === candidate.gameId)!.game;
      const opponentTeamId = candidate.teamId === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id;
      if (!resolvePreparedFinderHistory(preparedPublic!.histories, { playerId: candidate.playerId, teamId: candidate.teamId,
        opponentTeamId, gameId: game.id, tipoff: game.gameTime, now: researchNow() })?.length) {
        throw new Error('NBA_PREPARED_HISTORY_MISSING_OR_EXPIRED');
      }
      const currentAvailability = availability({ playerId: candidate.playerId, teamId: candidate.teamId, gameId: game.id, now: researchNow() });
      if ((options.provisionalAvailability || Date.parse(game.gameTime) - researchNow() <= 6 * 3600000)
        && !(options.provisionalAvailability ? canResearchPlayerAvailability(currentAvailability) : currentAvailability.researchEligible)) {
        throw new Error('NBA_PREPARED_INJURY_MISSING_OR_EXPIRED');
      }
      checkedPlayers.add(playerKey);
    }
  }
  const currentGameIds = new Set(bettable.filter(game => {
    if (options.historicalReplay) return true;
    const event = matchedEventByGameId.get(game.id);
    return Date.parse(game.gameTime) > researchNow() && (!event || Date.parse(event.commenceTime) > researchNow());
  }).map(game => game.id));
  for (const entry of nbaGameCoverage) {
    if (!currentGameIds.has(entry.gameId) && !unknownStatus.some(game => game.id === entry.gameId)) {
      if (entry.state === 'RESEARCHED' || entry.state === 'INCOMPLETE_RESEARCH') {
        entry.reason = 'Game started before research was completed; current results were excluded.';
      }
      entry.state = 'NOT_FETCHED';
      entry.reason ??= 'Game started before research was completed; current results were excluded.';
    }
  }
  const currentCandidates = candidates.filter(candidate => currentGameIds.has(candidate.gameId));
  const streamedCurrent = streamingCandidates && currentGameIds.has(options.validationGameIds![0]);
  const researchComplete = !options.historicalReplay && !options.strictPreparedEvidence && !scheduleFailed
    && nbaGameCoverage.every((entry) => entry.state === 'RESEARCHED');
  return {
    // Elite-ranked FinderResults (the rich MLB-parity scorecard) stay empty until NBA has its own
    // signal modules (marketMovement/outlierDependency/etc.); researched NBA candidates carry a
    // real EliteResearchAnalysis each so nothing is presented as an official pick without going
    // through the shared qualification gates.
    results: [],
    nbaCandidates: currentCandidates,
    ...(streamingCandidates ? { streamedCandidateCount: streamedCurrent ? streamedCount : 0 } : {}),
    ...(freshStreamDigest && streamedCurrent ? { streamedCandidateDigest: freshStreamDigest.digest('hex') } : {}),
    ...(options.provisionalAvailability ? { provisionalAvailability: true } : {}),
    ...(gameResearch ? { gameCandidates: gameResearch.recommendations.filter(game => currentGameIds.has(game.gameId)),
      modeledGames: gameResearch.modeledGames.filter(game => currentGameIds.has(game.gameId)) } : {}),
    playerMatching: streamedCurrent ? streamedMatching : {
      matched: currentCandidates.filter((c) => c.playerMatch === 'MATCHED').length,
      ambiguous: currentCandidates.filter((c) => c.playerMatch === 'AMBIGUOUS').length,
      unmatched: currentCandidates.filter((c) => c.playerMatch === 'UNMATCHED').length,
    },
    marketSupport: streamedCurrent ? streamedSupport : {
      full: currentCandidates.filter((c) => c.historicalSupport === 'full').length,
      partial: currentCandidates.filter((c) => c.historicalSupport === 'partial').length,
      unsupported: 0,
    },
    gamesAnalyzed: nbaGameCoverage.filter((entry) => entry.state === 'RESEARCHED' || entry.state === 'INCOMPLETE_RESEARCH').length,
    nbaGameCoverage,
    nbaResearchPreflight: researchPreflight,
    partialCoverage: !researchComplete,
    researchComplete,
    gamesEligible: bettable.length,
    gamesScheduled: scheduled.length,
    slateComplete,
    propsAnalyzed,
    eventsMatched,
    rawPropsTotal,
    booksAnalyzed: booksSeen.size,
    analyzedAt: new Date().toISOString(),
    slateDate,
    credits: options.strictPreparedEvidence ? null : getLastOddsCreditInfo(),
    fromCache: !sawNetworkCall,
    cacheAgeMs: null,
    budgetLimited,
    blockReason,
    oddsSpend: getActiveOddsSpendTracker(),
    researchTiming: { modelAndPricingMs: Math.round(modelAndPricingMs), qualificationMs: Math.round(qualificationMs) },
    ...(gamesSkippedByCreditCap > 0 ? {
      gamesSkippedByCreditCap,
      estimatedNextGameCost: estimatedNextGameCostReported,
      creditsRemainingInValidationBudget: creditsRemainingInValidationBudgetReported,
    } : {}),
  };
}

import type { NBAReceiptPropSource } from '../nba/prediction/researchReceipt';

export type NBAReceiptFinderOptions = {
  excludedGameIds?: readonly string[];
  receiptProps?: NBAReceiptPropSource;
  preparedHistories?: readonly PreparedFinderHistory[];
  preparedPublicEvidence?: NBAPreparedPublicEvidence;
  archivedPublicEvidence?: NBAArchivedPublicEvidence;
  archivedPlayer?: string;
  streamArchivedCandidates?: boolean;
  /**
   * Opt-in strict fresh streaming to a newly created bound progress object's
   * exact append callback. Rows are provisional. A successful return is not a
   * completion marker: independently verify the entire persisted prefix,
   * count and digest before considering it for any publication.
   */
  streamFreshCandidates?: boolean;
  onStrictCandidate?: (candidate: NBACandidate) => Promise<void>;
  finderProgress?: V1FinderProgress;
  evidenceRefreshReuse?: NBAEvidenceRefreshReuse;
  provisionalAvailability?: boolean;
  strictPreparedEvidence?: boolean;
  historicalReplay?: boolean;
  historicalGameLogs?: Readonly<Record<number, Awaited<ReturnType<typeof getNBAPlayerGameLogs>>>>;
};
