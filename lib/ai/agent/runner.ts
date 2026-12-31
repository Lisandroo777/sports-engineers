import { isNBAPublicationEligible, nbaPublicationEligibility } from '../../nba/publication';
import { applyRequestScope, createAgentContext, executeTool, hasNFLRequestedMarketCoverage, prepareNFLRequestScope, selectRankedCandidates, TOOL_DEFINITIONS, MAX_RESULTS_CEILING } from './tools';
import { getClosestMisses } from './session';
import { getResearchSession } from './sessionStore';
import { withResearchStage } from '../../reliability/researchFailure';
import type { ResearchSession } from './session';
import { todaySlateDate } from '../../dateModel';
import { formatDisplayDate, resolveDateFromText } from '../dateResolver';
import { NFL_ELITE_MARKETS, getNFLMarketMetadata, type NFLAnalyzableMarketKey } from '../../nfl/oddsTypes';
import { assignNFLDisplayRanks, groupNFLUnderlyingPlays } from '../../nfl/underlyingPlays';
import { annotateNFLCorrelation } from '../../nfl/correlation';
import type { ResearchCandidateRecord } from './session';
import { classifyPickTier, queryRequestsPasses } from './pickTiers';
import { isNFLInjuryContextFresh } from '../../nfl/injuries';
import { interpretBettingIntent, isMLBGameMarketRequest, requestedMLBTeams } from '../../../communication/intent';
import { executeBettingIntent, explainStoredCandidate, rankingQuery, searchQuery } from '../../../communication/execute';
import { saveResearchSession } from './sessionStore';
import { interpretWithLanguageModel, needsModelInterpretation } from '../../../communication/modelInterpretation';
import { classifyNBAMarketIntent, unsupportedNBAGameLineNotice } from '../../nba/prediction/marketIntent';
import { runNBAFinderDeepSearch } from '../../finder/nbaEngine';
import { estimatedPaidCredits, getOddsEvents, getOddsEventsForSport, OddsRefreshNotAuthorizedError, withAutomaticOddsRefresh, withCachedOddsOnly, withOneRunPaidRefresh } from '../../odds/client';
import { approvedNBAResearchGameIds } from '../../nba/approvedResearchGameIds';
import { OddsBudgetGuardError } from '../../odds/budget';
import { getOddsRefreshLimits } from '../../odds/autoRefreshLedger';
import { getMLBSchedule } from '../../mlb/schedule';
import { researchMLBGameMarkets } from '../../mlb/gameMarkets';
import { matchOddsEvent } from '../../odds/match';
import { detectRequestedGames, hasMLBGameStarted } from './tools';
import { nbaFinderCandidateToGeneric } from './tools';
import { buildResearchSessionFromCandidates } from './session';
import { classifyGameRecommendation, isGameRecommendation } from '../../nba/prediction/gameLines/recommendations';
import { selectNBAMixedRecommendations } from '../../nba/prediction/gameLines/selection';
import { NBA_V2_RESEARCH_READINESS as NBA_V2_VALIDATION } from '../../nba/prediction/v2/researchReadiness';
import { NBA_V2_DIAGNOSTIC_LABEL } from '../../nba/prediction/v2/diagnostics.ts';
import { buildNBAV2ResearchDiagnostics as buildNBAV2Diagnostics, type NBAV2ResearchDiagnostic as NBAV2Diagnostic } from '../../nba/prediction/v2/researchDiagnostics';
import type { PriceFreshness } from '../eliteResearchFilter';
import { getNBAPlayerGameLogs } from '../../nba/stats';
import { searchNBAPlayers } from '../../nba/players';
import { getNBAHistoricalValue } from '../../nba/market';
import { NBA_V2_MODEL_VERSION } from '../../nba/prediction/v2/earlySeason';
import { projectNBAResearchEarlySeason as projectNBAEarlySeason } from '../../nba/prediction/v2/researchProjection';
import type { NBAV2Observation } from '../../nba/prediction/v2/earlySeason';
import { detectSport } from '../sportResearchAdapters';
import { buildNBAResearchPresentation, loadNBAEvidenceMatchups, unclassifiedNBAPropResearch } from '../../nba/prediction/gameLines/presentationBridge';
import { loadCachedNBAEventResearch } from '../../nba/prediction/gameLines/cachedEventResearch';
import { requestedNBATeams, matchesNBARequestScope, parseNBARequestScope } from '../../nba/prediction/gameLines/requestScope';
import { getNBASchedule, type NBAScheduleStatus } from '../../nba/schedule';
import { verifyNBAUpcomingGame } from '../../nba/gameEligibility';
import { DEFAULT_NBA_RESEARCH_FILTER, isAllowedNBAAmericanOdds, nbaFilterRankingQuery, nbaMarketAvailability, NBA_RESEARCH_MARKETS, type NBAResearchFilter } from '../../nba/researchMarkets';
import { nbaResearchMarketIntent, scopeNBAResearchMarkets } from '../../nba/researchMarketScope';
import { NBA_VERIFIED_RESEARCH_MARKETS, loadNBAResearchReceipt, nbaResearchReceiptToProps } from '../../nba/prediction/researchReceipt';
import { nbaFullSlatePlanToken } from '../../nba/prediction/researchPreflight';
import { claimNBAResearchRunApproval } from '../../nba/researchRunApproval';
import { getNBAFullSlateBatchCreditCap, isNBAFullSlateApprovalScope, isNBAFullSlateMarketScope,
  assertNBAInteractiveAcquisitionOpen } from '../../nba/fullSlateScope';
import { parseNFLRequestScope } from './nflRequestScope';
import { isNFLGameResearchPublishable } from '../../nfl/partialCoverage';
import type { NFLSlateLedger } from '../../nfl/slateLedger';
import { runV1OnDemand, type V1OnDemandInputs } from '../../nba/prediction/v1OnDemand';
import { publishV1WebsiteResearchForDiscovery, readV1WebsitePublication, v1WebsiteSessionFromPublication } from '../../nba/prediction/v1WebsiteResearch';
import { buildSavedNBAResearchPage } from '../../nba/savedResearchSnapshot';
import { assertV1AcquisitionConsistencyProven } from '../../nba/prediction/v1AcquisitionConsistencyGate';

const CONNECTED_SPORTS = ['mlb', 'nba', 'nfl'] as const;
type ConnectedSport = typeof CONNECTED_SPORTS[number];

interface NBAFullSlateRequest { event: { id: string; homeTeam: string; awayTeam: string; commenceTime: string }; markets: string[]; key: string; credits: number }

function isFinderEvaluatedReceiptQuote(input: import('../../nba/presentation').PickPresentationInput,
  candidates: import('../../finder/nbaEngine').NBACandidate[]): boolean {
  const subject = input.subject;
  if (subject.kind !== 'PLAYER_PROP' || subject.player.id == null) return false;
  const playerId = subject.player.id;
  const line = subject.market.line;
  const side = subject.market.side;
  const marketKey = NBA_RESEARCH_MARKETS.find(market => market.id === subject.market.key)?.candidateKey;
  if (!marketKey) return false;
  return candidates.some(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null
    && candidate.eventId === subject.gameId && candidate.playerId === playerId
    && candidate.market === marketKey && candidate.line === line
    && candidate.side === side && candidate.book === input.sportsbook);
}

/** Runs approved event requests in per-minute batches; one game's failure never cancels the rest unless the budget guard blocks. */
export async function acquireNBAFullSlateInBatches(requests: NBAFullSlateRequest[], acquire: (row: NBAFullSlateRequest) => Promise<void>,
  options: { requestsPerMinute?: number; approvedCredits?: number; sleep?: (ms: number) => Promise<void>; now?: () => number } = {}) {
  const rateLimit = getOddsRefreshLimits('nba').requestsPerMinute;
  const perMinute = options.requestsPerMinute ?? rateLimit;
  if (!Number.isSafeInteger(perMinute) || perMinute < 1 || perMinute > rateLimit) throw new Error('Invalid NBA batch request rate.');
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const acquired: string[] = [];
  const failed: Array<{ eventId: string; matchup: string; reason: string }> = [];
  const seenEvents = new Set<string>();
  const seenKeys = new Set<string>();
  const duplicates: string[] = [];
  requests = requests.filter(row => {
    if (seenEvents.has(row.event.id) || seenKeys.has(row.key)) { duplicates.push(row.event.id); return false; }
    seenEvents.add(row.event.id); seenKeys.add(row.key);
    return true;
  });
  const totalCredits = requests.reduce((sum, row) => sum + row.credits, 0);
  if (requests.some(row => !Number.isSafeInteger(row.credits) || row.credits < 1 || row.credits > 52)
    || !Number.isSafeInteger(totalCredits)
    || (options.approvedCredits != null && (!Number.isSafeInteger(options.approvedCredits)
      || options.approvedCredits < 0 || totalCredits > options.approvedCredits))) {
    throw new Error('NBA request plan exceeds its approved credit ceiling or has invalid costs.');
  }
  let blocked: string | null = null;
  let batches = 0;
  for (let start = 0; start < requests.length && !blocked;) {
    const batch: NBAFullSlateRequest[] = [];
    let batchCredits = 0;
    while (start + batch.length < requests.length && batch.length < perMinute
      && batchCredits + requests[start + batch.length].credits <= getNBAFullSlateBatchCreditCap()) {
      const row = requests[start + batch.length];
      batch.push(row);
      batchCredits += row.credits;
    }
    if (start > 0) await sleep(60_000 - (now() % 60_000) + 1_000);
    batches += 1;
    await withOneRunPaidRefresh(async () => {
      for (const row of batch) {
        if (blocked) break;
        try { await acquire(row); acquired.push(row.event.id); }
        catch (error) {
          const reason = error instanceof Error ? error.message : 'Quote acquisition failed.';
          failed.push({ eventId: row.event.id, matchup: `${row.event.awayTeam} at ${row.event.homeTeam}`, reason });
          if (error instanceof OddsBudgetGuardError || error instanceof OddsRefreshNotAuthorizedError) blocked = reason;
        }
      }
    }, { forceFresh: true, maxRequests: batch.length, maxCredits: batch.reduce((sum, row) => sum + row.credits, 0),
      allowedRequestKeys: batch.map(row => row.key), sport: 'nba', nbaFullSlate: true });
    start += batch.length;
  }
  return { batches, acquiredEvents: acquired, failedEvents: failed, blockedReason: blocked, duplicatesSkipped: duplicates };
}

export function crossSportScope(query: string): ConnectedSport[] {
  if (!/\b(?:picks?|plays?|bets?|opportunities)\b/i.test(query)) return [];
  if (/\b(?:soccer|tennis|nhl|hockey|ufc|previous|settlements?|supported|capabilities)\b/i.test(query)) return [];
  const named = CONNECTED_SPORTS.filter(sport => ({ mlb: /\b(?:mlb|baseball)\b/i, nba: /\b(?:nba|basketball)\b/i, nfl: /\b(?:nfl|football)\b/i })[sport].test(query));
  if (named.length === 1) return [];
  if (!named.length && (parseNFLRequestScope(query).teams.length || requestedNBATeams(query).length)) return [];
  if (!named.length && /\b(?:for|vs\.?|versus|his|these|those|again|refresh)\b/i.test(query.replace(/\bfor\s+(?:today|tonight|tomorrow)\b/gi, ''))) return [];
  return named.length ? named : [...CONNECTED_SPORTS];
}

export async function runCrossSportSearch(query: string, date: string, sports: ConnectedSport[], search: (sport: ConnectedSport) => Promise<AgentTurnResult>): Promise<AgentTurnResult> {
  const responses: Array<{ sport: ConnectedSport; result: AgentTurnResult }> = [];
  const coverage: Array<Record<string, unknown>> = [];
  for (const sport of sports) {
    try {
      const result = await search(sport);
      responses.push({ sport, result });
      coverage.push({ sport, status: result.meta?.status ?? (result.meta?.gamesScheduled === 0 ? 'NO_GAMES_SCHEDULED' : result.results.length ? 'SUCCESS' : result.meta?.researchComplete === true ? 'NO_QUALIFIED_RESULTS' : 'DATA_UNAVAILABLE'),
        gamesDiscovered: result.meta?.gamesScheduled ?? result.meta?.gamesFound ?? null,
        gamesEvaluated: result.meta?.gamesFound ?? null, marketsEvaluated: result.meta?.marketsEvaluated ?? null,
        candidatesResearched: result.meta?.candidatesFound ?? null,
        qualifiedCandidates: result.meta?.qualifiedCandidates ?? null, rejectedCandidates: result.meta?.rejectedCandidates ?? null,
        recommended: result.results.length });
    } catch {
      coverage.push({ sport, status: 'PROVIDER_ERROR', gamesDiscovered: null, gamesEvaluated: null, marketsEvaluated: null, candidatesResearched: null, recommended: 0 });
    }
  }
  const rows = responses.flatMap(({ sport, result }) => result.results.map(row => ({ ...(row as Record<string, unknown>), sport })));
  const numeric = (row: Record<string, unknown>, field: string) => typeof row[field] === 'number' && Number.isFinite(row[field]) ? row[field] as number : -Infinity;
  const metric = /\b(?:best value|highest ev|higher value)\b/i.test(query) ? 'evPercent'
    : /\b(?:most likely|safest|highest probability)\b/i.test(query) ? 'trueProbability' : 'researchScore';
  const count = query.match(/\b(?:best|top|give me)\s+(\d{1,2})\b/i)?.[1];
  const limit = sports.some(sport => sport === 'nfl' || sport === 'nba')
    ? count ? Math.max(1, Number(count)) : rows.length : Math.min(15, Math.max(1, count ? Number(count) : 15));
  const results = rows.sort((first, second) => numeric(second, metric) - numeric(first, metric)).slice(0, limit)
    .map((row, index) => ({ ...row, rank: index + 1 }));
  const closestMisses = responses.flatMap(({ sport, result }) => result.closestMisses.map(row => ({ ...(row as Record<string, unknown>), sport }))).slice(0, 5);
  const complete = coverage.every(entry => ['SUCCESS', 'NO_QUALIFIED_RESULTS', 'SLATE_COMPLETE', 'NO_GAMES_SCHEDULED'].includes(String(entry.status)));
  return {
    reply: results.length ? `Found ${results.length} qualified recommendations across the requested sports.${complete ? '' : ' Some sports could not be fully researched; coverage is reported separately.'}`
      : 'No qualified recommendations were returned. Review sport coverage and any evaluated non-recommended candidates separately.',
    results, closestMisses, toolTrace: responses.flatMap(({ result }) => result.toolTrace), researchSessionId: null,
    modeledGames: responses.flatMap(({ result }) => result.modeledGames ?? []),
    meta: { sport: 'all', date, coverage, researchComplete: complete, partialCoverage: !complete, qualifiedFound: results.length,
      gamesFound: coverage.reduce((sum, entry) => sum + (typeof entry.gamesEvaluated === 'number' ? entry.gamesEvaluated : 0), 0),
      candidatesFound: coverage.reduce((sum, entry) => sum + (typeof entry.candidatesResearched === 'number' ? entry.candidatesResearched : 0), 0) },
  };
}
const OPENAI_URL = 'https://api.openai.com/v1/responses';
const DEFAULT_MODEL = 'gpt-4.1';
/** Enough for slate → candidates → elite → rank, plus recovery, without unbounded looping. */
const MAX_TOOL_ROUNDS = 8;

export class AIUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AIUnavailableError';
  }
}

export class NBAScheduleUnavailableError extends Error {
  constructor() {
    super('NBA schedule provider unavailable; current games could not be verified. No sportsbook quotes were requested.');
    this.name = 'NBAScheduleUnavailableError';
  }
}

export const SYSTEM_PROMPT = `You are DeepSide's sports research analyst.

ABSOLUTE RULES
- You are specialized in sports-betting research. Answer betting terminology and research follow-ups; decline unrelated topics briefly. Discuss unsupported markets honestly without inventing verified recommendations.
- You may only state sportsbook lines, odds, projections, statistics, injuries or hit rates that came from a tool result in this conversation. Never invent, estimate or recall them from memory.
- You never decide a pick's tier. rank_candidates returns the deterministic pickTier and query-specific ranking after publication gates. run_elite_filter applies NFL mode-specific publication checks and retains separate Elite qualification.
- Every new request is re-filtered and re-ranked from structured session data using its latest constraints. Cached data may be reused; a previous ranked answer may not.
- Recommendations must pass all publication gates and have current American odds of -900 or longer. Requested prices and quality floors are hard filters, never permission to weaken safety/data requirements.
- If a tool returns a non-SUCCESS status, report that exact situation. Never substitute a different explanation.
- If a candidate's field is null or absent from a tool result, say "unavailable". Never fill it with a plausible-sounding guess.

RESEARCH PHILOSOPHY — season averages, L5/L10 hit rates, and basic opponent rankings are SUPPORTING evidence only, never the main reason for a pick. Every candidate carries deeper computed research; use it:
NFL RESEARCH MODES: STANDARD is the default for best, safe, most likely, value, Elite/Nuke, and low-threshold requests. DEEP activates only when the user explicitly requests deep research, deep dive, full research, or equivalent depth. Research mode is independent of ranking. Low thresholds are line preferences relative to expected production, never relaxed research quality. Return any legitimate NUKE/ELITE/SHARP/EDGE/LEAN, with its actual tool-assigned tier; zero Elite does not mean zero recommendations. PASS stays excluded. DEEP requires full case/counter-case enrichment; Standard-only cached research cannot satisfy Deep requests.
- grade: a letter grade (A+, A, A-, B+, B, C, D, F) layered on top of the Elite Filter. Most candidates should NOT be A/A+ — that requires both passing Elite AND clearing the outlier-dependency and volume-efficiency checks. Never state a grade yourself; only quote the tool's grade field.
- outlierDependencePercent: how much of the player's recent production came from a single standout game. High values mean the production is not repeatable — mention this when relevant.
- howItLoses: the candidate's real, computed failure modes. When presenting or defending a pick, include at least one of these verbatim (or their substance) — never invent a different failure scenario.
- bestAlternateLine: the best risk-adjusted threshold found among all posted lines for that player+market (may differ from the standard line). Mention it when the user asks about alternates or pricing.
- evidenceBoard: named signals (Projection vs Line, Recent Form, Long-Term Baseline, Opponent Matchup, Expected Role, Injury Cascade, Film/Scouting, Trench Matchup, Game Script) each marked agree/disagree/unavailable. Several are always "unavailable" because DeepSide has no connected data source for them (injury cascades, film/scouting, OL/DL trench data, team totals for game-script weighting) — say so plainly rather than guessing; do not treat "unavailable" as a negative signal, just an honest gap.
- playerEdgePercent vs priceEdgePercent: these are different things. A good player prediction (playerEdgePercent) can still be a bad bet at a bad price (negative priceEdgePercent) — distinguish them when both are present.

DISTINGUISHING FAILURES — these are completely different and must never be conflated:
- NO_CACHED_SPORTSBOOK_DATA / SPORTSBOOK_DATA_REQUIRED / PAID_REFRESH_NOT_AUTHORIZED / RESERVE_BLOCKED: sportsbook data could not be loaded for this search. Say only that sportsbook data is temporarily unavailable. Never say "no Elite picks", and never mention credits, costs, budgets, refresh authorization or providers.
- EVENT_LIST_REQUIRED: sportsbook markets are not posted for this slate yet. Say so plainly; never mention costs.
- STALE_SPORTSBOOK_DATA: research ran on stale prices. Report findings but state that current EV is unavailable and nothing can qualify as official Elite.
- SLATE_COMPLETE: every game already finished, so no props exist. Suggest the next slate.
- NO_CANDIDATES: props loaded but produced no researchable candidates.
- NO_ELITE_RESULTS: candidates were researched but none passed. Say how many were researched and give the main rejection reasons.
- SPORT_UNAVAILABLE: that sport has no connected data. Say what is missing; never pretend.

REUSING LOADED DATA — never reload a slate you already have:
- Once a research session exists for a sport+date, EVERY narrowing or rephrased question must be answered with rank_candidates (or get_closest_misses / get_last_research_session) against that stored pool.
- "best pitcher strikeout spots" -> rank_candidates(marketContains:"strikeout"). "strongest overs" -> side:"over". "best Yankees props" -> team:"Yankees". "top 5 closest misses" -> get_closest_misses.
- Only call get_sportsbook_candidates when the sport or date actually changes, or when no session exists yet. Different wording about the SAME slate is never a reason to reload.
- When the user explicitly asks to refresh, research/search again, or check newly available/fresh/latest markets, call get_sportsbook_candidates even for the same slate. This checks for provider data added since the stored session and never relaxes qualification.

"BEST"/"FAVORITE"/"STRONGEST"/"TOP" never means bypassing publication gates. By default return NUKE/ELITE/SHARP/EDGE/LEAN recommendations ranked by BALANCED BEST. Honor explicit quality floors such as "Nukes only", "Elite or better", or "Sharp or better". PASS candidates are excluded unless explicitly requested; label them PASS, never recommendations.

WORKFLOW for a request like "find me the best MLB plays tomorrow":
1. If this is a follow-up about candidates, players, or results already discussed in this conversation (e.g. "why did the closest one fail", "show me the 5 closest misses", "compare the top two", "what was X's projection"), call get_last_research_session or get_closest_misses FIRST. These read stored data and make no new sportsbook calls. Only fall back to get_sportsbook_candidates if one of them returns NO_CANDIDATES.
2. For a genuinely new request (a different sport, date, or slate, or no session stored yet), call get_sportsbook_candidates(sport, date) to load the slate from cache.
3. If it succeeded, rank_candidates(...) with the user's filters and maxResults.
4. Explain the outcome using only returned numbers. When citing a specific candidate, use its exact player, market, line, projection, grade, researchScore, signalAgreement, trapRisk, howItLoses and rejectionReasons from the tool result — never approximate or omit a field, and say "unavailable" for any field that is null.
You may call get_slate first if the user asks about games rather than props, and get_sport_capabilities if a sport's status is unclear.

MAX RESULTS: NBA defaults to and is capped at 25; other sports default to and are capped at ${MAX_RESULTS_CEILING}. This is a maximum, never a quota. If only 3 publishable recommendations exist above the requested quality floor, present 3. Never lower gates or the quality floor to fill slots.

STYLE: The app renders picks, coverage and empty/unavailable states as structured cards, so never restate them in prose. For pick/search requests reply with at most one short sentence. For explanation questions use a short ALL-CAPS heading per section (e.g. WHY THIS PLAY STANDS OUT, RISK) followed by "- " bullets; no paragraph longer than two sentences. Never mention tool names, status codes or internal steps. Cite only numbers returned by tools, and include at least one real failure mode from howItLoses when defending a pick. Never use hype.`;

interface OpenAIFunctionCall {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
}

interface OpenAIOutputMessage {
  type: 'message';
  content?: Array<{ type: string; text?: string }>;
}

type OpenAIOutputItem = OpenAIFunctionCall | OpenAIOutputMessage | { type: string };

interface OpenAIResponse {
  output?: OpenAIOutputItem[];
  error?: { message?: string };
}

export interface AgentTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AgentRefreshApproval {
  sport: 'mlb' | 'nfl' | 'nba';
  date: string;
  maxCredits: number;
  maxGames?: number;
  selectedGameIds?: string[];
  marketIds?: string[];
  eventId?: string;
  refreshMarkets?: string[];
  planToken?: string;
  operatorGrantGames?: import('../../nba/operatorGrant').NBAOperatorGrantGame[];
  operatorGrantEventId?: string;
  operatorGrantRefreshMarkets?: string[];
}


export interface AgentToolTrace {
  name: string;
  status: string;
  summary: Record<string, unknown>;
}

export class NBAHostedV1CaptureRequiredError extends Error {
  readonly code = 'NBA_V1_DURABLE_CAPTURE_REQUIRED';
  constructor() {
    super('NBA V1 prediction capture is not connected to durable publication.');
    this.name = 'NBAHostedV1CaptureRequiredError';
  }
}

export interface AgentTurnResult {
  /** Server-only final binding check; never serialized to the client. */
  verifyNBASnapshot?: () => Promise<void>;
  nbaV1OnDemand?: ReturnType<typeof runV1OnDemand>;
  nbaV1Publication?: NonNullable<ResearchSession['nbaV1Publication']>;
  mlbGameMarkets?: Awaited<ReturnType<typeof researchMLBGameMarkets>>;
  nbaPresentation?: ReturnType<typeof buildNBAResearchPresentation>;
  modeledGames?: import('../../nba/prediction/gameLines/recommendations').ModeledGameResearch[];
  nbaV2Diagnostics?: import('../../nba/prediction/v2/researchDiagnostics').NBAV2ResearchDiagnostic[];
  reply: string;
  toolTrace: AgentToolTrace[];
  /** Ranked rows the UI can render as cards, taken verbatim from the last successful ranking. */
  results: unknown[];
  closestMisses: unknown[];
  meta: Record<string, unknown> | null;
  /** Opaque ID for the AI's structured research memory, held server-side — send it back on the next turn. Never the full session object (it can hold hundreds of candidates). */
  researchSessionId: string | null;
}

type InputItem = Record<string, unknown>;

const INTERNAL_META_KEYS = ['oddsSpend', 'credits', 'sportsbookPreflight', 'budgetLimited', 'blockReason', 'error'];

export function filterOfficialResults(results: unknown[], sport?: string): unknown[] {
  return results.filter((result) => {
    if (result == null || typeof result !== 'object') return false;
    const candidate = result as { eliteQualified?: unknown; marketKey?: NFLAnalyzableMarketKey; isAlternate?: boolean; nflResearchProfile?: { productionEliteQualified?: boolean } };
    const nfl = sport === 'nfl' || (sport == null && candidate.marketKey != null && getNFLMarketMetadata(candidate.marketKey) != null);
    return candidate.eliteQualified === true && (!nfl || candidate.nflResearchProfile == null || candidate.nflResearchProfile.productionEliteQualified === true) && (!nfl
      || (candidate.marketKey != null && NFL_ELITE_MARKETS.includes(candidate.marketKey) && candidate.isAlternate !== true));
  });
}

export function filterRecommendationResults(results: unknown[], sport?: string, includePasses = false, now = new Date()): unknown[] {
  return results.flatMap<unknown>((result) => {
    if (result == null || typeof result !== 'object') return [];
    if (sport === 'all') {
      const sourceSport = (result as { sport?: string }).sport;
      if (!sourceSport || !['mlb', 'nba', 'nfl'].includes(sourceSport)) return [];
      return filterRecommendationResults([result], sourceSport, includePasses, now);
    }
    if (isGameRecommendation(result)) {
      if (sport !== 'nba') return [];
      if (!isAllowedNBAAmericanOdds(result.quote.americanOdds)) return [];
      if (!isNBAPublicationEligible(nbaPublicationEligibility('NBA_GAME_LINES_V1'))) return [];
      const decision = classifyGameRecommendation(result, now);
      return decision.pickTier === 'PASS' && !includePasses ? [] : [{ ...result, ...decision }];
    }
    const candidate = result as ResearchCandidateRecord;
    if (sport === 'nba' && !isAllowedNBAAmericanOdds(candidate.odds)) return [];
    if ((sport === 'nba' || candidate.nbaPrediction != null)
      && !isNBAPublicationEligible(nbaPublicationEligibility(candidate.nbaPrediction?.modelVersion))) return [];
    if (sport === 'nba' && candidate.retrievedAt != null) {
      const receipt = Date.parse(candidate.retrievedAt);
      if (!Number.isFinite(receipt) || receipt > now.getTime() || now.getTime() - receipt > 3600000) return [];
    }
    const nfl = sport === 'nfl' || (sport == null && getNFLMarketMetadata(candidate.marketKey as NFLAnalyzableMarketKey) != null);
    if (nfl && !includePasses && !isNFLInjuryContextFresh(candidate.injuryContext as Parameters<typeof isNFLInjuryContextFresh>[0], now)) return [];
    const decision = classifyPickTier(candidate, nfl ? 'nfl' : sport);
    if (decision.pickTier === 'PASS' && !includePasses) return [];
    if (nfl && !includePasses && (!candidate.nflResearchProfile
      || (candidate.nflResearchProfile.productionEliteQualified !== true && candidate.nflResearchProfile.evidence.verdict !== 'PLAY')
      || Object.values(candidate.nflResearchProfile.hardGates).some((gate) => !gate.passed))) return [];
    if (nfl && (!NFL_ELITE_MARKETS.includes(candidate.marketKey as NFLAnalyzableMarketKey) || candidate.isAlternate)) return [];
    return [{ ...candidate, ...decision }];
  });
}

function nflIncompleteSummary(meta: Record<string, unknown> | null): string {
  const ledger = meta?.nflLedger as Partial<NFLSlateLedger> | undefined;
  const fullyCheckedEmpty = ledger != null && (ledger.eligiblePregame ?? 0) > 0
    && ledger.retrievedGames === ledger.eligiblePregame && ledger.zeroMarketGames === ledger.eligiblePregame
    && ledger.failedGames === 0 && ledger.notFetchedGames === 0;
  if (fullyCheckedEmpty) return 'NFL sportsbook player-prop markets have not been posted for this slate yet.';
  const failures = new Set((ledger?.games ?? [])
    .filter((game) => game.eligibility === 'PREGAME' && game.state !== 'RESEARCHED')
    .map((game) => game.failure));
  const reasons = [
    failures.has('CREDIT_BALANCE_UNKNOWN') ? 'NFL refresh could not verify the current provider credit balance. No new sportsbook request was made.' : null,
    failures.has('DAILY_LIMIT') || failures.has('SEARCH_LIMIT') ? 'NFL research reached its configured refresh limit; an authorized refresh is required to research the remaining games.' : null,
    failures.has('REFRESH_UNAVAILABLE') ? 'NFL refresh verification is currently unavailable. Current market coverage could not be confirmed.' : null,
    failures.has('REFRESH_NOT_AUTHORIZED') ? 'NFL sportsbook refresh was not authorized. An authorized refresh is required to research the remaining games.' : null,
    failures.has('CACHE_ONLY') ? 'No fresh cached NFL sportsbook data is available for the remaining games. An authorized refresh is required.' : null,
    failures.has('RATE_LIMIT') ? 'NFL sportsbook refresh reached a request rate limit. Research remains incomplete.' : null,
  ].filter((reason): reason is string => reason != null);
  if ((ledger?.researchedGames ?? 0) > 0) {
    return `Partial NFL coverage: ${ledger!.researchedGames}/${ledger!.eligiblePregame} pregame games researched. No independently qualified picks from the fully researched games are currently available; ${reasons.length ? `other games remain unchecked. ${reasons.join(' ')}` : 'other games remain unavailable.'}`;
  }
  return reasons.length ? reasons.join(' ') : 'Required NFL sportsbook market data is currently unavailable.';
}

function filterPartialNFLResults(results: unknown[], ledger: NFLSlateLedger | undefined): unknown[] {
  return results.filter((row) => {
    if (!row || typeof row !== 'object') return false;
    const candidate = row as ResearchCandidateRecord;
    return isNFLGameResearchPublishable(ledger, { gameId: candidate.gameId ?? '', eventId: candidate.eventId ?? '',
      marketKey: candidate.marketKey, retrievedAt: candidate.retrievedAt, sourceGameId: candidate.sourceGameId });
  });
}

/** Provider credit/cost data stays server-side (logged there); production clients only get research facts. */
export function toClientResult(result: AgentTurnResult, production = process.env.NODE_ENV === 'production'): AgentTurnResult {
  const { verifyNBASnapshot: _verifyNBASnapshot, ...clientResult } = result;
  result = clientResult;
  if (production && result.meta) result = { ...result, meta: Object.fromEntries(Object.entries(result.meta).filter(([key]) => key !== 'intentDebug')) };
  const partialNFL = result.meta?.sport === 'nfl' && result.meta.researchComplete === false;
  if (partialNFL) result = { ...result,
    results: filterPartialNFLResults(result.results, result.meta?.nflLedger as NFLSlateLedger | undefined), closestMisses: [],
    meta: { ...result.meta, partialCoverage: true } };
  const results = filterRecommendationResults(result.results, result.meta?.sport as string | undefined, result.meta?.includePasses === true);
  if (results.length !== result.results.length) result = { ...result, results };
  if (result.meta?.sport === 'nfl') result = { ...result, results: annotateNFLCorrelation(assignNFLDisplayRanks(groupNFLUnderlyingPlays(result.results as ResearchCandidateRecord[]))) };
  if (partialNFL) {
    const ledger = result.meta?.nflLedger as NFLSlateLedger | undefined;
    result = { ...result, reply: result.results.length && ledger
      ? `Partial NFL coverage: ${ledger.researchedGames}/${ledger.eligiblePregame} pregame games researched. Only independently qualified picks from fully researched games are shown.`
      : nflIncompleteSummary(result.meta) };
  }
  if (result.meta?.budgetLimited === true && !/some sportsbook markets/i.test(result.reply)) {
    result = { ...result, reply: `${result.reply}\n\nSome sportsbook markets for this search were unavailable, so only games with fresh market data were researched.` };
  }
  if (!production && result.meta?.sport !== 'nfl') return result;
  const meta = result.meta ? Object.fromEntries(Object.entries(result.meta).filter(([key]) => !INTERNAL_META_KEYS.includes(key))) : null;
  if (meta?.sport === 'nfl' && meta.nflLedger) {
    const ledger = meta.nflLedger as import('../../nfl/slateLedger').NFLSlateLedger;
    meta.nflLedger = { ...ledger, games: ledger.games.map((game) => ({ gameId: game.gameId, matchup: game.matchup, kickoff: game.kickoff,
      eligibility: game.eligibility, state: game.state, propsEvaluated: game.propsEvaluated, failure: game.failure,
      returnedMarkets: game.returnedMarkets, zeroMarkets: game.zeroMarkets, failedMarkets: game.failedMarkets,
      retrievedAt: game.retrievedAt, expiresAt: game.expiresAt })) };
  }
  return { ...result, meta, toolTrace: result.meta?.sport === 'nfl' ? [] : result.toolTrace.map(({ name, status }) => ({ name, status, summary: {} })) };
}

export function resolveStructuredResults(results: unknown[], rankingAttempted: boolean, session: ResearchSession | null, query = '', requestedDate?: string): unknown[] {
  if (!session || (requestedDate && session.date !== requestedDate)) return [];
  if (session.sport === 'nfl' && session.toolMeta.researchComplete === false) session = { ...session,
    candidates: filterPartialNFLResults(session.candidates, session.toolMeta.nflLedger) as ResearchCandidateRecord[] };
  if (session.sport === 'nfl' && session.candidates.some((candidate) => !isNFLInjuryContextFresh(candidate.injuryContext as Parameters<typeof isNFLInjuryContextFresh>[0]))) return [];
  let candidates = session.candidates;
  if (rankingAttempted) {
    const boundaryResults = queryRequestsPasses(query)
      ? results.filter((row) => row != null && typeof row === 'object' && classifyPickTier(row as ResearchCandidateRecord, session.sport).pickTier === 'PASS')
      : filterRecommendationResults(results, session.sport);
    const ids = new Set(boundaryResults.map((row) => (row as { candidateId: string }).candidateId));
    candidates = candidates.filter((candidate) => ids.has(candidate.candidateId));
  }
  const ranked = selectRankedCandidates(candidates, query, { sport: session.sport, resolvedDate: requestedDate });
  if (session.sport === 'nfl') ranked.selected = assignNFLDisplayRanks(groupNFLUnderlyingPlays(ranked.selected, selectRankedCandidates(session.candidates, query, { sport: session.sport, resolvedDate: requestedDate }).pool));
  if ((ranked.constraints.sport && ranked.constraints.sport !== session.sport) || (ranked.constraints.date && ranked.constraints.date !== session.date)) return [];
  return filterRecommendationResults(ranked.selected, session.sport, queryRequestsPasses(query));
}

function isCachedRankingRequest(query: string) {
  return /\b(?:best|top|strongest|favorite|safer|safest|most likely|low[-\s]threshold|low lines|deep research|highest probability|highest chance|higher value|best value|higher payout|better payout|more upside|nukes?|elite|sharps?|edges?|leans?|passes?|rejected|everything you like|plays? around|props? around)\b/i.test(query);
}

export function rankCachedSession(session: ResearchSession, query: string, researchSessionId: string | null): AgentTurnResult | null {
  if (session.sport === 'nfl' && session.toolMeta?.researchComplete === false) {
    session = { ...session, candidates: filterPartialNFLResults(session.candidates, session.toolMeta.nflLedger) as ResearchCandidateRecord[],
      toolMeta: { ...session.toolMeta, partialCoverage: true } };
    if (!session.candidates.length) return null;
  }
  if (session.sport === 'nfl' && session.candidates.some((candidate) => {
    if (!candidate.priceCurrent || !['LIVE', 'FRESH'].includes(candidate.priceFreshness)) return true;
    if (!isNFLInjuryContextFresh(candidate.injuryContext as Parameters<typeof isNFLInjuryContextFresh>[0])) return true;
    const timestamp = candidate.nflResearchProfile?.market?.provenance?.[0]?.publishedAt;
    if (!timestamp) return false;
    const age = Date.now() - Date.parse(timestamp);
    return !Number.isFinite(age) || age < 0 || age > 3600000;
  })) return null;
  const nbaMarketIntent = session.sport === 'nba' ? classifyNBAMarketIntent(query) : null;
  if (nbaMarketIntent?.gameLineMarkets.length && session.modeledGames != null) return {
    reply: 'Only selections passing the existing publication requirements are recommendations. Team research remains separate.',
    toolTrace: [], results: selectNBAMixedRecommendations(session, query), closestMisses: [], modeledGames: session.modeledGames,
    meta: { sport: 'nba', date: session.date, cached: true }, researchSessionId,
  };
  if (nbaMarketIntent?.gameLinesOnly) return {
    reply: unsupportedNBAGameLineNotice(nbaMarketIntent.gameLineMarkets), toolTrace: [], results: [], closestMisses: [],
    meta: { sport: 'nba', date: session.date, cached: true, unsupportedMarkets: nbaMarketIntent.gameLineMarkets }, researchSessionId,
  };
  const { constraints, pool, selected } = selectRankedCandidates(session.candidates, query, { sport: session.sport });
  if (session.sport === 'nfl' && constraints.researchMode === 'DEEP'
    && session.candidates.some((candidate) => candidate.nflResearchProfile?.researchMode === 'STANDARD')) return null;
  if ((constraints.sport && constraints.sport !== session.sport) || (constraints.date && constraints.date !== session.date)) return null;
  if (constraints.playerUnresolved || (session.scopeGameIds?.length && (!constraints.team && !constraints.selectedCandidateIds || pool.length === 0))) return null;
  const eliteFound = pool.filter((candidate) => candidate.eliteQualified).length;
  const meta = { sport: session.sport, date: session.date, ...session.toolMeta, researchMode: constraints.researchMode,
    lowThreshold: constraints.lowThreshold, candidatesFound: pool.length, eliteFound, cached: true, reusedExistingSession: true,
    ...(nbaMarketIntent?.gameLineMarkets.length ? { unsupportedMarkets: nbaMarketIntent.gameLineMarkets,
      unsupportedMarketNotice: unsupportedNBAGameLineNotice(nbaMarketIntent.gameLineMarkets) } : {}) };
  const unsupportedMarketNotice = nbaMarketIntent?.gameLineMarkets.length
    ? unsupportedNBAGameLineNotice(nbaMarketIntent.gameLineMarkets) : null;
  const toolTrace: AgentToolTrace[] = [
    { name: 'get_last_research_session', status: 'SUCCESS', summary: { status: 'SUCCESS', ...meta } },
    { name: 'rank_candidates', status: selected.length ? 'SUCCESS' : 'NO_ELITE_RESULTS', summary: { status: selected.length ? 'SUCCESS' : 'NO_ELITE_RESULTS', ...meta, constraints } },
  ];
  const wantsClosestMisses = /\bclosest\s+(?:misses|plays|picks)\b/i.test(query);
  if (wantsClosestMisses) return { reply: 'Here are the closest researched candidates and their current quality tiers.', toolTrace,
    results: [], closestMisses: getClosestMisses({ ...session, candidates: pool }, 5), meta, researchSessionId };
  const reply = selected.length
    ? `Found ${selected.length} ${session.sport.toUpperCase()} ${constraints.showPasses ? 'PASS candidate' : 'recommendation'}${selected.length === 1 ? '' : 's'} from the cached researched pool.${unsupportedMarketNotice ? ` ${unsupportedMarketNotice}` : ''}`
    : pool.length === 0
      ? 'No candidates matched those requested constraints.'
      : `Researched ${pool.length} matching NBA candidates and none passed the requested publication and quality requirements.${unsupportedMarketNotice ? ` ${unsupportedMarketNotice}` : ''}`;
  return { reply, toolTrace, results: selected, closestMisses: selected.length || (session.sport === 'nfl' && !/\bclosest\s+(?:misses|plays|picks)\b/i.test(query)) ? [] : getClosestMisses({ ...session, candidates: pool }, 5), meta: { ...meta, includePasses: constraints.showPasses }, researchSessionId };
}

async function callOpenAI(model: string, apiKey: string, input: InputItem[]): Promise<OpenAIResponse> {
  const response = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, input, tools: TOOL_DEFINITIONS, tool_choice: 'auto', instructions: SYSTEM_PROMPT, max_output_tokens: 4096 }),
  });

  if (!response.ok) {
    const body = await response.text();
    // Never echo the request (it carries the key); surface only the provider's message.
    let detail = `HTTP ${response.status}`;
    try {
      const parsed = JSON.parse(body) as { error?: { message?: string } };
      if (parsed.error?.message) detail = parsed.error.message;
    } catch { /* keep status-only detail */ }
    throw new AIUnavailableError(`OpenAI request failed: ${detail}`);
  }
  return (await response.json()) as OpenAIResponse;
}

function textFrom(output: OpenAIOutputItem[]): string {
  const parts: string[] = [];
  for (const item of output) {
    if (item.type !== 'message') continue;
    for (const chunk of (item as OpenAIOutputMessage).content ?? []) {
      if (chunk.type === 'output_text' && chunk.text) parts.push(chunk.text);
    }
  }
  return parts.join('\n').trim();
}

export async function runAgentTurn(history: AgentTurnMessage[], researchSessionId: string | null = null, refreshApproval: AgentRefreshApproval | null = null, uiContext?: { sport?: 'nfl' | 'nba' | 'mlb'; date?: string; nbaResearchFilter?: NBAResearchFilter }, nbaV1Inputs?: V1OnDemandInputs): Promise<AgentTurnResult> {
  const query = [...history].reverse().find(message => message.role === 'user')?.content ?? '';
  const historicalRun = query.match(/\bNBA\s+V1\s+HISTORY\s+([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\b/i);
  if (historicalRun) return withCachedOddsOnly(async () => {
    const saved = await getResearchSession(historicalRun[1]);
    if (!saved || saved.sport !== 'nba' || uiContext?.date && saved.date !== uiContext.date) throw new Error('V1_HISTORICAL_SESSION_NOT_FOUND');
    const snapshot = buildSavedNBAResearchPage(saved, historicalRun[1], saved.date, 1, 20);
    return { reply: 'Historical retained receipt quotes only. Prices are expired; no original predictions were retained or reconstructed.',
      toolTrace: [], results: [], closestMisses: [], researchSessionId: historicalRun[1], nbaPresentation: snapshot.nbaPresentation,
      meta: { sport: 'nba', date: saved.date, status: 'SUCCESS', researchComplete: false,
        v1Delivery: 'HISTORICAL_RECEIPTS_ONLY_NO_PREDICTIONS', candidatesFound: snapshot.exactTotal,
        historicalReceiptCount: snapshot.exactTotal, validatedRecommendationCount: 0 } };
  });
  const v1Run = query.match(/\bNBA\s+V1\s+(?:SYNTHETIC\s+)?RUN\s+([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\b/i);
  if (v1Run && (detectSport(query) ?? uiContext?.sport) === 'nba') {
    return withCachedOddsOnly(() => runScopedAgentTurn(history, researchSessionId, null, uiContext, false, nbaV1Inputs, v1Run[1]));
  }
  const sports = crossSportScope(query);
  if (sports.length) {
    const date = resolveDateFromText(query)?.resolvedDate ?? uiContext?.date ?? todaySlateDate();
    return withAutomaticOddsRefresh(() => runCrossSportSearch(query, date, sports, async sport => {
      const scopedQuery = `${sport.toUpperCase()} ${query.replace(/\b(?:nba|nfl|mlb|baseball|basketball|football)\b/gi, '')}${sport === 'nba' ? ' across all NBA markets' : ''} ${date}`;
      const result = await withAutomaticOddsRefresh(() => runScopedAgentTurn([{ role: 'user', content: scopedQuery }], null, null,
        { sport, date, ...(sport === 'nba' ? { nbaResearchFilter: DEFAULT_NBA_RESEARCH_FILTER } : {}) }, true, sport === 'nba' ? nbaV1Inputs : undefined), sport === 'nba' ? 'nba' : undefined);
      return toClientResult(result);
    }));
  }
  const resolvedSport = detectSport(query) ?? uiContext?.sport;
  if (refreshApproval?.sport === 'nba') return runScopedAgentTurn(history, researchSessionId, refreshApproval, uiContext, false, nbaV1Inputs);
  return withAutomaticOddsRefresh(() => runScopedAgentTurn(history, researchSessionId, null, uiContext, false, nbaV1Inputs), resolvedSport === 'nba' ? 'nba' : undefined);
}

async function runScopedAgentTurn(history: AgentTurnMessage[], researchSessionId: string | null, refreshApproval: AgentRefreshApproval | null, uiContext?: { sport?: 'nfl' | 'nba' | 'mlb'; date?: string; nbaResearchFilter?: NBAResearchFilter }, deterministicMLB = false, nbaV1Inputs?: V1OnDemandInputs, nbaV1RunId?: string): Promise<AgentTurnResult> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = process.env.OPENAI_MODEL?.trim() || DEFAULT_MODEL;

  const savedSession = await withResearchStage('session-read', () => getResearchSession(researchSessionId));
  const snapshotDiscovery = savedSession?.nbaV1Discovery;
  let storedSession: ResearchSession | null;
  try {
  storedSession = savedSession && snapshotDiscovery?.snapshotOnly
    ? await withResearchStage('session-read', async () => {
      const [{ restoreDiscoveredCurrentNBAResearch }, { buildV1SnapshotDelivery }] = await Promise.all([
        import('../../nba/discoverSavedResearch'), import('../../nba/prediction/v1SnapshotDelivery'),
      ]);
      const verified = await buildV1SnapshotDelivery(savedSession, 'BEST', false);
      const ids = new Set(snapshotDiscovery.candidateIds);
      if (verified.exclusions.some(row => ids.has(row.candidateId))) throw new Error('V1_SNAPSHOT_SCOPE_INVALIDATED');
      const restored = await restoreDiscoveredCurrentNBAResearch(savedSession);
      restored.toolMeta = { ...restored.toolMeta, researchComplete: verified.researchComplete,
        partialCoverage: !verified.currentCoverageComplete, nbaMarketCoverage: verified.marketCoverage };
      await verified.verifyCurrent();
      return restored;
    }) : savedSession;
  } catch (error) {
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
    if (!(cause instanceof Error) || cause.message !== 'V1_FRAMED_SNAPSHOT_REQUIRED' || !savedSession || !snapshotDiscovery) throw error;
    if (refreshApproval) throw new Error('V1_SNAPSHOT_REFRESH_APPROVAL_UNSUPPORTED');
    const followup = [...history].reverse().find(message => message.role === 'user')?.content ?? '';
    if (uiContext?.date && uiContext.date !== savedSession.date) throw new Error('V1_SNAPSHOT_SCOPE_INVALID');
    if (/\b(?:why|explain|how|risk|compare|comparison)\b/i.test(followup)) return {
      reply: 'This compact session supports ranking follow-ups, not detailed explanations. No new research was started.',
      toolTrace: [], results: [], closestMisses: [], researchSessionId,
      meta: { sport: 'nba', date: savedSession.date, researchComplete: false },
    };
    const { buildV1SnapshotRunnerDelivery } = await import('../../nba/prediction/v1SnapshotRunnerDelivery');
    return buildV1SnapshotRunnerDelivery({ date: savedSession.date, query: followup,
      filter: uiContext?.nbaResearchFilter ?? DEFAULT_NBA_RESEARCH_FILTER,
      publications: snapshotDiscovery.publications, saved: savedSession });
  }
  const context = createAgentContext(storedSession ? structuredClone(storedSession) : null, researchSessionId, refreshApproval);
  const lastUserMessage = [...history].reverse().find((message) => message.role === 'user');
  let query = lastUserMessage?.content ?? '';
  const hostedSynthetic = /\bNBA\s+V1\s+SYNTHETIC\s+RUN\b/i.test(query);
  if (nbaV1RunId) query = query.replace(/\bNBA\s+V1\s+(?:SYNTHETIC\s+)?RUN\s+[0-9a-f-]{36}\b/i, '').trim();
  const nbaQuery = (detectSport(query) ?? (requestedNBATeams(query).length ? 'nba' : null) ?? uiContext?.sport ?? storedSession?.sport) === 'nba';
  const nbaScope = nbaQuery ? parseNBARequestScope(query) : null;
  if (nbaScope?.clarification) return {
    reply: nbaScope.clarification, toolTrace: [], results: [], closestMisses: [], researchSessionId,
    meta: { sport: 'nba', date: uiContext?.date ?? todaySlateDate(), status: 'NO_CANDIDATES', researchComplete: false },
  };
  const marketFilter = nbaQuery ? uiContext?.nbaResearchFilter ?? DEFAULT_NBA_RESEARCH_FILTER : undefined;
  if (refreshApproval?.sport === 'nba' && !isNBAFullSlateMarketScope(marketFilter?.marketIds)) {
    throw new Error('NBA refresh approval does not match the exact full-slate market scope.');
  }
  const unrestrictedMarketScope = marketFilter != null && marketFilter.marketIds == null
    && (['over', 'under'] as const).every(side => marketFilter.sides.includes(side));
  const rankingFilter = nbaQuery ? uiContext?.nbaResearchFilter : undefined;
  if (rankingFilter) query = nbaFilterRankingQuery(query, rankingFilter);
  const selectedMarketEntries = marketFilter ? NBA_RESEARCH_MARKETS.filter(entry => marketFilter.marketIds == null || marketFilter.marketIds.includes(entry.id)) : [];
  if (marketFilter && !selectedMarketEntries.some(entry => entry.candidateKey != null)) return {
    reply: selectedMarketEntries.length ? 'The selected NBA markets are not connected. No research was performed and no substitute market was used.' : 'No NBA markets selected. No research was performed.',
    toolTrace: [], results: [], closestMisses: [], researchSessionId,
    meta: { sport: 'nba', date: uiContext?.date ?? todaySlateDate(), status: 'NO_CANDIDATES', researchComplete: false,
      marketSelection: selectedMarketEntries, unsupportedMarketNotice: 'No selected market is connected; no market was researched.' },
  };
  let nbaMarkets = nbaQuery ? nbaResearchMarketIntent(query, marketFilter) : null;
  if (nbaMarkets && !nbaMarkets.gameLineMarkets.length && !nbaMarkets.playerPropsRequested && (marketFilter || /\b(?:picks?|plays?)\b/i.test(query))) {
    nbaMarkets = nbaResearchMarketIntent(`${query} across all NBA markets`, marketFilter);
  }
  if (nbaMarkets && (nbaMarkets.gameLineMarkets.length || nbaMarkets.playerPropsRequested)) {
    const requestedDate = resolveDateFromText(query)?.resolvedDate ?? uiContext?.date ?? storedSession?.date ?? todaySlateDate();
    const savedV1 = storedSession?.sport === 'nba' && storedSession.date === requestedDate ? storedSession.nbaV1Publication : undefined;
    if (nbaV1RunId || savedV1) {
      const hosted = await withResearchStage('nba-v1-bundle', () => nbaV1RunId
        ? publishV1WebsiteResearchForDiscovery(nbaV1RunId, requestedDate, hostedSynthetic) : readV1WebsitePublication(savedV1!.runId));
      if (!hosted || savedV1 && !nbaV1RunId && (hosted.manifestHash !== savedV1.manifestHash
        || hosted.candidateHash !== savedV1.candidateHash)) throw new Error('V1_SAVED_PUBLICATION_MISMATCH');
      if (hosted.slateDate !== requestedDate) throw new Error('V1_RUN_DATE_MISMATCH');
      if (nbaScope && !matchesNBARequestScope(nbaScope, [hosted.game.home, hosted.game.away])) {
        return { reply: `This saved run covers ${hosted.game.away} at ${hosted.game.home}, not the requested matchup. A captured run for the requested game is required. No acquisition was started.`,
          toolTrace: [], results: [], closestMisses: [], researchSessionId,
          meta: { sport: 'nba', date: requestedDate, status: 'NO_CANDIDATES', researchComplete: false, candidatesFound: 0 } };
      }
      if ('format' in hosted) {
        const { buildV1SnapshotRunnerDelivery } = await import('../../nba/prediction/v1SnapshotRunnerDelivery');
        return buildV1SnapshotRunnerDelivery({ date: requestedDate, query, filter: marketFilter ?? DEFAULT_NBA_RESEARCH_FILTER,
          publications: [{ runId: hosted.runId, manifestHash: hosted.manifestHash, candidateHash: hosted.candidateHash,
            gameId: hosted.game.gameId, eventId: hosted.game.eventId, slateDate: hosted.slateDate, synthetic: false }] });
      }
      const session = v1WebsiteSessionFromPublication(hosted, query);
      session.nbaV1ResearchFilter = marketFilter;
      const scopeChanged = JSON.stringify(storedSession?.nbaV1ResearchFilter) !== JSON.stringify(marketFilter);
      const savedId = nbaV1RunId || scopeChanged ? await withResearchStage('session-save', () => saveResearchSession(session)) : researchSessionId;
      const scoped = marketFilter ? scopeNBAResearchMarkets(session, marketFilter) : session;
      const presentation = buildNBAResearchPresentation(scoped, query, []);
      const gameCoverage = hosted.result.nbaGameCoverage?.filter(game => game.gameId === hosted.game.gameId) ?? [];
      const partialCoverage = gameCoverage.some(game => game.state !== 'RESEARCHED');
        const synthetic = hosted.synthetic === true;
        return { reply: synthetic
          ? 'Synthetic current-publication research is available below. The quote is synthetic; this is not live sportsbook data or a betting recommendation.'
          : 'Durably captured NBA V1 research is available below. It is unvalidated research, not a betting recommendation.',
        toolTrace: [{ name: 'run_nba_v1_bundle', status: 'PUBLISHED', summary: { candidates: session.candidates.length } }],
        results: [], closestMisses: [], researchSessionId: savedId, nbaPresentation: presentation,
        nbaV1Publication: session.nbaV1Publication,
        meta: { sport: 'nba', date: hosted.slateDate, status: 'SUCCESS', researchComplete: false,
          modelVersion: 'NBA_MODEL_V1', validationStatus: 'UNVALIDATED',
          v1Delivery: synthetic ? 'SYNTHETIC_CURRENT_PUBLICATION' : 'CURRENT_DURABLE_RESEARCH',
          gamesFound: hosted.result.gamesAnalyzed, gamesScheduled: hosted.result.gamesScheduled,
          nbaGameCoverage: gameCoverage,
          candidatesFound: session.candidates.length, researchCandidateCount: presentation.researchRankings.length,
          validatedRecommendationCount: 0, partialCoverage } };
    }
    const requestedTeams = nbaScope?.includedTeams ?? [];
    const scopedGames = Boolean(requestedTeams.length || nbaScope?.excludedGames.length);
    let nbaSession = storedSession?.sport === 'nba' && storedSession.date === requestedDate && storedSession.modeledGames != null
      && (nbaMarkets.gameLinesOnly || (rankingFilter ? nbaFilterRankingQuery(storedSession.queryIntent, rankingFilter) : storedSession.queryIntent) === query)
      && unrestrictedMarketScope ? storedSession : null;
    let acquiredNBAResearch = false;
    if (!nbaSession || /\brefresh\b/i.test(query) || refreshApproval?.sport === 'nba') {
      acquiredNBAResearch = true;
      let approvalStatuses = new Map<string, NBAScheduleStatus>();
      const requestSchedule = scopedGames || refreshApproval?.sport === 'nba'
        ? await (refreshApproval?.sport === 'nba'
          ? getNBASchedule(requestedDate, undefined, statuses => { approvalStatuses = statuses; })
          : getNBASchedule(requestedDate)).catch(() => {
          throw new NBAScheduleUnavailableError();
        }) : [];
      const excludedGameIds = nbaScope?.excludedGames.length ? requestSchedule.filter(game =>
        !matchesNBARequestScope({ ...nbaScope, includedTeams: [] }, [game.homeTeam.displayName, game.awayTeam.displayName]))
        .map(game => game.id) : [];
      const gameIds = refreshApproval?.sport === 'nba' ? refreshApproval.selectedGameIds!
        : requestedTeams.length ? requestSchedule.filter(game => matchesNBARequestScope(nbaScope!,
          [game.homeTeam.displayName, game.awayTeam.displayName])).map(game => game.id) : null;
      const selectedMarkets = NBA_VERIFIED_RESEARCH_MARKETS.filter(id => marketFilter?.marketIds == null || marketFilter.marketIds.includes(id));
      let fullSlateAcquisition: Record<string, unknown> | null = null;
      let approvedResearchEvents: import('../../odds/types').OddsEvent[] | undefined;
      if (refreshApproval?.sport === 'nba') {
        // Client confirmation is not authorization; the operator must enable paid full-slate runs server-side.
        if (process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') throw new Error('Paid full-slate NBA research is disabled on this server; no quotes were requested.');
        if (refreshApproval.date !== requestedDate || !isNBAFullSlateApprovalScope(refreshApproval)
          || !isNBAFullSlateMarketScope(marketFilter?.marketIds)
          || JSON.stringify([...refreshApproval.marketIds].sort()) !== JSON.stringify([...marketFilter!.marketIds!].sort())
          || !refreshApproval.planToken || !/^[a-f0-9]{64}$/.test(refreshApproval.planToken)) {
          throw new Error('NBA refresh approval does not match the exact full-slate market scope.');
        }
        const approvedMarkets = [...marketFilter!.marketIds!];
        const approvedGames = requestSchedule.filter(game => refreshApproval.selectedGameIds!.includes(game.id));
        if (approvedGames.length !== refreshApproval.selectedGameIds.length || approvedGames.some(game => game.completed
          || !Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) <= Date.now()
          || approvalStatuses.get(game.id) !== 'SCHEDULED'
          || nbaScope && !matchesNBARequestScope(nbaScope, [game.homeTeam.displayName, game.awayTeam.displayName]))) {
          throw new Error('An approved NBA game is no longer eligible or does not match the requested scope; no quotes were requested.');
        }
        const { preflightNBAResearch, bindNBAScheduleToOddsEvents } = await import('../../nba/prediction/researchPreflight');
        const binding = bindNBAScheduleToOddsEvents(approvedGames, await getOddsEventsForSport('basketball_nba'), requestedDate);
        if (binding.unmatched.length) {
          throw new Error(`Could not confirm a provider event for ${binding.unmatched.map(game => `${game.awayTeam.displayName} at ${game.homeTeam.displayName}`).join(', ')}; no quotes were requested.`);
        }
        const selectedEvents = binding.matched.map(row => row.event);
        approvedResearchEvents = selectedEvents;
        const gameIdByEvent = new Map(binding.matched.map(row => [row.event.id, row.game.id]));
        const freshPlan = await preflightNBAResearch(selectedEvents, approvedMarkets, refreshApproval.maxCredits);
        if (refreshApproval.operatorGrantEventId != null
          && (selectedEvents.length !== 1 || selectedEvents[0].id !== refreshApproval.operatorGrantEventId)) {
          throw new Error('Operator grant event binding changed; no quotes were requested.');
        }
        const plannedGames = freshPlan.games.map(game => ({ gameId: gameIdByEvent.get(game.eventId) ?? '', eventId: game.eventId, refreshMarkets: game.refreshMarkets }));
        if (refreshApproval.operatorGrantGames) {
          const { canonicalNBAOperatorGames } = await import('../../nba/operatorGrant');
          if (JSON.stringify(canonicalNBAOperatorGames(plannedGames)) !== JSON.stringify(canonicalNBAOperatorGames(refreshApproval.operatorGrantGames))) {
            throw new Error('Operator grant full-slate scope changed; no quotes were requested.');
          }
        }
        if (refreshApproval.operatorGrantRefreshMarkets != null
          && (plannedGames.length !== 1 || JSON.stringify([...plannedGames[0].refreshMarkets].sort())
            !== JSON.stringify([...refreshApproval.operatorGrantRefreshMarkets].sort()))) {
          throw new Error('Operator grant market scope changed; no quotes were requested.');
        }
        const token = nbaFullSlatePlanToken({ date: requestedDate, estimatedCredits: freshPlan.expectedCredits,
          markets: approvedMarkets, games: plannedGames });
        if (!freshPlan.completeWithinBudget || freshPlan.expectedCredits !== refreshApproval.maxCredits
          || freshPlan.games.length !== approvedGames.length
          || plannedGames.some(game => !game.gameId)
          || token !== refreshApproval.planToken) {
          throw new Error('The saved full-slate plan changed or exceeds its approved credit ceiling; no quotes were requested. Run a fresh preflight and confirm again.');
        }
        const { acquireNBAResearchReceipt } = await import('../../nba/prediction/researchAcquisition');
        const planByEvent = new Map(freshPlan.games.map(game => [game.eventId, game]));
        const requests = selectedEvents.flatMap(event => {
          const markets = planByEvent.get(event.id)?.refreshMarkets ?? [];
          if (!markets.length) return [];
          const params = { regions: 'us,us2', markets: markets.join(','), oddsFormat: 'american' };
          const url = new URL(`https://api.the-odds-api.com/v4/sports/basketball_nba/events/${event.id}/odds`);
          url.searchParams.set('regions', params.regions); url.searchParams.set('markets', params.markets);
          url.searchParams.set('oddsFormat', 'american');
          return [{ event, markets, key: url.toString(), credits: estimatedPaidCredits(`/sports/basketball_nba/events/${event.id}/odds`, params) }];
        });
        if (requests.reduce((sum, row) => sum + row.credits, 0) !== refreshApproval.maxCredits
          || requests.some(row => row.credits > 52) || requests.length !== freshPlan.games.filter(game => game.refreshMarkets.length > 0).length) {
          throw new Error('Full-slate request plan exceeds the approved total, per-event, or game request bound.');
        }
        if (requests.length > 0) {
          assertV1AcquisitionConsistencyProven();
          await claimNBAResearchRunApproval(refreshApproval.planToken);
        }
        const acquisition = await acquireNBAFullSlateInBatches(requests, async row => {
          await acquireNBAResearchReceipt(row.event, row.markets, async () => {
            const game = approvedGames.find(entry => entry.id === gameIdByEvent.get(row.event.id));
            if (!game || !Number.isFinite(Date.parse(game.gameTime)) || Date.parse(game.gameTime) <= Date.now()) {
              throw new OddsRefreshNotAuthorizedError('NBA scheduled tipoff has passed; stop with no quote request.');
            }
            if (!await verifyNBAUpcomingGame(requestedDate, game)) {
              throw new OddsRefreshNotAuthorizedError('NBA schedule or game status changed; stop with no quote request.');
            }
            assertNBAInteractiveAcquisitionOpen(row.event.commenceTime);
          });
        }, { approvedCredits: refreshApproval.maxCredits });
        fullSlateAcquisition = { gamesPlanned: selectedEvents.length, requestsPlanned: requests.length,
          creditsApproved: requests.reduce((sum, row) => sum + row.credits, 0), ...acquisition };
      }
      const missingReceiptEvents = new Set<string>();
      const runFinder = async () => {
        const receiptProps = approvedResearchEvents ? {
          events: approvedResearchEvents,
          propsByEventId: Object.fromEntries(await Promise.all(approvedResearchEvents.map(async event => {
            const receipt = await loadNBAResearchReceipt(event.id);
            if (!receipt) {
              missingReceiptEvents.add(event.id);
              return [event.id, []];
            }
            return [event.id, nbaResearchReceiptToProps(receipt, { id: event.id, tipoff: event.commenceTime,
              homeTeam: event.homeTeam, awayTeam: event.awayTeam }, Date.now(), marketFilter)];
          }))),
          sourceOrigin: 'LOCALLY_SUPPLIED_RECEIPT' as const,
        } : undefined;
        return runNBAFinderDeepSearch(requestedDate, { gameLines: true, gameLinesOnly: nbaMarkets.gameLinesOnly,
          researchMarkets: selectedMarkets, ...(receiptProps ? { receiptProps } : {}),
          ...(excludedGameIds.length ? { excludedGameIds } : {}),
          ...(gameIds ? { validationGameIds: gameIds } : {}) });
      };
      const finderSummary = refreshApproval?.sport === 'nba' ? await withCachedOddsOnly(runFinder)
        : await withAutomaticOddsRefresh(runFinder);
      const approvedGameIds = approvedResearchEvents ? new Set(gameIds!) : null;
      const summary = approvedGameIds ? { ...finderSummary,
        ...(missingReceiptEvents.size ? { partialCoverage: true, researchComplete: false,
          nbaGameCoverage: finderSummary.nbaGameCoverage?.map(game => game.eventId && missingReceiptEvents.has(game.eventId)
            ? { ...game, state: 'NOT_FETCHED' as const,
              reason: 'Purchased or cached receipt unavailable; this game was not researched and no retry was attempted.' } : game) } : {}),
        nbaCandidates: finderSummary.nbaCandidates.filter(candidate => approvedGameIds.has(candidate.gameId)),
        gameCandidates: finderSummary.gameCandidates?.filter(candidate => approvedGameIds.has(candidate.gameId)),
        modeledGames: finderSummary.modeledGames?.filter(game => approvedGameIds.has(game.gameId)),
      } : finderSummary;
      nbaSession = buildResearchSessionFromCandidates({ sport: 'nba', date: requestedDate, queryIntent: query,
        candidates: summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null).map(nbaFinderCandidateToGeneric),
        toolMeta: { gamesFound: summary.nbaGameCoverage?.filter(game => game.state === 'RESEARCHED').length ?? summary.gamesAnalyzed,
          gamesScheduled: summary.gamesScheduled, propsFound: summary.propsAnalyzed,
          booksFound: summary.booksAnalyzed, candidatesFound: summary.nbaCandidates.length, cached: summary.fromCache,
          dataFreshnessSeconds: summary.cacheAgeMs == null ? null : summary.cacheAgeMs / 1000, budgetLimited: summary.budgetLimited,
          nbaGameCoverage: summary.nbaGameCoverage, nbaResearchPreflight: summary.nbaResearchPreflight, partialCoverage: summary.partialCoverage === true,
          researchComplete: summary.partialCoverage !== true && (summary.researchComplete ?? !summary.budgetLimited),
          slateComplete: summary.slateComplete, blockReason: summary.blockReason, oddsSpend: summary.oddsSpend,
          ...(fullSlateAcquisition ? { nbaFullSlateAcquisition: fullSlateAcquisition } : {}) } });
      nbaSession.gameCandidates = summary.gameCandidates ?? [];
      nbaSession.modeledGames = summary.modeledGames ?? [];
      const evaluatedReceiptInputs = summary.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED'
        && candidate.eliteAnalysis != null);
      const cachedReceiptInputs = await loadCachedNBAEventResearch(requestedDate, approvedResearchEvents, marketFilter,
        { includeHistoricalReceiptQuotes: true }).catch(() => []);
      nbaSession.nbaPresentationResearch = [...unclassifiedNBAPropResearch(summary.nbaCandidates),
        ...cachedReceiptInputs.filter(input => !isFinderEvaluatedReceiptQuote(input, evaluatedReceiptInputs))];
      if (approvedGameIds) {
        const approvedResearchIds = new Set([...approvedGameIds, ...approvedResearchEvents!.map(event => event.id)]);
        nbaSession.nbaPresentationResearch = nbaSession.nbaPresentationResearch.filter(record => approvedResearchIds.has(record.subject.gameId));
      }
      const receiptEvents = approvedResearchEvents ? [] : [...new Set(summary.nbaCandidates.map(candidate => candidate.eventId))]
        .filter(eventId => !summary.nbaGameCoverage?.some(game => game.eventId === eventId)
          && summary.nbaCandidates.some(candidate => candidate.eventId === eventId)
          && /^[a-f0-9]{32}$/.test(eventId));
      if (receiptEvents.length) {
        const { loadNBAResearchReceipt, nbaResearchSlateDate } = await import('../../nba/prediction/researchReceipt');
        const receiptBindings = await Promise.all(receiptEvents.map(async eventId => {
          const receipt = await loadNBAResearchReceipt(eventId).catch(() => null);
          return receipt ? { id: eventId, homeTeam: receipt.data.home_team, awayTeam: receipt.data.away_team,
            commenceTime: receipt.data.commence_time } : null;
        }));
        const boundEvents = receiptBindings.filter((event): event is NonNullable<typeof event> => event != null
          && Date.parse(event.commenceTime) > Date.now() && nbaResearchSlateDate(event.commenceTime) === requestedDate);
        if (boundEvents.length) nbaSession.nbaPresentationResearch = [...nbaSession.nbaPresentationResearch,
          ...await loadCachedNBAEventResearch(requestedDate, boundEvents, marketFilter ?? undefined,
            { includeHistoricalReceiptQuotes: true }).catch(() => [])];
      }
    }
    const fullNBAResearchSession = nbaSession;
    if (scopedGames && nbaScope) {
      const gameIds = new Set([
        ...approvedNBAResearchGameIds(process.env.VERCEL_ENV === 'preview' && refreshApproval?.sport === 'nba' ? refreshApproval : null),
        ...(nbaSession.modeledGames ?? []).filter(game => matchesNBARequestScope(nbaScope, [game.home.name, game.away.name])).map(game => game.gameId),
        ...(nbaSession.gameCandidates ?? []).filter(game => matchesNBARequestScope(nbaScope, [game.home.name, game.away.name])).map(game => game.gameId),
        ...nbaSession.candidates.filter(record => matchesNBARequestScope(nbaScope, [record.team, record.opponent])).map(record => record.gameId),
      ]);
      nbaSession = { ...nbaSession, candidates: nbaSession.candidates.filter(record => gameIds.has(record.gameId)),
        gameCandidates: nbaSession.gameCandidates?.filter(record => gameIds.has(record.gameId)),
        modeledGames: nbaSession.modeledGames?.filter(record => gameIds.has(record.gameId)),
        nbaPresentationResearch: nbaSession.nbaPresentationResearch?.filter(record => record.subject.kind === 'GAME_LINE'
          ? matchesNBARequestScope(nbaScope, [record.subject.home.name, record.subject.away.name])
          : gameIds.has(record.subject.gameId)) };
    }
    if (marketFilter) nbaSession = scopeNBAResearchMarkets(nbaSession, marketFilter);
    const results = selectNBAMixedRecommendations(nbaSession, query, new Date(), marketFilter);
    const earlySeasonBlocked = results.length === 0 && nbaSession.candidates.length > 0
      && nbaSession.candidates.every(candidate => (candidate.sampleSize ?? 0) < 8);
    const earlySeasonNote = earlySeasonBlocked ? ` ${[`NBA V1 requires 8 current-season games per player market; all ${nbaSession.candidates.length} evaluated props have fewer.`,
      ...NBA_V2_VALIDATION.reasons].join(' ')}` : '';
    const verifiedCandidateIds = new Set(results.map(candidate => candidate.candidateId));
    const v2Candidates = nbaSession.candidates.filter(candidate => candidate.playerId != null
      && candidate.line != null && candidate.odds != null && candidate.book != null && (candidate.sampleSize ?? 0) < 10
      && ['points', 'rebounds', 'assists'].includes(candidate.marketKey) && !verifiedCandidateIds.has(candidate.candidateId));
    const tipoffs = v2Candidates.length ? new Map((await Promise.race([getNBASchedule(requestedDate).catch(() => []),
      new Promise<[]>(resolve => setTimeout(() => resolve([]), 3000))])).map(game => [game.id, game.gameTime])) : new Map<string, string>();
    const candidateDiagnostics = v2Candidates.map(candidate => {
      const source = nbaSession.candidates.find(entry => entry.candidateId === candidate.candidateId);
      const role = source?.roleContext as { status?: string; evidence?: string[]; unavailableEvidence?: string[] } | null | undefined;
      const opponent = source?.opponentContext as { status?: string; availableMetrics?: string[]; unavailableMetrics?: string[]; evidence?: string[] } | null | undefined;
      const injuryContext = source?.injuryContext as { status?: string } | null | undefined;
      const injury = source?.nbaInjuryEvidence ?? 'UNKNOWN';
      return { candidateId: candidate.candidateId,
        playerId: candidate.playerId ?? null, player: candidate.player, marketKey: String(candidate.marketKey), line: candidate.line!,
        direction: candidate.direction, odds: candidate.odds ?? null, book: candidate.book ?? null,
        quoteTimestamp: source?.retrievedAt ?? null,
        priceFreshness: (source?.priceFreshness ?? 'UNKNOWN') as PriceFreshness, team: candidate.team ?? null, opponent: candidate.opponent ?? null,
        roleEvidence: role ? [`Observed role: ${role.status ?? 'UNKNOWN'}.`, ...(role.evidence ?? []).slice(0, 3)] : [],
        injuryEvidence: [`Availability evidence: ${String(injury)}.`, injuryContext?.status ? `Context status: ${injuryContext.status}.` : ''],
        matchupEvidence: opponent ? [`Opponent evidence: ${opponent.status ?? 'UNKNOWN'}; available metrics: ${(opponent.availableMetrics ?? []).join(', ') || 'none'}.`, ...(opponent.evidence ?? []).slice(0, 3)] : [],
        missingEvidence: [...(role?.unavailableEvidence ?? []), ...(opponent?.unavailableMetrics ?? []).map(metric => `Opponent metric unavailable: ${metric}.`)].slice(0, 8),
        tipoff: tipoffs.get(candidate.gameId ?? '') ?? null };
    });
    const receiptResearch = (nbaSession.nbaPresentationResearch ?? []).filter(record => record.subject.kind === 'PLAYER_PROP'
      && record.subject.player.id != null && record.subject.market.line != null && record.americanOdds != null && record.sportsbook
      && ['player_points', 'player_rebounds', 'player_assists'].includes(record.subject.market.key)
      && !verifiedCandidateIds.has(record.candidateId)
      && !candidateDiagnostics.some(candidate => candidate.candidateId === record.candidateId));
    const receiptSchedule = receiptResearch.length ? getNBASchedule(requestedDate).catch(() => []) : Promise.resolve([]);
    const receiptPlayerMatches = new Map<string, ReturnType<typeof searchNBAPlayers>>();
    const receiptPlayerLogs = new Map<number, ReturnType<typeof getNBAPlayerGameLogs>>();
    const playerMatches = (name: string) => {
      if (!receiptPlayerMatches.has(name)) receiptPlayerMatches.set(name, searchNBAPlayers(name).catch(() => []));
      return receiptPlayerMatches.get(name)!;
    };
    const playerLogs = (playerId: number) => {
      if (!receiptPlayerLogs.has(playerId)) receiptPlayerLogs.set(playerId, getNBAPlayerGameLogs(playerId).catch(() => []));
      return receiptPlayerLogs.get(playerId)!;
    };
    const receiptDiagnostics = await Promise.all(receiptResearch.map(async record => {
      const subject = record.subject;
      if (subject.kind !== 'PLAYER_PROP' || subject.player.id == null || subject.market.line == null || !record.sportsbook) return null;
      const matches = await playerMatches(subject.player.name);
      const exactPlayer = matches.filter(player => player.id === subject.player.id && player.name === subject.player.name
        && player.team?.displayName === subject.player.team);
      if (exactPlayer.length !== 1) return null;
      const schedule = (await receiptSchedule).find(game => game.id === subject.gameId);
      const tipoff = schedule?.gameTime ?? null;
      if (!tipoff) return null;
      const logs = await playerLogs(subject.player.id);
      const season = new Date(tipoff).getUTCMonth() >= 7 ? new Date(tipoff).getUTCFullYear() + 1 : new Date(tipoff).getUTCFullYear();
      const v2Markets: Record<string, 'points' | 'rebounds' | 'assists'> = {
        player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists',
      };
      const market = v2Markets[subject.market.key];
      if (!market) return null;
      const toObservation = (log: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>[number]): NBAV2Observation => ({ gameId: log.gameId, date: log.date,
        minutes: log.stats.minutes ?? null, value: getNBAHistoricalValue(market, log.stats) });
      const priorLogs = logs.filter(log => log.season === season - 1 && log.phase === 'REGULAR');
      const currentLogs = logs.filter(log => log.season === season && log.phase === 'REGULAR');
      const projection = projectNBAEarlySeason({ priorSeason: priorLogs.map(toObservation), currentSeason: currentLogs.map(toObservation),
        targetTipoff: tipoff, line: subject.market.line });
      const probability = projection.status === 'AVAILABLE' ? subject.market.side === 'over' ? projection.overProbability : 1 - projection.overProbability! : null;
      const quoteEvidence = record.researchEvidence?.find(evidence => evidence.category === 'VERIFIED_QUOTE');
      const historicalText = record.researchEvidence?.find(evidence => evidence.category === 'DESCRIPTIVE_HISTORY')?.detail ?? '';
      const context = nbaSession.candidates.find(candidate => candidate.playerId === subject.player.id && candidate.marketKey === market);
      const role = context?.roleContext as { status?: string; evidence?: string[]; unavailableEvidence?: string[] } | null | undefined;
      const opponent = context?.opponentContext as { status?: string; availableMetrics?: string[]; unavailableMetrics?: string[]; evidence?: string[] } | null | undefined;
      const quoteAge = quoteEvidence?.observedAt == null ? Number.NaN : Date.now() - Date.parse(quoteEvidence.observedAt);
      const freshness = !Number.isFinite(quoteAge) || quoteAge < 0 ? 'UNKNOWN'
        : quoteAge <= 5 * 60000 ? 'LIVE' : quoteAge <= 12 * 60 * 60000 ? 'STALE' : 'EXPIRED';
      const availability = context?.nbaInjuryEvidence ?? 'UNKNOWN';
      const freshPrice = quoteEvidence?.observedAt != null && Number.isFinite(quoteAge) && quoteAge >= 0 && quoteAge <= 5 * 60000;
      const americanOdds = record.americanOdds;
      const sportsbook = record.sportsbook;
      if (americanOdds == null || !sportsbook) return null;
      const hypotheticalEv = probability != null && freshPrice
        ? (probability * (americanOdds > 0 ? americanOdds / 100 : 100 / -americanOdds) - (1 - probability)) * 100 : null;
      const projectionReasons = [...projection.reasons, ...NBA_V2_VALIDATION.reasons];
      const result: NBAV2Diagnostic = {
        label: NBA_V2_DIAGNOSTIC_LABEL, modelVersion: NBA_V2_MODEL_VERSION, publishable: false, candidateId: record.candidateId,
        playerId: subject.player.id, player: subject.player.name, market, line: subject.market.line!, side: subject.market.side, odds: americanOdds, book: sportsbook,
        quoteTimestamp: quoteEvidence?.observedAt ?? null, priceFreshness: freshness, team: exactPlayer[0].team?.displayName ?? null,
        opponent: schedule ? exactPlayer[0].team?.displayName === schedule.homeTeam.displayName ? schedule.awayTeam.displayName : schedule.homeTeam.displayName : null,
        expectedMinutes: projection.expectedMinutes, standardDeviation: projection.standardDeviation, roleShift: projection.roleShift,
        uncertaintyMultiplier: projection.uncertaintyMultiplier, roleEvidence: role ? [`Observed role: ${role.status ?? 'UNKNOWN'}.`, ...(role.evidence ?? []).slice(0, 3)] : [],
        injuryEvidence: [`Availability evidence: ${availability}.`],
        matchupEvidence: opponent ? [`Opponent evidence ${opponent.status ?? 'UNKNOWN'}; ${(opponent.availableMetrics ?? []).join(', ') || 'no available metrics'}.`, ...(opponent.evidence ?? []).slice(0, 2)] : [],
        missingEvidence: [...(historicalText ? [] : ['Descriptive player history unavailable.']), ...(role?.unavailableEvidence ?? []), ...(opponent?.unavailableMetrics ?? []).map(metric => `Opponent metric unavailable: ${metric}.`)].slice(0, 8),
        status: projection.status !== 'AVAILABLE' ? 'INSUFFICIENT_PRIOR_SEASON' : freshPrice ? 'EVALUATED' : 'STALE_PRICE',
        probability, hypotheticalEvPercent: hypotheticalEv, expectedStat: projection.expectedStat,
        priorSeasonGames: projection.priorSeasonGames, currentSeasonGames: projection.currentSeasonGames, reasons: projectionReasons,
      };
      return {
        input: { candidateId: record.candidateId, playerId: subject.player.id, player: subject.player.name, marketKey: market,
          line: subject.market.line!, direction: subject.market.side, odds: americanOdds, book: sportsbook,
          quoteTimestamp: quoteEvidence?.observedAt ?? null, priceFreshness: freshness,
          team: exactPlayer[0].team?.displayName ?? null, opponent: result.opponent,
          roleEvidence: result.roleEvidence, injuryEvidence: result.injuryEvidence, matchupEvidence: result.matchupEvidence,
          missingEvidence: result.missingEvidence, tipoff },
        result,
      };
    }));
    const receiptDiagnosticInputs = receiptDiagnostics.filter((row): row is NonNullable<typeof row> => row != null);
    const receiptDiagnosticResults = receiptDiagnosticInputs.map(row => row.result);
    const nbaV2Diagnostics = (candidateDiagnostics.length ? await buildNBAV2Diagnostics(candidateDiagnostics,
      async (playerId, season) => (await getNBAPlayerGameLogs(playerId, season))
        .filter(log => log.season === season && log.phase === 'REGULAR')
        .map(log => ({ gameId: log.gameId, date: log.date, stat: log.stats })))
      .then(rows => [...rows, ...receiptDiagnosticResults]).catch(() => receiptDiagnosticResults)
      : receiptDiagnosticResults).map(row => ({ ...row, reasons: [...NBA_V2_VALIDATION.reasons,
        ...row.reasons.filter(reason => !reason.startsWith('NBA V2 early-season probability calibration')
          && !reason.startsWith('NBA V2 EV is not validated:'))] }));
    const candidatesEvaluated = nbaSession.candidates.length + (nbaSession.gameCandidates?.length ?? 0);
    const verifiedQuotesAvailable = nbaSession.modeledGames?.some(game => game.status === 'QUOTE_AVAILABLE' && (game.quotes?.length ?? 0) > 0) === true
      || nbaSession.nbaPresentationResearch?.some(record => record.quoteStatus === 'CURRENT' && record.americanOdds != null) === true;
    const marketDataAvailable = candidatesEvaluated > 0 || verifiedQuotesAvailable;
    // An unrestricted scope lists the whole catalog (including unconnected markets); only explicit selections can be missing.
    const missingSelectedMarkets = marketFilter?.marketIds == null ? [] : selectedMarketEntries.filter(entry => entry.candidateKey == null
      || !nbaSession.candidates.some(record => record.marketKey === entry.candidateKey)
        && !nbaSession.gameCandidates?.some(record => record.marketKey === entry.candidateKey)
        && !nbaSession.modeledGames?.some(game => game.quotes?.some(quote => quote.market === entry.candidateKey))
        && !nbaSession.nbaPresentationResearch?.some(record => [entry.id, entry.candidateKey].includes(record.subject.market.key)));
    const partialCoverage = nbaSession.toolMeta.partialCoverage === true || missingSelectedMarkets.length > 0;
    const researchComplete = !partialCoverage && (nbaSession.toolMeta.researchComplete ?? marketDataAvailable);
    const providerError = (nbaSession.toolMeta.oddsSpend?.providerErrors ?? 0) > 0
      || nbaSession.toolMeta.nbaGameCoverage?.some(game => game.state === 'PROVIDER_ERROR');
    const incomplete = nbaSession.toolMeta.budgetLimited || nbaSession.toolMeta.blockReason != null
      || nbaSession.toolMeta.nbaGameCoverage?.some(game => game.state === 'BUDGET_BLOCKED' || game.state === 'AUTHORIZATION_REQUIRED' || game.state === 'NOT_FETCHED');
    const missingCachedQuotes = !marketDataAvailable && !providerError && !nbaSession.toolMeta.budgetLimited
      && !nbaSession.toolMeta.slateComplete && (nbaSession.toolMeta.nbaGameCoverage?.length ?? 0) > 0
      && nbaSession.toolMeta.nbaGameCoverage!.every(game => game.state === 'NOT_FETCHED');
    const status = candidatesEvaluated > 0 ? 'SUCCESS'
      : verifiedQuotesAvailable ? 'RESEARCH_INCOMPLETE'
      : providerError ? 'PROVIDER_ERROR'
        : missingCachedQuotes ? 'NO_CACHED_SPORTSBOOK_DATA'
        : incomplete ? 'RESEARCH_INCOMPLETE'
          : nbaSession.toolMeta.gamesScheduled === 0 && researchComplete ? 'NO_GAMES'
            : nbaSession.toolMeta.slateComplete ? 'SLATE_COMPLETE'
              : !researchComplete && !nbaSession.toolMeta.nbaGameCoverage?.some(game => game.state === 'NO_MARKETS') ? 'RESEARCH_INCOMPLETE'
                : 'NO_SPORTSBOOK_DATA';
    const emptyReply = status === 'NO_GAMES' ? `No NBA games are scheduled on ${requestedDate}.`
      : status === 'SLATE_COMPLETE' ? `The NBA slate on ${requestedDate} is complete; no pregame markets remain.`
        : status === 'NO_CACHED_SPORTSBOOK_DATA' ? `No matching cached sportsbook quotes were available for the ${nbaSession.toolMeta.nbaGameCoverage!.length} NBA games checked on ${requestedDate}. No candidates were evaluated and no paid refresh was performed. Fresh exact lines and prices are required before evaluation; a paid acquisition requires separate approval. NBA model probabilities and EV remain unvalidated, so obtaining prices alone does not authorize recommendations.`
        : status === 'PROVIDER_ERROR' ? 'NBA research is unavailable because a provider failed.'
          : status === 'RESEARCH_INCOMPLETE' ? `NBA research could not be completed for the requested slate. ${[...new Map((nbaSession.toolMeta.nbaGameCoverage ?? [])
            .filter(game => game.state !== 'RESEARCHED').map(game => [game.state, 0] as const)).keys()]
            .map(state => `${(nbaSession.toolMeta.nbaGameCoverage ?? []).filter(game => game.state === state).length} game(s) ${state === 'NOT_FETCHED' ? 'have no cached sportsbook quotes (refresh not performed)' : state.toLowerCase().replaceAll('_', ' ')}`)
            .concat([...new Set((nbaSession.modeledGames ?? []).filter(game => game.status === 'RESEARCH_UNAVAILABLE').map(game => game.reason))])
            .join('. ')} Unpriced or modeled research is not a betting recommendation.`.trim()
            : 'No current sportsbook NBA candidates were available for evaluation. Unpriced or modeled research is shown separately and is not a betting recommendation; it is not an evaluated rejection.';
    const partialNote = partialCoverage && marketDataAvailable ? candidatesEvaluated > 0
      ? ' NBA research has partial coverage; available selections were evaluated independently.'
      : ' NBA research has partial coverage; quoted selections remain unevaluated.' : '';
    const coverageReasons = partialCoverage ? (nbaSession.toolMeta.nbaGameCoverage ?? [])
      .filter(game => game.state !== 'RESEARCHED' && game.reason)
      .map(game => `Game ${game.gameId}: ${game.reason}`).join(' ') : '';
    const unsupported = nbaMarkets.gameLineMarkets.filter(market => market === 'FIRST_HALF' || market === 'FIRST_QUARTER');
    const plan = nbaSession.toolMeta.nbaResearchPreflight;
    const planNotice = plan?.games.flatMap(game => {
      const unavailable = game.markets.filter(market => market.needsRefresh || market.state === 'NOT_POSTED');
      return unavailable.length ? [`${game.awayTeam} at ${game.homeTeam}: ${game.status === 'BUDGET_BLOCKED' ? 'search budget prevented acquisition' :
        game.status === 'AUTHORIZATION_REQUIRED' ? 'paid refresh requires server authorization and explicit approval' :
        'selected markets not fully available'} (${unavailable.map(market => `${market.id}: ${market.state.toLowerCase()}`).join(', ')}). ${(game as typeof game & { reason?: string }).reason ?? ''}`] : [];
    }).join(' ') ?? '';
    const matchupEvents = acquiredNBAResearch ? await import('../../nba/prediction/researchReceipt')
      .then(module => module.loadNBAResearchEvents(requestedDate)).catch(() => []) : [];
    const identityEvidence = acquiredNBAResearch ? await loadNBAEvidenceMatchups(nbaSession, matchupEvents)
      .catch(() => ({ matchups: new Map(), phases: new Map() })) : { matchups: new Map(), phases: new Map() };
    const matchups = identityEvidence.matchups;
    nbaSession.nbaPresentationResearch = (nbaSession.nbaPresentationResearch ?? []).map(input => ({ ...input,
      ...(matchups.has(input.candidateId) ? { matchup: matchups.get(input.candidateId) } : {}),
      ...(identityEvidence.phases.has(input.candidateId) ? { seasonPhase: identityEvidence.phases.get(input.candidateId), seasonPhaseCertainty: 'VERIFIED' as const } : {}) }));
    for (const candidate of nbaSession.candidates) {
      if (!matchups.has(candidate.candidateId) || nbaSession.nbaPresentationResearch.some(input => input.candidateId === candidate.candidateId)) continue;
      nbaSession.nbaPresentationResearch.push({ candidateId: candidate.candidateId, matchup: matchups.get(candidate.candidateId),
        subject: { kind: 'PLAYER_PROP', gameId: candidate.gameId ?? '', player: { id: candidate.playerId, name: candidate.player, team: candidate.team },
          market: { key: candidate.marketKey, label: candidate.market, line: candidate.line, side: candidate.direction } },
        seasonPhase: identityEvidence.phases.get(candidate.candidateId), seasonPhaseCertainty: 'VERIFIED' });
    }
    const enrichedInputs = new Map((fullNBAResearchSession.nbaPresentationResearch ?? []).map(input => [input.candidateId, input]));
    for (const input of nbaSession.nbaPresentationResearch) enrichedInputs.set(input.candidateId, input);
    if (['preview', 'production'].includes(process.env.VERCEL_ENV ?? '')
      && (fullNBAResearchSession.candidates.some(candidate => candidate.nbaPrediction != null)
        || nbaV1Inputs?.captures.length)) throw new NBAHostedV1CaptureRequiredError();
    if (acquiredNBAResearch) researchSessionId = await withResearchStage('session-save', () => saveResearchSession({ ...fullNBAResearchSession,
      nbaPresentationResearch: [...enrichedInputs.values()] }));
    const nbaPresentation = buildNBAResearchPresentation(nbaSession, query, results.map(record => record.candidateId), Date.now(), matchups);
    const researchCandidateCount = nbaPresentation.researchRankings.length;
    return { reply: (researchCandidateCount > 0 ? `Found ${researchCandidateCount} research candidates; ${results.length} validated recommendations. Evidence completeness is not win probability. Research candidates are not betting recommendations.`
      : results.length ? `Found ${results.length} qualified NBA recommendation${results.length === 1 ? '' : 's'}.`
      : !marketDataAvailable ? emptyReply
        : candidatesEvaluated === 0 ? `Verified sportsbook quotes are available, but no current candidates were evaluated. ${(nbaSession.modeledGames ?? []).filter(game => game.status === 'QUOTE_AVAILABLE').map(game => `${game.gameId}: ${game.reason}`).join(' ')} Research is incomplete; these quotes are not betting recommendations.`
        : `No NBA selections passed the existing publication requirements.${verifiedQuotesAvailable ? ` Verified sportsbook quotes are available. ${(nbaSession.modeledGames ?? []).filter(game => game.status === 'QUOTE_AVAILABLE').map(game => `${game.gameId}: ${game.reason}`).join(' ')}` : ' Modeled team research is shown separately and is not a betting recommendation.'}`) + (researchCandidateCount > 0 ? '' : earlySeasonNote) + partialNote
        + (coverageReasons ? ` ${coverageReasons}` : ''),
      toolTrace: [], results, closestMisses: [], researchSessionId, modeledGames: nbaSession.modeledGames,
      nbaPresentation,
      nbaV1OnDemand: runV1OnDemand({ date: requestedDate,
        gameIds: [...new Set([...nbaSession.candidates.map(record => record.gameId).filter((id): id is string => !!id),
          ...(nbaSession.toolMeta.nbaGameCoverage ?? []).map(game => game.gameId),
          ...(nbaSession.modeledGames ?? []).map(game => game.gameId)])],
        markets: selectedMarketEntries.flatMap(entry => entry.candidateKey ? [entry.candidateKey] : []) }, nbaV1Inputs),
      nbaV2Diagnostics,
      meta: { sport: 'nba', date: requestedDate, modelVersion: 'NBA_GAME_LINES_V1', validationStatus: 'UNVALIDATED',
        ...nbaSession.toolMeta,
        gamesFound: Math.max(nbaSession.toolMeta.gamesFound ?? 0, (nbaSession.modeledGames ?? []).filter(game => (game.quotes?.length ?? 0) > 0).length),
        candidatesFound: candidatesEvaluated, marketsEvaluated: marketDataAvailable ? null : 0,
        researchCandidateCount, validatedRecommendationCount: nbaPresentation.recommendedCandidateIds.length,
        ...(missingCachedQuotes ? { priceAcquisition: { status: 'APPROVAL_REQUIRED', paidRefreshPerformed: false,
          estimatedCredits: plan?.expectedCredits ?? null,
          reason: 'Fresh exact sportsbook prices require a separately approved acquisition with an explicit credit cap.' } } : {}),
        partialCoverage, researchComplete, status: researchCandidateCount > 0 ? 'SUCCESS' : status,
        marketSelection: selectedMarketEntries.map(entry => ({ ...entry, availability: nbaMarketAvailability(entry),
          researchQuoteCount: nbaSession.nbaPresentationResearch?.filter(record => [entry.id, entry.candidateKey].includes(record.subject.market.key)).length ?? 0,
          candidateCount: nbaSession.candidates.filter(record => record.marketKey === entry.candidateKey).length
            + (nbaSession.gameCandidates?.filter(record => record.marketKey === entry.candidateKey).length ?? 0) })),
        ...((missingSelectedMarkets.length || planNotice) ? { unsupportedMarketNotice: `${planNotice} ${missingSelectedMarkets.length ? `Not researched or no matching connected quotes/candidates: ${missingSelectedMarkets.map(entry => entry.label).join(', ')}. No substitute markets were used.` : ''}`.trim() } : {}),
        budgetLimited: nbaSession.toolMeta.budgetLimited === true, ...(unsupported.length ? { unsupportedMarketNotice: unsupportedNBAGameLineNotice(unsupported) } : {}) } };
  }
  let previous = context.researchSession?.conversation ?? null;
  if (!previous && context.researchSession) {
    const prior = [...history].filter((message) => message.role === 'user').slice(0, -1);
    for (const message of prior) {
      const reconstructed = interpretBettingIntent(message.content, context.researchSession.candidates, previous, context.researchSession.sport as 'nfl' | 'nba' | 'mlb');
      if (reconstructed.action === 'PICKS') previous = executeBettingIntent(context.researchSession, reconstructed, previous).conversation;
    }
  }
  let intent = interpretBettingIntent(query, context.researchSession?.candidates ?? [], previous, context.researchSession?.sport as 'nfl' | 'nba' | 'mlb' | undefined ?? uiContext?.sport);
  if ((detectSport(query) ?? uiContext?.sport ?? storedSession?.sport) === 'mlb'
    && isMLBGameMarketRequest(query) && !['EDUCATION', 'OUT_OF_SCOPE'].includes(intent.action)) {
    const date = resolveDateFromText(query)?.resolvedDate ?? uiContext?.date ?? storedSession?.date ?? todaySlateDate();
    let gamesScheduled = 0;
    let gamesMatched = 0;
    let gamesEligible = 0;
    let eventsMatched = 0;
    let report: Awaited<ReturnType<typeof researchMLBGameMarkets>> = { events: [], quotes: [] };
    let status = 'PROVIDER_ERROR';
    try {
      const schedule = (await getMLBSchedule(date)).filter(game => game.date === date);
      gamesScheduled = schedule.length;
      const teams = requestedMLBTeams(query);
      const matchups = schedule.map(game => ({ gameId: game.id, matchup: `${game.awayTeam.name} @ ${game.homeTeam.name}` }));
      const namedIds = detectRequestedGames(query, matchups);
      const explicitMatchup = /\b(?:vs\.?|versus)\b|@/i.test(query);
      const scoped = schedule.filter(game => teams.length
        ? (!explicitMatchup || teams.length >= 2) && teams.every(team => detectRequestedGames(team, matchups.filter(row => row.gameId === game.id)).length > 0)
        : !explicitMatchup && (!namedIds.length || namedIds.includes(game.id)));
      gamesMatched = scoped.length;
      const eligible = scoped.filter(game => !/final|game over|completed|postponed|cancell?ed|suspended/i.test(game.status) && !hasMLBGameStarted(game));
      gamesEligible = eligible.length;
      if (!schedule.length) status = 'NO_GAMES_SCHEDULED';
      else if (!scoped.length) status = 'NOT_FOUND';
      else if (!eligible.length) status = 'SLATE_COMPLETE';
      else {
        const oddsEvents = await getOddsEvents();
        const events = eligible.flatMap(game => {
          const event = matchOddsEvent(game, oddsEvents, date, game.gameTime);
          return event ? [event] : [];
        });
        const uniqueEvents = [...new Map(events.map(event => [event.id, event])).values()];
        eventsMatched = uniqueEvents.length;
        report = await researchMLBGameMarkets(uniqueEvents);
        status = report.quotes.length ? 'UNMODELED_QUOTES'
          : !eventsMatched ? 'EVENT_LIST_REQUIRED'
            : report.events.every(event => event.status === 'empty') ? 'MARKETS_NOT_POSTED' : 'SPORTSBOOK_DATA_REQUIRED';
      }
    } catch {
      status = 'PROVIDER_ERROR';
    }
    const quoteCoverageComplete = gamesEligible > 0 && eventsMatched === gamesEligible
      && report.events.length === eventsMatched && report.events.every(event => event.status === 'complete');
    const availability = report.quotes.length ? 'MLB sportsbook prices are available as unmodeled quotes'
      : status === 'NO_GAMES_SCHEDULED' ? 'No MLB games are scheduled for the requested date'
        : status === 'NOT_FOUND' ? 'The requested MLB matchup is not scheduled on that date'
          : status === 'SLATE_COMPLETE' ? 'No eligible pregame MLB games remain in the requested scope'
            : ['EVENT_LIST_REQUIRED', 'MARKETS_NOT_POSTED'].includes(status) ? 'MLB game-market prices are not posted for the requested scope yet'
              : 'MLB game-market prices are currently unavailable';
    return { reply: `${availability}; no validated MLB game-model probability or edge is available, so these are not qualified picks.`,
      results: [], closestMisses: [], toolTrace: [], researchSessionId: null, mlbGameMarkets: report,
      meta: { sport: 'mlb', date, status, coverage: 'MLB_GAME_MARKET_QUOTES', gamesScheduled, gamesMatched,
        gamesEligible, gamesSkipped: gamesMatched - gamesEligible, gamesFound: eventsMatched, eventsMatched,
        quotesFound: report.quotes.length, marketsEvaluated: new Set(report.quotes.map(quote => quote.marketKey)).size,
        booksFound: new Set(report.quotes.map(quote => quote.sportsbookKey)).size,
        candidatesFound: 0, qualifiedCandidates: 0, rejectedCandidates: 0, researchComplete: false,
        quoteCoverageComplete, partialCoverage: !quoteCoverageComplete } };
  }
  if (needsModelInterpretation(query, intent)) {
    if (apiKey) intent = await interpretWithLanguageModel(query, intent, apiKey, model);
    else return { reply: 'Could you clarify the picks or betting research you want?', results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
  }
  if (intent.action === 'OUT_OF_SCOPE') return { reply: 'DeepSide AI is designed for sports-betting research. Ask me about picks, odds, markets, or a bet you are considering.', results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
  if (intent.action === 'CLARIFY') return { reply: intent.clarification!, results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
  if (intent.unsupportedMarket && intent.action !== 'EDUCATION') return { reply: `I can discuss ${intent.unsupportedMarket}, but the connected ${(intent.sport ?? uiContext?.sport ?? storedSession?.sport ?? 'sports').toUpperCase()} recommendation engine currently researches player props. I cannot supply a verified pick for that market.`, results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
  if (intent.action === 'EDUCATION' && (!apiKey || /supported sports|sports do you|supported markets|markets do you|previous picks|pick results/i.test(query))) {
    const reply = /supported sports|sports do you/i.test(query) ? 'NFL, NBA and MLB have connected research filters. Soccer and tennis are not connected for verified picks yet.'
      : /supported markets|markets do you/i.test(query) ? 'The connected NFL engine researches supported player props, including passing yards and completions, rushing yards and attempts, receiving yards and receptions. Game, half and quarter market recommendations are not connected here yet.'
        : /previous picks|pick results/i.test(query) ? 'I can review the research already discussed, but no verified settlement ledger is connected here. I cannot invent a win, loss, or ROI.'
          : /\bev\b/i.test(query) ? 'EV is the expected average return at a price, based on an estimated probability. Positive estimated EV is not a guarantee, and an unvalidated probability can make it misleading.'
      : /vig|juice/i.test(query) ? 'Vig or juice is the sportsbook margin built into its prices. Compare both sides of the same market to estimate a no-vig probability; raw implied probability is not the same thing.'
        : 'I can explain betting terms and research recorded picks. Tell me the term or the line and odds you want to discuss.';
    return { reply, results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
  }
  if (intent.sport === 'nfl' && ['PICKS', 'EXPLAIN', 'COMPARE'].includes(intent.action)) {
    let pinnedDate = intent.date ?? context.researchSession?.date ?? uiContext?.date ?? todaySlateDate();
    const matchingCurrentPlayer = context.researchSession?.candidates.some((row) => intent.players.includes(row.player) && row.priceCurrent);
    const resolveUpcoming = !intent.date && !previous && intent.players.length === 1 && !matchingCurrentPlayer;
    const reference = intent.referenceIds.length === 1 ? context.researchSession?.candidates.find((row) => row.candidateId === intent.referenceIds[0]) : null;
    if (reference && intent.researchMode === 'DEEP') { intent.players = [reference.player]; intent.markets = [reference.marketKey]; if (reference.gameId) intent.games = [reference.gameId]; }
    applyRequestScope(context, searchQuery(intent));
    if (resolveUpcoming) context.canonicalDate = null;
    else context.canonicalDate = resolveDateFromText(pinnedDate);
    if (context.nflScope) {
      context.nflScope.playerQuery = intent.players.length === 1 ? intent.players[0] : null;
      context.nflScope.marketKeys = intent.markets.length ? intent.markets as NFLAnalyzableMarketKey[] : context.nflScope.marketKeys;
      context.nflScope.researchMode = intent.researchMode;
      context.nflScope.rankingIntent = intent.rankingIntent;
      context.nflScope.lowThreshold = intent.linePreference === 'LOW_THRESHOLD';
    }
    const clarification = await prepareNFLRequestScope(context);
    if (clarification) return { reply: clarification, results: [], closestMisses: [], toolTrace: [], meta: null, researchSessionId };
    pinnedDate = context.canonicalDate?.resolvedDate ?? pinnedDate;
    intent.date = pinnedDate;
    const cached = context.researchSession
      && (context.researchSession.toolMeta.researchComplete === false
        || hasNFLRequestedMarketCoverage(context.researchSession, context.nflScope?.marketKeys ?? undefined))
      && rankCachedSession(context.researchSession, rankingQuery(intent), context.researchSessionId);
    if (context.researchSession?.toolMeta.researchComplete === false) context.researchSession = { ...context.researchSession,
      candidates: filterPartialNFLResults(context.researchSession.candidates, context.researchSession.toolMeta.nflLedger) as ResearchCandidateRecord[],
      toolMeta: { ...context.researchSession.toolMeta, partialCoverage: true } };
    if (!cached && (intent.action === 'EXPLAIN' || intent.action === 'COMPARE') && context.researchSession) {
      const execution = executeBettingIntent(context.researchSession, intent, previous, query);
      const storedReference = context.researchSession.candidates.find((row) => intent.referenceIds.includes(row.candidateId));
      return { reply: execution.results.length ? execution.reply : intent.action === 'EXPLAIN' && storedReference ? explainStoredCandidate(storedReference, true, query) : 'The referenced research is stored, but its quote is no longer current. I cannot describe it as a current recommendation.', results: execution.results, closestMisses: [], toolTrace: [], meta: { ...context.researchSession.toolMeta, sport: 'nfl' }, researchSessionId };
    }
    if (!cached || refreshApproval) {
      const loaded = await executeTool('get_sportsbook_candidates', { sport: 'nfl', date: pinnedDate }, context);
      if (loaded.status !== 'SUCCESS') {
        const { data, ...loadMeta } = loaded;
        void data;
        return { reply: loaded.status === 'SLATE_COMPLETE' ? 'No eligible pregame games remain.' : 'Current research is unavailable for the requested slate. No unverified picks will be substituted.', results: [], closestMisses: [], toolTrace: [], meta: loadMeta, researchSessionId: context.researchSessionId };
      }
    }
    if (!context.researchSession) return { reply: 'No current researched candidates are available.', results: [], closestMisses: [], toolTrace: [], meta: { sport: 'nfl' }, researchSessionId: null };
    const execution = await withResearchStage('intent-ranking', () => executeBettingIntent(context.researchSession!, intent, previous, query));
    context.researchSession.conversation = execution.conversation;
    context.researchSessionId = await withResearchStage('session-save', () => saveResearchSession(context.researchSession!));
    return { reply: execution.reply, results: execution.results, closestMisses: [], toolTrace: [],
      meta: { ...context.researchSession.toolMeta, sport: 'nfl', date: pinnedDate, researchMode: intent.researchMode, candidatesFound: execution.beforeFilters,
        eliteFound: execution.results.filter((row) => row.pickTier === 'ELITE' || row.pickTier === 'NUKE').length,
        ...(process.env.NODE_ENV !== 'production' ? { intentDebug: { intent, beforeFilters: execution.beforeFilters, afterFilters: execution.afterFilters,
          returned: execution.results.length, constraintsSatisfied: execution.constraintsSatisfied, eliminatedBy: execution.eliminatedBy } } : {}) },
      researchSessionId: context.researchSessionId };
  }
  applyRequestScope(context, lastUserMessage?.content ?? '');
  if ((deterministicMLB || intent.sport === 'mlb') && context.canonicalSport === 'mlb' && /\b(?:picks?|plays?|bets?|props?)\b/i.test(query)) {
    const date = context.canonicalDate?.resolvedDate ?? uiContext?.date ?? todaySlateDate();
    const loaded = await executeTool('get_sportsbook_candidates', { sport: 'mlb', date }, context);
    const { data: loadedData, ...loadMeta } = loaded;
    void loadedData;
    if (loaded.status !== 'SUCCESS') return { reply: loaded.error ?? 'MLB research is currently unavailable.', results: [], closestMisses: [], toolTrace: [{ name: 'get_sportsbook_candidates', status: loaded.status, summary: loadMeta }], meta: loadMeta, researchSessionId: null };
    const ranked = await executeTool('rank_candidates', { sport: 'mlb', date }, context);
    const { data, ...rankMeta } = ranked;
    const rows = data as { results?: unknown[]; closestMisses?: unknown[] } | undefined;
    const evaluated = context.researchSession?.candidates ?? [];
    const qualifiedCandidates = evaluated.filter(row => classifyPickTier(row, 'mlb').pickTier !== 'PASS').length;
    const researchComplete = loadMeta.researchComplete !== false && (loadMeta as Record<string, unknown>).partialCoverage !== true;
    return { reply: !researchComplete ? 'MLB player-prop research has partial coverage; only available researched selections are shown.'
      : rows?.results?.length ? 'MLB research complete.' : 'No MLB selections passed the existing publication requirements.',
      results: rows?.results ?? [], closestMisses: rows?.closestMisses ?? [], toolTrace: [{ name: 'rank_candidates', status: ranked.status, summary: rankMeta }],
      meta: { ...loadMeta, ...rankMeta, marketsEvaluated: new Set(evaluated.map(row => row.marketKey)).size,
        candidatesEvaluated: evaluated.length, rankedCandidates: rankMeta.candidatesFound,
        qualifiedCandidates, rejectedCandidates: evaluated.length - qualifiedCandidates, researchComplete }, researchSessionId: context.researchSessionId };
  }
  const clarification = await prepareNFLRequestScope(context);
  if (clarification) return { reply: clarification, toolTrace: [], results: [], closestMisses: [], meta: { sport: 'nfl' }, researchSessionId: context.researchSessionId };
  if (context.canonicalSport === 'nfl' && /\b(?:best|top|find|give|show|refresh|check|only|everything|research|dive)\b/i.test(context.pendingQueryIntent)
    && ( /\b(?:props?|picks?|plays?)\b/i.test(context.pendingQueryIntent) || queryRequestsPasses(context.pendingQueryIntent)
      || /\b(?:nukes?|elite|sharps?|edges?|leans?)\b/i.test(context.pendingQueryIntent) || /\beverything\s+you\s+like\b/i.test(context.pendingQueryIntent))) {
    const loaded = await executeTool('get_sportsbook_candidates', { sport: 'nfl', date: context.canonicalDate?.resolvedDate ?? todaySlateDate() }, context);
    const { data: loadedData, ...loadMeta } = loaded;
    void loadedData;
    if (loaded.status !== 'SUCCESS') return { reply: loaded.status === 'SLATE_COMPLETE' ? 'No eligible pregame games remain on the requested NFL slate.'
      : loaded.status === 'NOT_FOUND' ? loaded.error ?? 'Which NFL game do you mean?' : 'The requested NFL slate could not be fully researched.',
      toolTrace: [], results: [], closestMisses: [], meta: loadMeta, researchSessionId: context.researchSessionId };
    const ranked = await executeTool('rank_candidates', { sport: 'nfl', date: loaded.date, eliteOnly: false }, context);
    const { data, ...rankMeta } = ranked;
    const rows = (data as { results?: unknown[]; closestMisses?: unknown[] } | undefined);
    return { reply: rows?.results?.length ? 'Research complete.' : 'DeepSide researched the requested slate but found no plays that met the publication requirements and requested quality floor.',
      toolTrace: [], results: resolveStructuredResults(rows?.results ?? [], true, context.researchSession, context.pendingQueryIntent, context.canonicalDate?.resolvedDate),
      closestMisses: rows?.closestMisses ?? [], meta: { ...loadMeta, ...rankMeta }, researchSessionId: context.researchSessionId };
  }
  if (!apiKey) throw new AIUnavailableError('The research agent is currently unavailable.');
  if (!refreshApproval && context.researchSession && isCachedRankingRequest(context.pendingQueryIntent)
    && (!context.canonicalDate || context.canonicalDate.resolvedDate === context.researchSession.date)
    && (!context.canonicalSport || context.canonicalSport === context.researchSession.sport)) {
    const ranked = rankCachedSession(context.researchSession, context.pendingQueryIntent, context.researchSessionId);
    if (ranked) return ranked;
  }
  const input: InputItem[] = history.map((message) => ({ role: message.role, content: message.content }));
  const scopeNote = [
    `Today is ${formatDisplayDate(todaySlateDate())} (${todaySlateDate()}).`,
    context.canonicalDate ? `This request's date is already resolved: "${context.canonicalDate.rawDateText}" = ${context.canonicalDate.displayDate} (${context.canonicalDate.resolvedDate}). Use exactly that date; never ask the user for a date format.` : null,
    context.canonicalSport ? `This request's sport is ${context.canonicalSport.toUpperCase()}.` : null,
  ].filter(Boolean).join(' ');
  input.unshift({ role: 'developer', content: scopeNote });
  const toolTrace: AgentToolTrace[] = [];
  let results: unknown[] = [];
  let closestMisses: unknown[] = [];
  let rankingAttempted = false;
  let meta: Record<string, unknown> | null = null;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
    const response = await callOpenAI(model, apiKey, input);
    const output = response.output ?? [];
    const calls = output.filter((item): item is OpenAIFunctionCall => item.type === 'function_call');

    if (calls.length === 0) {
      return { reply: textFrom(output) || 'No response was produced.', toolTrace, results: resolveStructuredResults(results, rankingAttempted, context.researchSession, context.pendingQueryIntent, context.canonicalDate?.resolvedDate), closestMisses, meta, researchSessionId: context.researchSessionId };
    }

    for (const item of output) input.push(item as InputItem);

    for (const call of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = call.arguments ? (JSON.parse(call.arguments) as Record<string, unknown>) : {};
      } catch { /* malformed args become an empty object; the tool reports the failure */ }

      const result = await executeTool(call.name, args, context);
      const { data, ...resultMeta } = result;
      toolTrace.push({ name: call.name, status: result.status, summary: resultMeta });
      if (result.status === 'RESEARCH_INCOMPLETE') return { reply: 'The requested NFL slate could not be fully researched.', toolTrace, results: [], closestMisses: [], meta: resultMeta, researchSessionId: null };

      if (call.name === 'rank_candidates') {
        rankingAttempted = true;
        const payload = data as { results?: unknown[] } | undefined;
        results = result.status === 'SUCCESS' ? payload?.results ?? [] : [];
        const misses = (data as { closestMisses?: unknown[] } | undefined)?.closestMisses;
        if (result.status === 'NO_ELITE_RESULTS' && Array.isArray(misses)) closestMisses = misses;
        meta = { ...(meta ?? {}), ...resultMeta };
      } else if (['get_sportsbook_candidates', 'get_last_research_session', 'get_closest_misses', 'run_elite_filter'].includes(call.name)) {
        if (call.name === 'get_closest_misses' && /\bclosest\s+(?:misses|plays|picks)\b/i.test(context.pendingQueryIntent)) {
          closestMisses = (data as { closestMisses?: unknown[] } | undefined)?.closestMisses ?? [];
        }
        // These are session-scoped reads/refreshes; merge so the UI's "last analysis" summary
        // still reflects the stored session even on a turn that only answers from memory.
        meta = { ...(meta ?? {}), ...resultMeta };
      }

      input.push({ type: 'function_call_output', call_id: call.call_id, output: JSON.stringify(result) });
    }
  }

  return { reply: 'Research stopped after too many tool steps. Please narrow the request.', toolTrace, results: resolveStructuredResults(results, rankingAttempted, context.researchSession, context.pendingQueryIntent, context.canonicalDate?.resolvedDate), closestMisses, meta, researchSessionId: context.researchSessionId };
}
