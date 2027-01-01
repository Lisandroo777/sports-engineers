import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';
import { getNBASchedule, type NBAScheduleStatus } from '../schedule';
import { getNBATeamRoster } from '../players';
import { getNBAPlayerGameLogs, normalizeNBAPlayerGameLogs } from '../stats';
import {
  createNBAContextProvider,
  NBA_CONTEXT_PROVIDER_MAX_REQUESTS,
  type ProviderOptions,
} from '../context/provider';
import { buildNBAResearchContext } from '../context/engine';
import { NBA_MARKET_LABELS, type NBAAnalyzableMarket } from '../market';
import type { NBAContextSnapshot } from '../context/types';
import type { NBAGame, NBAPlayer, NBATeam, NBAGameLogEntry } from '../types';
import { NBA_FULL_SLATE_MARKETS } from '../fullSlateScope';
import { nbaObservedGamesFromLogs, seasonNumberFromAgent2, seasonPhaseForAgent2 } from '../prediction/contextAdapter';
import { predictNBAMarket } from '../prediction/engine';
import { nbaExpectedValuePercent } from '../prediction/pricing';
import { currentNBAPlayerModelIdentity, withNBAPlayerModelIdentityScope } from '../prediction/playerModelRevision';
import { projectNBAGame } from '../prediction/gameLines/model';
import { nbaResearchSlateDate } from '../prediction/researchReceipt';
import { getNBAMarketMetadata } from '../oddsTypes';
import { evaluateNBAUpcomingGame } from '../upcomingGameEligibility';
import { collectDeepside2OfficialInjuries, mergeDeepside2OfficialInjuries, type Deepside2OfficialInjury } from './officialInjuries';
import { readDeepside2HistoricalReceipt } from './historicalReceiptPricing';
import { priceDeepside2GameResearch, type Deepside2GameResearchPrice } from './gameResearchPricing';
import { validDeepside2GameResearchPrice } from './gameResearchValidation';
import {
  DEEPSIDE2_MAX_ARTIFACT_BYTES,
  DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES,
  type Deepside2PhaseOperationContext,
} from './historicalWorker';

export const DEEPSIDE2_LIVE_INPUT_SCHEMA = 'deepside2-live-nba-input/1';
export const DEEPSIDE2_LIVE_INPUTS_SCHEMA = 'deepside2-live-nba-evidence/1';
export const DEEPSIDE2_LIVE_RESULT_SCHEMA = 'deepside2-live-nba-research/1';
export const DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION = 10;
const MAX_GAMES = 15;
const MAX_PLAYERS_PER_GAME = 36;
const MAX_CONTEXT_HISTORY_GAMES_PER_TEAM = 15;
const MAX_COMPRESSED_CAPTURE_BYTES = 2 * 1024 * 1024 + 64 * 1024;
const GAME_MARKETS = ['h2h', 'spreads', 'totals', 'team_totals'] as const;
const PLAYER_MARKETS = [
  { market: 'points', id: 'player_points' },
  { market: 'rebounds', id: 'player_rebounds' },
  { market: 'assists', id: 'player_assists' },
  { market: '3pm', id: 'player_threes' },
  { market: 'steals', id: 'player_steals' },
  { market: 'blocks', id: 'player_blocks' },
  { market: 'turnovers', id: 'player_turnovers' },
  { market: 'pra', id: 'player_points_rebounds_assists' },
  { market: 'pr', id: 'player_points_rebounds' },
  { market: 'pa', id: 'player_points_assists' },
  { market: 'ra', id: 'player_rebounds_assists' },
] as const satisfies readonly { market: NBAAnalyzableMarket; id: string }[];

type Capture = Readonly<{
  requestId: string | null;
  url: string;
  startedAt: string;
  completedAt: string;
  status: number;
  sha256: string;
  artifactHash: string;
  compression: 'gzip';
  byteLength: number;
  storedByteLength: number;
}>;
type CaptureResponse = Readonly<{
  requestId?: string;
  url: string;
  startedAt: string;
  completedAt: string;
  status: number;
  sha256: string;
  body: Uint8Array;
}>;
type PlayerEvidence = Readonly<{
  player: Pick<NBAPlayer, 'id' | 'name' | 'position'>;
  teamId: number;
  logs: readonly NBAGameLogEntry[] | null;
  sourceHash: string | null;
  failureCode: string | null;
}>;
type TeamEvidence = Readonly<{
  team: NBATeam;
  roster: readonly NBAPlayer[] | null;
  sourceHash: string | null;
  failureCode: string | null;
}>;
type GameEvidence = Readonly<{
  game: NBAGame;
  status: NBAScheduleStatus;
  teams: readonly TeamEvidence[];
  players: readonly PlayerEvidence[];
  contextSnapshot: NBAContextSnapshot | null;
  contextFailureCode: string | null;
  officialInjuries?: readonly Deepside2OfficialInjury[];
  historicalReceipt?: Readonly<{ planHash: string; receiptHash: string; custody?: 'VERIFIED_SETTLEMENT' }> | null;
}>;
type LiveInput = Readonly<{
  schema: typeof DEEPSIDE2_LIVE_INPUT_SCHEMA;
  query: string;
  targetDate: string;
  pipelineRevision?: 5 | 6 | 7 | 8 | 9 | typeof DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION;
  repricing?: Readonly<{
    inputsHash: string;
    receipts: readonly Readonly<{ gameId: string; receiptHash: string }>[];
  }>;
}>;
type EvidenceManifest = Readonly<{
  schema: typeof DEEPSIDE2_LIVE_INPUTS_SCHEMA;
  targetDate: string;
  capturedAt: string;
  scheduleStatus: 'AVAILABLE' | 'UNAVAILABLE';
  scheduleFailureCode: string | null;
  officialInjuryFailureCode?: string | null;
  officialInjuryUnmatchedGames?: number;
  repricedAt?: string;
  exclusions: readonly { gameId: string; reason: string }[];
  games: readonly { gameId: string; artifactHash: string }[];
  captures: readonly Capture[];
}>;
type PlayerMarketResearch = Readonly<{
  id: string;
  market: NBAAnalyzableMarket;
  label: string;
  projection: number | null;
  uncertainty: number | null;
  expectedMinutes: number | null;
  sampleSize: number;
  usableSampleSize: number;
  reliability: string;
  reasons: readonly string[];
  modelBinding: Readonly<{ revision: string; sourceHash: string; runtimeHash: string; inputHash: string; outputHash: string }> | null;
  probabilities: null;
  expectedValuePercent: null;
  classification: 'UNVALIDATED_RESEARCH';
  historicalPricing?: readonly Readonly<{
    line: number; direction: 'over' | 'under'; americanOdds: number; sportsbook: string;
    quoteTimestamp: string; observedAt: string; receiptHash: string;
    probabilities: { over: number; under: number; push: number } | null;
    expectedValuePercent: number | null;
    modelBinding: Readonly<{ revision: string; sourceHash: string; runtimeHash: string; inputHash: string; outputHash: string }>;
    sourceStatus: 'HISTORICAL_EXPIRED_UNAUTHENTICATED'; validationStatus: 'UNVALIDATED';
  }>[];
  pricedResearch?: readonly Readonly<{
    line: number; direction: 'over' | 'under'; americanOdds: number; sportsbook: string;
    sportsbookKey?: string; oppositeAmericanOdds?: number | null;
    quoteTimestamp: string; observedAt: string; expiresAt: string; providerTipoff?: string; receiptHash: string;
    probabilities: { over: number; under: number; push: number } | null;
    expectedValuePercent: number | null;
    modelBinding: Readonly<{ revision: string; sourceHash: string; runtimeHash: string; inputHash: string; outputHash: string }>;
    sourceStatus: 'VERIFIED_AT_CAPTURE'; validationStatus: 'UNVALIDATED';
  }>[];
}>;
type ResearchEvidence = Readonly<{
  id: string;
  kind: string;
  state: string;
  metric: string;
  value: unknown;
  detail: string;
  missingReasons: readonly string[];
  sourceRefs: readonly Readonly<{
    provider: string;
    url: string;
    fetchedAt: string;
    freshness: string;
    sha256: string | null;
  }>[];
}>;
type LiveResult = Readonly<{
  schema: typeof DEEPSIDE2_LIVE_RESULT_SCHEMA;
  status: 'RESEARCH_ONLY' | 'PARTIAL' | 'SOURCE_UNAVAILABLE' | 'NO_ELIGIBLE_GAMES';
  targetDate: string;
  capturedAt: string;
  sourceWindowStartedAt?: string | null;
  sourceCaptureCount: number;
  scheduleFailureCode: string | null;
  gameCount: number;
  games: readonly Readonly<{
    gameId: string;
    matchup: string;
    tipoff: string;
    teams?: Readonly<{
      away: Readonly<{ id: number; abbreviation: string }>;
      home: Readonly<{ id: number; abbreviation: string }>;
    }>;
    status: 'RESEARCHED' | 'PARTIAL' | 'EXPIRED' | 'UNAVAILABLE';
    contextFailureCode: string | null;
    teamFailures: readonly string[];
    sources: readonly Readonly<{ provider: 'ESPN' | 'NBA'; url: string; sha256: string; capturedAt: string }>[];
    playerCount: number;
    receiptHash?: string;
    gamePricedResearch?: readonly Deepside2GameResearchPrice[];
    playerMarkets: readonly Readonly<{
      playerId: number;
      playerName: string;
      teamId: number;
      evidence: readonly ResearchEvidence[];
      markets: readonly PlayerMarketResearch[];
    }>[];
    gameModel: Readonly<{
      version: string;
      validationStatus: 'UNVALIDATED';
      sourceBinding: null;
      status: string;
      projectedHomeScore: number | null;
      projectedAwayScore: number | null;
      projectedMargin: number | null;
      projectedTotal: number | null;
      homeWinProbability: number | null;
      risks: readonly string[];
    }> | null;
  }>[];
  marketCoverage: readonly Readonly<{
    id: string;
    status: 'CONNECTED' | 'PARTIAL' | 'NO_DATA';
    researchedCandidates: number;
    modelValidation: 'UNVALIDATED';
    quoteAcquisition: 'NOT_AUTHORIZED';
    ranking: 'DISABLED';
    publication: 'DISABLED';
  }>[];
  rankedPlays: readonly [];
  limitations: readonly string[];
}>;

type ContextProvider = ReturnType<typeof createNBAContextProvider>;
export type LiveResearchSources = Readonly<{
  getSchedule: typeof getNBASchedule;
  getRoster: typeof getNBATeamRoster;
  getLogs: typeof getNBAPlayerGameLogs;
  createContextProvider: (options: ProviderOptions) => ContextProvider;
  getOfficialInjuries?: typeof collectDeepside2OfficialInjuries;
  getHistoricalReceipt?: (game: NBAGame, signal: AbortSignal) =>
    Promise<Readonly<{ planBytes: Uint8Array; receiptBytes: Uint8Array }> | null>;
  getVerifiedReceipt?: (game: NBAGame, signal: AbortSignal) =>
    Promise<Readonly<{ planBytes: Uint8Array; receiptBytes: Uint8Array }> | null>;
  recordProspective?: (result: LiveResult, jobId: string, computedHash: string, signal: AbortSignal) => Promise<void>;
  now: () => Date;
}>;

export const defaultDeepside2LiveResearchSources: LiveResearchSources = {
  getSchedule: getNBASchedule,
  getRoster: getNBATeamRoster,
  getLogs: getNBAPlayerGameLogs,
  createContextProvider: createNBAContextProvider,
  getOfficialInjuries: collectDeepside2OfficialInjuries,
  now: () => new Date(),
};

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function encode(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

function decode<T>(bytes: Uint8Array): T {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) as T;
  } catch {
    throw new Error('DEEPSIDE2_LIVE_ARTIFACT_INVALID');
  }
}

function encodeLiveResult(result: LiveResult): Uint8Array {
  const serialized = encode(result);
  if (serialized.byteLength > DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES) {
    throw new Error('DEEPSIDE2_LIVE_RESULT_TOO_LARGE');
  }
  const compressed = gzipSync(serialized);
  if (compressed.byteLength > DEEPSIDE2_MAX_ARTIFACT_BYTES) {
    throw new Error('DEEPSIDE2_LIVE_RESULT_TOO_LARGE');
  }
  return compressed;
}

function decodeLiveResult(bytes: Uint8Array): LiveResult {
  const serialized = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? gunzipSync(bytes, { maxOutputLength: DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES })
    : bytes;
  return decode<LiveResult>(serialized);
}

function safeFailure(error: unknown): string {
  if (!(error instanceof Error)) return 'SOURCE_UNAVAILABLE';
  if (/^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)) return error.message;
  if ('code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.code)) {
    return `SOURCE_${error.code}`;
  }
  if (error.name === 'TypeError') return 'SOURCE_TYPE_ERROR';
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return 'SOURCE_TIMEOUT';
  return 'SOURCE_UNAVAILABLE';
}

function playerSourceUrl(playerId: number, season?: number | null): string {
  const url = new URL(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${playerId}/gamelog`);
  if (season != null) url.searchParams.set('season', String(season));
  return url.toString();
}

function rosterSourceUrl(teamId: number): string {
  return `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/roster`;
}

function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  return Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await task(items[index]);
    }
  })).then(() => results);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve));
}

function sourceCollector(context: Deepside2PhaseOperationContext, captures: Capture[]) {
  return async (response: CaptureResponse): Promise<void> => {
    if (!(response.body instanceof Uint8Array) || response.body.byteLength < 1
      || response.body.byteLength > 2 * 1024 * 1024 || hash(response.body) !== response.sha256
      || !Number.isFinite(Date.parse(response.startedAt)) || !Number.isFinite(Date.parse(response.completedAt))
      || Date.parse(response.completedAt) < Date.parse(response.startedAt)
      || !Number.isInteger(response.status) || response.status < 100 || response.status > 599) {
      throw new Error('DEEPSIDE2_LIVE_CAPTURE_INVALID');
    }
    const compressed = gzipSync(response.body);
    if (compressed.byteLength > MAX_COMPRESSED_CAPTURE_BYTES) throw new Error('DEEPSIDE2_LIVE_CAPTURE_TOO_LARGE');
    const artifactHash = await context.persistEvidence(compressed);
    if (artifactHash !== hash(compressed)) throw new Error('DEEPSIDE2_LIVE_CAPTURE_HASH_MISMATCH');
    captures.push({
      requestId: response.requestId ?? null,
      url: response.url,
      startedAt: response.startedAt,
      completedAt: response.completedAt,
      status: response.status,
      sha256: response.sha256,
      artifactHash,
      compression: 'gzip',
      byteLength: response.body.byteLength,
      storedByteLength: compressed.byteLength,
    });
  };
}

function sourceHashFor(captures: readonly Capture[], url: string): string | null {
  const expected = new URL(url);
  return captures.find(capture => {
    if (capture.status < 200 || capture.status >= 300) return false;
    const actual = new URL(capture.url);
    if (actual.origin !== expected.origin || actual.pathname !== expected.pathname) return false;
    return [...expected.searchParams].every(([key, value]) => actual.searchParams.get(key) === value);
  })?.sha256 ?? null;
}

function assertLiveJob(context: Deepside2PhaseOperationContext): LiveInput {
  if (context.job.mode !== 'LIVE_RESEARCH' || hash(context.artifacts.source) !== context.job.sourceHash) {
    throw new Error('DEEPSIDE2_LIVE_REQUEST_HASH_MISMATCH');
  }
  const input = decode<LiveInput>(context.artifacts.source);
  if (!input || input.schema !== DEEPSIDE2_LIVE_INPUT_SCHEMA || input.targetDate !== context.job.targetDate
    || typeof input.query !== 'string' || !input.query.trim() || input.query.length > 240
    || input.pipelineRevision !== undefined && input.pipelineRevision !== 5 && input.pipelineRevision !== 6 && input.pipelineRevision !== 7
      && input.pipelineRevision !== 8 && input.pipelineRevision !== 9
      && input.pipelineRevision !== DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
    || input.repricing !== undefined && (
      !input.repricing || typeof input.repricing !== 'object'
      || input.pipelineRevision !== DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
      || !/^[a-f0-9]{64}$/.test(input.repricing.inputsHash)
      || !Array.isArray(input.repricing.receipts) || !input.repricing.receipts.length
      || input.repricing.receipts.length > MAX_GAMES
      || input.repricing.receipts.some(item => !item || typeof item.gameId !== 'string'
        || Object.keys(item).sort().join(',') !== 'gameId,receiptHash'
        || !/^[a-zA-Z0-9_-]{1,80}$/.test(item.gameId) || !/^[a-f0-9]{64}$/.test(item.receiptHash))
      || input.repricing.receipts.some((item, index, receipts) => index > 0 && receipts[index - 1].gameId >= item.gameId))) {
    throw new Error('DEEPSIDE2_LIVE_REQUEST_INVALID');
  }
  return input;
}

function phase(input: LiveInput, sources: LiveResearchSources) {
  const historyLimit = input.pipelineRevision === undefined ? 10 : MAX_CONTEXT_HISTORY_GAMES_PER_TEAM;
  async function inputsVerified(context: Deepside2PhaseOperationContext): Promise<Uint8Array> {
    assertLiveJob(context);
    if (input.repricing) {
      if (!sources.getVerifiedReceipt || sources.getHistoricalReceipt) throw new Error('DEEPSIDE2_RECEIPT_SOURCE_UNAVAILABLE');
      const originalBytes = await context.readEvidence(input.repricing.inputsHash);
      if (hash(originalBytes) !== input.repricing.inputsHash) throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_INVALID');
      const original = decode<EvidenceManifest>(originalBytes);
      const now = sources.now().getTime();
      const captured = Date.parse(original?.capturedAt);
      const earliest = Array.isArray(original?.captures)
        ? original.captures.reduce((value, capture) => Math.min(value, Date.parse(capture?.startedAt)), Infinity) : NaN;
      if (original?.schema !== DEEPSIDE2_LIVE_INPUTS_SCHEMA || original.targetDate !== input.targetDate
        || !Array.isArray(original.games) || !Array.isArray(original.exclusions) || !Number.isFinite(now)
        || !Number.isFinite(captured) || captured > now || !Number.isFinite(earliest)
        || earliest > captured || now - earliest >= 15 * 60_000
        || new Set(original.games.map(game => game.gameId)).size !== original.games.length) {
        throw new Error('DEEPSIDE2_REPRICING_EVIDENCE_STALE');
      }
      const expected = new Map(input.repricing.receipts.map(item => [item.gameId, item.receiptHash]));
      const games: Array<{ gameId: string; artifactHash: string }> = [];
      for (const reference of original.games) {
        const receiptHash = expected.get(reference.gameId);
        if (!receiptHash) {
          games.push(reference);
          continue;
        }
        const bytes = await context.readEvidence(reference.artifactHash);
        if (hash(bytes) !== reference.artifactHash) throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
        const raw = decode<GameEvidence>(bytes);
        if (raw.game?.id !== reference.gameId || raw.status !== 'SCHEDULED') throw new Error('DEEPSIDE2_LIVE_GAME_IDENTITY_INVALID');
        const tipoff = Date.parse(raw.game.gameTime);
        if (!Number.isFinite(tipoff) || tipoff <= now) throw new Error('DEEPSIDE2_REPRICING_EVIDENCE_STALE');
        const receipt = await sources.getVerifiedReceipt(raw.game, context.signal);
        if (!receipt || !(receipt.planBytes instanceof Uint8Array) || !(receipt.receiptBytes instanceof Uint8Array)
          || !receipt.planBytes.byteLength || receipt.planBytes.byteLength > 1_000_000
          || !receipt.receiptBytes.byteLength || receipt.receiptBytes.byteLength > 2_100_000
          || hash(receipt.receiptBytes) !== receiptHash) throw new Error('DEEPSIDE2_REPRICING_RECEIPT_CHANGED');
        const planHash = await context.persistEvidence(receipt.planBytes);
        const storedReceiptHash = await context.persistEvidence(receipt.receiptBytes);
        if (planHash !== hash(receipt.planBytes) || storedReceiptHash !== receiptHash) {
          throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_HASH_MISMATCH');
        }
        const artifact = encode({ ...raw, historicalReceipt: { planHash, receiptHash, custody: 'VERIFIED_SETTLEMENT' } });
        const artifactHash = await context.persistEvidence(artifact);
        if (artifactHash !== hash(artifact)) throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
        games.push({ gameId: reference.gameId, artifactHash });
        expected.delete(reference.gameId);
      }
      if (expected.size) throw new Error('DEEPSIDE2_LIVE_GAME_IDENTITY_INVALID');
      const repricedAt = sources.now().toISOString();
      if (Date.parse(repricedAt) < now || Date.parse(repricedAt) - earliest >= 15 * 60_000) {
        throw new Error('DEEPSIDE2_REPRICING_EVIDENCE_STALE');
      }
      return encode({ ...original, games, repricedAt } satisfies EvidenceManifest);
    }
    const captures: Capture[] = [];
    const persistCapture = sourceCollector(context, captures);
    let captureFailure: Error | null = null;
    const collector = async (response: CaptureResponse) => {
      try {
        await persistCapture(response);
      } catch (error) {
        captureFailure ??= new Error('DEEPSIDE2_LIVE_CAPTURE_FAILED', { cause: error });
        throw captureFailure;
      }
    };
    const statuses = new Map<string, NBAScheduleStatus>();
    let schedule: NBAGame[] = [];
    let scheduleFailureCode: string | null = null;
    try {
      schedule = await sources.getSchedule(input.targetDate, collector, value => {
        for (const [id, status] of value) statuses.set(id, status);
      });
    } catch (error) {
      if (captureFailure) throw captureFailure;
      scheduleFailureCode = safeFailure(error);
    }

    const now = sources.now().getTime();
    const exclusions: Array<{ gameId: string; reason: string }> = [];
    const eligibleGames = schedule.filter(game => {
      const decision = evaluateNBAUpcomingGame(game, statuses.get(game.id) ?? 'UNKNOWN', input.targetDate, now);
      const reason = decision.reason === 'ELIGIBLE' ? null
        : decision.reason === 'STATUS_UNVERIFIED' || decision.reason === 'INVALID_START' ? 'OFFICIAL_GAME_STATUS_UNVERIFIED'
          : decision.reason === 'COMPLETED' ? 'GAME_ALREADY_COMPLETED'
            : decision.reason === 'WRONG_SLATE_DATE' ? 'TARGET_DATE_MISMATCH'
            : decision.reason === 'STARTED' || decision.reason === 'IN_PROGRESS'
              ? 'GAME_ALREADY_STARTED' : 'OFFICIAL_GAME_NOT_SCHEDULED';
      if (reason) exclusions.push({ gameId: game.id, reason });
      return decision.eligible;
    });
    const eligible = eligibleGames.slice(0, MAX_GAMES);
    for (const game of eligibleGames.slice(MAX_GAMES)) exclusions.push({ gameId: game.id, reason: 'SLATE_GAME_LIMIT' });

    const teamMap = new Map<number, NBATeam>();
    for (const game of eligible) {
      teamMap.set(game.homeTeam.id, game.homeTeam);
      teamMap.set(game.awayTeam.id, game.awayTeam);
    }
    const teams = await mapLimit([...teamMap.values()], 4, async team => {
      try {
        const roster = await sources.getRoster(String(team.id), team, collector);
        const sourceHash = sourceHashFor(captures, rosterSourceUrl(team.id));
        if (!sourceHash || roster.length < 1 || roster.length > MAX_PLAYERS_PER_GAME
          || roster.some(player => player.team?.id !== team.id)) {
          return { team, roster: null, sourceHash, failureCode: 'ROSTER_IDENTITY_OR_COVERAGE_INVALID' } satisfies TeamEvidence;
        }
        return { team, roster, sourceHash, failureCode: null } satisfies TeamEvidence;
      } catch (error) {
        return { team, roster: null, sourceHash: sourceHashFor(captures, rosterSourceUrl(team.id)),
          failureCode: safeFailure(error) } satisfies TeamEvidence;
      }
    });
    if (captureFailure) throw captureFailure;
    const teamsById = new Map(teams.map(team => [team.team.id, team]));

    let officialInjuryFailureCode: string | null = null;
    let officialInjuries = new Map<string, Deepside2OfficialInjury[]>();
    if (input.pipelineRevision !== undefined && input.pipelineRevision >= 6 && eligible.length) {
      const rosters = await Promise.all(teams.flatMap(team => {
          const capture = captures.find(item => item.sha256 === team.sourceHash);
          if (!team.roster || !capture) return [];
          return [(async () => {
            const bytes = gunzipSync(await context.readEvidence(capture.artifactHash), { maxOutputLength: 2 * 1024 * 1024 });
            if (hash(bytes) !== capture.sha256) throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
            const payload = decode<{ team?: { id?: string; displayName?: string }; athletes?: Array<{ id?: string; fullName?: string; displayName?: string }> }>(bytes);
            if (payload.team?.id !== String(team.team.id) || payload.team.displayName !== team.team.displayName
              || !Array.isArray(payload.athletes) || payload.athletes.length !== team.roster!.length
              || new Set(payload.athletes.map(player => player.id)).size !== payload.athletes.length
              || team.roster!.some(player => !payload.athletes!.some(item => item.id === String(player.id)
                && (item.fullName ?? item.displayName) === player.name))) return null;
            return { teamId: team.team.id, players: team.roster!, source: {
              id: `espn-roster:${capture.sha256}`, provider: 'ESPN' as const, url: capture.url, recordId: capture.sha256,
              publishedAt: null, updatedAt: null, fetchedAt: capture.completedAt, freshness: 'FRESH' as const,
            } };
          })()];
      }));
      try {
        if (!sources.getOfficialInjuries) throw new Error('OFFICIAL_INJURY_SOURCE_UNAVAILABLE');
        officialInjuries = await sources.getOfficialInjuries({
          slateDate: input.targetDate, games: eligible,
          rosters: rosters.filter((roster): roster is NonNullable<typeof roster> => roster !== null),
          signal: context.signal, collect: collector,
        });
      } catch (error) {
        if (captureFailure) throw captureFailure;
        if (context.signal.aborted) throw error;
        officialInjuryFailureCode = safeFailure(error);
      }
    }

    const contextProvider = sources.createContextProvider({
      maxRequests: NBA_CONTEXT_PROVIDER_MAX_REQUESTS,
      maxGamesPerTeam: historyLimit,
      collector: collector as ProviderOptions['collector'],
      now: sources.now,
    });
    const contexts = await mapLimit(eligible, MAX_GAMES, async game => {
      try {
        const snapshot = await contextProvider.loadSnapshot({ gameId: game.id, teamId: game.homeTeam.id });
        if (snapshot.target.gameId !== game.id || snapshot.target.homeTeamId !== game.homeTeam.id
          || snapshot.target.awayTeamId !== game.awayTeam.id
          || !Number.isFinite(Date.parse(snapshot.target.startsAt))
          || Date.parse(snapshot.target.startsAt) !== Date.parse(game.gameTime) || snapshot.target.completed) {
          throw new Error('CONTEXT_TARGET_MISMATCH');
        }
        return { gameId: game.id, snapshot, failureCode: null as string | null };
      } catch (error) {
        return { gameId: game.id, snapshot: null, failureCode: safeFailure(error) };
      }
    });
    if (captureFailure) throw captureFailure;
    const contextByGame = new Map(contexts.map(item => [item.gameId, item]));

    const playerRequests = new Map<string, { player: NBAPlayer; teamId: number; season: number | null }>();
    for (const team of teams) {
      const game = eligible.find(candidate => candidate.homeTeam.id === team.team.id || candidate.awayTeam.id === team.team.id);
      if (!game || !team.roster) continue;
      const season = game.season ?? (game.seasonId && /^\d{4}$/.test(game.seasonId) ? Number(game.seasonId) : null);
      for (const player of team.roster) {
        playerRequests.set(`${player.id}:${season ?? 'unknown'}`, { player, teamId: team.team.id, season });
      }
    }
    const playerLogs = await mapLimit([...playerRequests.values()], 4, async request => {
      if (request.season == null) {
        return { player: request.player, teamId: request.teamId, logs: null, sourceHash: null,
          failureCode: 'TARGET_SEASON_UNAVAILABLE' } satisfies PlayerEvidence;
      }
      let logs: NBAGameLogEntry[];
      try {
        logs = await sources.getLogs(request.player.id, request.season, {}, collector);
      } catch (error) {
        return { player: request.player, teamId: request.teamId, logs: null,
          sourceHash: sourceHashFor(captures, playerSourceUrl(request.player.id, request.season)),
          failureCode: safeFailure(error) } satisfies PlayerEvidence;
      }
      let sourceHash = sourceHashFor(captures, playerSourceUrl(request.player.id, request.season));
      if (!sourceHash) {
        const capture = captures.find(item => item.url === playerSourceUrl(request.player.id)
          && item.status >= 200 && item.status < 300);
        if (capture) {
          const bytes = gunzipSync(await context.readEvidence(capture.artifactHash), { maxOutputLength: 2 * 1024 * 1024 });
          if (hash(bytes) !== capture.sha256) throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
          const normalized = normalizeNBAPlayerGameLogs(decode(bytes));
          if (isDeepStrictEqual(logs, normalized) && logs.some(log => log.season === request.season)) sourceHash = capture.sha256;
        }
      }
      if (!sourceHash) return { player: request.player, teamId: request.teamId, logs: null, sourceHash: null,
        failureCode: 'PLAYER_LOG_SOURCE_RECEIPT_MISSING' } satisfies PlayerEvidence;
      return { player: request.player, teamId: request.teamId, logs, sourceHash, failureCode: null } satisfies PlayerEvidence;
    });
    if (captureFailure) throw captureFailure;
    const playerById = new Map(playerLogs.map(item => [item.player.id, item]));

    const gameArtifacts: Array<{ gameId: string; artifactHash: string }> = [];
    for (const game of eligible) {
      const gameTeams = [game.homeTeam, game.awayTeam].map(team => teamsById.get(team.id)
        ?? { team, roster: null, sourceHash: null, failureCode: 'ROSTER_UNAVAILABLE' });
      const players = gameTeams.flatMap(team => (team.roster ?? []).map(player => playerById.get(player.id)
        ?? { player, teamId: team.team.id, logs: null, sourceHash: null, failureCode: 'PLAYER_LOG_UNAVAILABLE' }));
      const contextResult = contextByGame.get(game.id);
      const contextSnapshot = contextResult?.snapshot ?? null;
      const contextFailureCode = contextSnapshot
        ? contextSnapshot.missing.length ? 'CONTEXT_PARTIAL' : null
        : contextResult?.failureCode ?? 'CONTEXT_UNAVAILABLE';
      if (sources.getHistoricalReceipt && sources.getVerifiedReceipt) throw new Error('DEEPSIDE2_RECEIPT_SOURCE_AMBIGUOUS');
      const historicalReceipt = sources.getVerifiedReceipt
        ? await sources.getVerifiedReceipt(game, context.signal)
        : sources.getHistoricalReceipt ? await sources.getHistoricalReceipt(game, context.signal) : null;
      let receiptReference: GameEvidence['historicalReceipt'] = null;
      if (historicalReceipt) {
        const { planBytes, receiptBytes } = historicalReceipt;
        if (!(planBytes instanceof Uint8Array) || !(receiptBytes instanceof Uint8Array)
          || !planBytes.byteLength || planBytes.byteLength > 1_000_000
          || !receiptBytes.byteLength || receiptBytes.byteLength > 2_100_000) {
          throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_INVALID');
        }
        const planHash = await context.persistEvidence(planBytes);
        const receiptHash = await context.persistEvidence(receiptBytes);
        if (planHash !== hash(planBytes) || receiptHash !== hash(receiptBytes)) {
          throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_HASH_MISMATCH');
        }
        receiptReference = { planHash, receiptHash,
          ...(sources.getVerifiedReceipt ? { custody: 'VERIFIED_SETTLEMENT' as const } : {}) };
      }
      const raw: GameEvidence = {
        game,
        status: statuses.get(game.id) ?? 'UNKNOWN',
        teams: gameTeams,
        players,
        contextSnapshot,
        contextFailureCode,
        officialInjuries: officialInjuries.get(game.id) ?? [],
        historicalReceipt: receiptReference,
      };
      const artifactHash = await context.persistEvidence(encode(raw));
      gameArtifacts.push({ gameId: game.id, artifactHash });
    }
    const manifest: EvidenceManifest = {
      schema: DEEPSIDE2_LIVE_INPUTS_SCHEMA,
      targetDate: input.targetDate,
      capturedAt: sources.now().toISOString(),
      scheduleStatus: scheduleFailureCode ? 'UNAVAILABLE' : 'AVAILABLE',
      scheduleFailureCode,
      officialInjuryFailureCode,
      officialInjuryUnmatchedGames: input.pipelineRevision !== undefined && input.pipelineRevision >= 6
        ? eligible.filter(game => !officialInjuries.get(game.id)?.length).length : 0,
      exclusions,
      games: gameArtifacts,
      captures,
    };
    return encode(manifest);
  }

  async function computed(context: Deepside2PhaseOperationContext): Promise<Uint8Array> {
    return withNBAPlayerModelIdentityScope(() => compute(context));
  }

  async function compute(context: Deepside2PhaseOperationContext): Promise<Uint8Array> {
    assertLiveJob(context);
    const modelIdentity = currentNBAPlayerModelIdentity();
    if (!context.artifacts.inputsVerified) throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_MISSING');
    const manifest = decode<EvidenceManifest>(context.artifacts.inputsVerified);
    if (manifest.schema !== DEEPSIDE2_LIVE_INPUTS_SCHEMA || manifest.targetDate !== input.targetDate
      || !Array.isArray(manifest.games) || !Array.isArray(manifest.captures)) {
      throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_INVALID');
    }
    const evaluatedAt = manifest.repricedAt ?? manifest.capturedAt;
    if (!Number.isFinite(Date.parse(manifest.capturedAt)) || !Number.isFinite(Date.parse(evaluatedAt))
      || Date.parse(evaluatedAt) < Date.parse(manifest.capturedAt)
      || (manifest.repricedAt !== undefined) !== (input.repricing !== undefined)) {
      throw new Error('DEEPSIDE2_LIVE_EVIDENCE_MANIFEST_INVALID');
    }
    for (let index = 0; index < manifest.captures.length; index++) {
      if (index % 8 === 0) await yieldToEventLoop();
      const capture = manifest.captures[index];
      if (capture.compression !== 'gzip' || !Number.isSafeInteger(capture.byteLength) || capture.byteLength < 1
        || capture.byteLength > 2 * 1024 * 1024 || !Number.isSafeInteger(capture.storedByteLength)
        || capture.storedByteLength < 1 || capture.storedByteLength > MAX_COMPRESSED_CAPTURE_BYTES) {
        throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
      }
      const compressed = await context.readEvidence(capture.artifactHash);
      if (compressed.byteLength !== capture.storedByteLength || hash(compressed) !== capture.artifactHash) {
        throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
      }
      const raw = gunzipSync(compressed, { maxOutputLength: 2 * 1024 * 1024 });
      if (raw.byteLength !== capture.byteLength || hash(raw) !== capture.sha256) {
        throw new Error('DEEPSIDE2_LIVE_SOURCE_ARTIFACT_INVALID');
      }
    }
    const games = await mapLimit(manifest.games, 2, async reference => {
      const rawBytes = await context.readEvidence(reference.artifactHash);
      const raw = decode<GameEvidence>(rawBytes);
      if (raw.game.id !== reference.gameId || raw.status !== 'SCHEDULED') throw new Error('DEEPSIDE2_LIVE_GAME_IDENTITY_INVALID');
      const sourceUrls = new Set<string>();
      for (const team of raw.teams) {
        const capture = manifest.captures.find(item => item.sha256 === team.sourceHash);
        if (capture) sourceUrls.add(capture.url);
      }
      if (raw.contextSnapshot) {
        const contextRefs = [
          raw.contextSnapshot.target.source,
          raw.contextSnapshot.injuryFeed.source,
          ...raw.contextSnapshot.injuries.flatMap(item => [item.source, ...(item.identitySource ? [item.identitySource] : [])]),
          ...raw.contextSnapshot.news.map(item => item.source),
        ];
        for (const ref of contextRefs) if (ref) sourceUrls.add(ref.url);
      }
      for (const injury of raw.officialInjuries ?? []) {
        sourceUrls.add(injury.report.url);
        sourceUrls.add(injury.identity.url);
      }
      const scheduleCapture = manifest.captures.find(item => item.url.includes('/scoreboard'));
      if (scheduleCapture) sourceUrls.add(scheduleCapture.url);
      const sources = manifest.captures.filter(capture => capture.status >= 200 && capture.status < 300
        && sourceUrls.has(capture.url)).map(capture => ({
        provider: capture.url.startsWith('https://ak-static.cms.nba.com/') ? 'NBA' as const : 'ESPN' as const,
        url: capture.url,
        sha256: capture.sha256,
        capturedAt: capture.completedAt,
      }));
      const start = Date.parse(raw.game.gameTime);
      const snapshot = raw.contextSnapshot && raw.officialInjuries?.length
        ? mergeDeepside2OfficialInjuries(raw.contextSnapshot, raw.officialInjuries, manifest.capturedAt)
        : raw.contextSnapshot;
      const researchTime = input.pipelineRevision === DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
        ? Date.parse(evaluatedAt) : snapshot ? Date.parse(snapshot.asOf) : Date.parse(manifest.capturedAt);
      if (!Number.isFinite(start) || !Number.isFinite(researchTime) || researchTime >= start) {
        return {
          gameId: raw.game.id, matchup: `${raw.game.awayTeam.abbreviation} @ ${raw.game.homeTeam.abbreviation}`,
          tipoff: raw.game.gameTime, status: 'EXPIRED' as const, contextFailureCode: raw.contextFailureCode,
          teamFailures: raw.teams.flatMap(team => team.failureCode ? [team.failureCode] : []), sources,
          playerCount: raw.players.length, playerMarkets: [],
          gameModel: null,
        };
      }
      const gameModel = snapshot ? projectNBAGame({ snapshot,
        predictionAt: input.pipelineRevision === DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
          ? evaluatedAt : snapshot.asOf, intelligence: null }) : null;
      let historicalReceipt: Awaited<ReturnType<typeof readDeepside2HistoricalReceipt>> | null = null;
      if (raw.historicalReceipt) {
        const [planBytes, receiptBytes] = await Promise.all([
          context.readEvidence(raw.historicalReceipt.planHash),
          context.readEvidence(raw.historicalReceipt.receiptHash),
        ]);
        if (hash(planBytes) !== raw.historicalReceipt.planHash || hash(receiptBytes) !== raw.historicalReceipt.receiptHash) {
          throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_HASH_MISMATCH');
        }
        historicalReceipt = await readDeepside2HistoricalReceipt({
          game: raw.game, players: raw.players.map(item => item.player), planBytes, receiptBytes, evaluatedAt,
        });
      }
      const playerMarkets = await mapLimit(raw.players, 1, async player => {
        await yieldToEventLoop();
        if (!player.logs || !player.sourceHash) return {
          playerId: player.player.id, playerName: player.player.name, teamId: player.teamId,
          contextIncomplete: true,
          evidence: [],
          markets: PLAYER_MARKETS.map(entry => ({
            id: entry.id, market: entry.market, label: NBA_MARKET_LABELS[entry.market],
            projection: null, uncertainty: null, expectedMinutes: null, sampleSize: 0, usableSampleSize: 0,
            reliability: 'UNAVAILABLE', reasons: [player.failureCode ?? 'PLAYER_LOG_UNAVAILABLE'],
            modelBinding: null, probabilities: null, expectedValuePercent: null,
            classification: 'UNVALIDATED_RESEARCH' as const,
          })),
        };
        const teamId = player.teamId;
        const targetSeason = raw.game.season ?? seasonNumberFromAgent2(snapshot?.target.seasonId ?? null);
        const targetPhaseFromContext = seasonPhaseForAgent2(snapshot?.target.phase ?? raw.game.phase ?? 'UNKNOWN',
          snapshot?.target.round ?? raw.game.round ?? null);
        const targetPhase: 'UNKNOWN' | 'REGULAR' | 'PLAY_IN' | 'POSTSEASON' =
          targetPhaseFromContext === 'REGULAR' || targetPhaseFromContext === 'PLAY_IN'
          || targetPhaseFromContext === 'POSTSEASON' ? targetPhaseFromContext : 'UNKNOWN';
        const observations = nbaObservedGamesFromLogs([...player.logs]).map(row => ({
          ...row, source: `ESPN_PLAYER_GAMELOG:${player.sourceHash}`,
        }));
        let researchContext = null;
        let contextFailureCode = raw.contextFailureCode;
        if (snapshot) {
          try {
            researchContext = buildNBAResearchContext({
              playerId: player.player.id, teamId, gameId: raw.game.id,
              asOf: snapshot.asOf,
            }, snapshot);
          } catch (error) {
            contextFailureCode = safeFailure(error);
          }
        }
        const contextIncomplete = !researchContext || researchContext.coverage.missing.length > 0
          || researchContext.evidence.some(item => item.state !== 'AVAILABLE');
        const markets = PLAYER_MARKETS.map(entry => {
          const modelInput = {
            playerId: player.player.id,
            teamId,
            playerName: player.player.name,
            market: entry.market,
            targetPhase,
            targetSeason,
            targetGameId: raw.game.id,
            targetTipoff: raw.game.gameTime,
            observations,
            injury: snapshot?.injuryFeed.state === 'UNAVAILABLE' ? 'FEED_UNAVAILABLE' as const : 'UNKNOWN' as const,
            researchContext,
            researchOnly: true,
            evaluatedAt: snapshot?.asOf ?? manifest.capturedAt,
          };
          const prediction = predictNBAMarket(modelInput);
          const binding = prediction.modelBinding;
          // The model has just generated these hashes; replaying the same object here repeats canonical hashing.
          if (!binding || binding.revision !== modelIdentity.revision
            || binding.sourceHash !== modelIdentity.sourceHash || binding.runtimeHash !== modelIdentity.runtimeHash) {
            throw new Error('DEEPSIDE2_PLAYER_MODEL_BINDING_INVALID');
          }
          const quotes = historicalReceipt?.quotesByPlayer.get(player.player.id)?.filter(quote =>
            getNBAMarketMetadata(quote.sourceMarket)?.canonicalMarketKey === entry.market
            && quote.line !== null && ['Over', 'Under'].includes(quote.selection)) ?? [];
          const pricedQuotes = quotes.map(quote => {
            const direction = quote.selection === 'Over' ? 'over' as const : 'under' as const;
            const opposite = quotes.find(item => item.bookKey === quote.bookKey && item.book === quote.book
              && item.sourceMarket === quote.sourceMarket && item.line === quote.line
              && item.updatedAt === quote.updatedAt && item.selection !== quote.selection);
            const priced = predictNBAMarket({ ...modelInput, evaluatedAt,
              line: quote.line, direction, americanOdds: quote.odds, sportsbook: quote.bookKey,
              quoteTimestamp: quote.updatedAt,
              oppositeQuote: opposite ? { market: entry.market, line: quote.line!, direction: direction === 'over' ? 'under' : 'over',
                americanOdds: opposite.odds, sportsbook: opposite.bookKey, quoteTimestamp: opposite.updatedAt } : null,
            });
            if (!priced.modelBinding || priced.modelBinding.revision !== modelIdentity.revision
              || priced.modelBinding.sourceHash !== modelIdentity.sourceHash
              || priced.modelBinding.runtimeHash !== modelIdentity.runtimeHash) {
              throw new Error('DEEPSIDE2_PLAYER_MODEL_BINDING_INVALID');
            }
            return { line: quote.line!, direction, americanOdds: quote.odds, sportsbook: quote.book,
              sportsbookKey: quote.bookKey, oppositeAmericanOdds: opposite?.odds ?? null,
              quoteTimestamp: quote.updatedAt, observedAt: quote.observedAt, receiptHash: historicalReceipt!.receiptHash,
              probabilities: priced.probabilities, expectedValuePercent: priced.expectedValuePercent,
              modelBinding: priced.modelBinding };
          });
          const verified = raw.historicalReceipt?.custody === 'VERIFIED_SETTLEMENT';
          const historicalPricing = verified ? [] : pricedQuotes.map(price => ({ ...price,
            sourceStatus: 'HISTORICAL_EXPIRED_UNAUTHENTICATED' as const, validationStatus: 'UNVALIDATED' as const }));
          const providerTipoff = input.pipelineRevision === DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
            ? historicalReceipt?.providerTipoff : undefined;
          const pricedResearch = verified ? pricedQuotes.map(price => ({ ...price,
            ...(providerTipoff ? { providerTipoff } : {}),
            expiresAt: new Date(Math.min(Date.parse(price.quoteTimestamp) + 300_000,
              Date.parse(raw.game.gameTime), providerTipoff ? Date.parse(providerTipoff) : Infinity)).toISOString(),
            sourceStatus: 'VERIFIED_AT_CAPTURE' as const, validationStatus: 'UNVALIDATED' as const })) : [];
          return {
            id: entry.id,
            market: entry.market,
            label: NBA_MARKET_LABELS[entry.market],
            projection: prediction.expectedStat,
            uncertainty: prediction.statUncertainty,
            expectedMinutes: prediction.expectedMinutes,
            sampleSize: prediction.sampleSize,
            usableSampleSize: prediction.availableSampleSize,
            reliability: prediction.reliability,
            reasons: [...new Set([...prediction.reasons, ...(contextFailureCode ? [contextFailureCode] : []),
              ...(contextIncomplete ? ['PLAYER_CONTEXT_PARTIAL'] : [])])],
            modelBinding: prediction.modelBinding ?? null,
            probabilities: null,
            expectedValuePercent: null,
            classification: 'UNVALIDATED_RESEARCH' as const,
            ...(historicalPricing.length ? { historicalPricing } : {}),
            ...(pricedResearch.length ? { pricedResearch } : {}),
          };
        });
        return {
          playerId: player.player.id,
          playerName: player.player.name,
          teamId,
          contextIncomplete,
          evidence: [
            ...(researchContext?.evidence.map(item => ({
              id: item.id,
              kind: item.kind,
              state: item.state,
              metric: item.metric,
              value: item.value,
              detail: item.detail,
              missingReasons: item.missingReasons,
              sourceRefs: item.sourceRefs.map(source => ({
                provider: source.provider,
                url: source.url,
                fetchedAt: source.fetchedAt,
                freshness: source.freshness,
                sha256: sourceHashFor(manifest.captures, source.url),
              })),
            })) ?? []),
            {
              id: `player-game-logs:${player.player.id}`,
              kind: 'SOURCE',
              state: 'AVAILABLE',
              metric: 'historical_player_game_logs',
              value: player.logs.length,
              detail: 'ESPN player game-log capture used for projection inputs; it does not confirm future availability or minutes.',
              missingReasons: [],
              sourceRefs: [{
                provider: 'ESPN',
                url: manifest.captures.find(capture => capture.sha256 === player.sourceHash)?.url
                  ?? playerSourceUrl(player.player.id, targetSeason),
                fetchedAt: manifest.captures.find(capture => capture.sha256 === player.sourceHash)?.completedAt ?? manifest.capturedAt,
                freshness: 'UNKNOWN',
                sha256: player.sourceHash,
              }],
            },
          ],
          markets,
        };
      });
      const teamFailures = raw.teams.flatMap(team => team.failureCode ? [team.failureCode] : []);
      const playerLogsIncomplete = raw.players.some(player => player.failureCode
        || !player.logs?.length || !player.sourceHash);
      const playerContextIncomplete = playerMarkets.some(player => player.contextIncomplete);
      const gamePricedResearch = input.pipelineRevision === DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION
        && gameModel && historicalReceipt && raw.historicalReceipt?.custody === 'VERIFIED_SETTLEMENT'
        ? priceDeepside2GameResearch(gameModel, historicalReceipt.gameQuotes, historicalReceipt.receiptHash, historicalReceipt.gameBinding) : [];
      return {
        gameId: raw.game.id,
        matchup: `${raw.game.awayTeam.abbreviation} @ ${raw.game.homeTeam.abbreviation}`,
        tipoff: raw.game.gameTime,
        teams: {
          away: { id: raw.game.awayTeam.id, abbreviation: raw.game.awayTeam.abbreviation },
          home: { id: raw.game.homeTeam.id, abbreviation: raw.game.homeTeam.abbreviation },
        },
        status: playerMarkets.length
          ? (teamFailures.length || playerLogsIncomplete || playerContextIncomplete || raw.contextFailureCode
            ? 'PARTIAL' as const : 'RESEARCHED' as const)
          : 'UNAVAILABLE' as const,
        contextFailureCode: raw.contextFailureCode ?? (playerContextIncomplete ? 'PLAYER_CONTEXT_PARTIAL' : null),
        teamFailures,
        sources,
        playerCount: playerMarkets.length,
        ...(raw.historicalReceipt?.custody === 'VERIFIED_SETTLEMENT' && historicalReceipt
          ? { receiptHash: historicalReceipt.receiptHash } : {}),
        ...(gamePricedResearch.length ? { gamePricedResearch } : {}),
        playerMarkets: playerMarkets.map(player => ({
          playerId: player.playerId, playerName: player.playerName, teamId: player.teamId,
          evidence: player.evidence, markets: player.markets,
        })),
        gameModel: gameModel ? {
          version: gameModel.modelVersion,
          validationStatus: 'UNVALIDATED' as const,
          sourceBinding: null,
          status: gameModel.status,
          projectedHomeScore: gameModel.means?.homeScore ?? null,
          projectedAwayScore: gameModel.means?.awayScore ?? null,
          projectedMargin: gameModel.means?.margin ?? null,
          projectedTotal: gameModel.means?.total ?? null,
          homeWinProbability: gameModel.homeWinProbability,
          risks: gameModel.risks,
        } : null,
      };
    });

    const candidateCounts = new Map<string, number>(NBA_FULL_SLATE_MARKETS.map(id => [id, 0]));
    for (const game of games) {
      for (const player of game.playerMarkets) for (const market of player.markets) {
        candidateCounts.set(market.id, (candidateCounts.get(market.id) ?? 0) + Number(market.projection != null));
      }
      if (game.gameModel?.status === 'AVAILABLE') {
        for (const id of GAME_MARKETS) candidateCounts.set(id, (candidateCounts.get(id) ?? 0) + 1);
      }
    }
    const slateTruncated = manifest.exclusions.some(exclusion => exclusion.reason === 'SLATE_GAME_LIMIT');
    const result: LiveResult = {
      schema: DEEPSIDE2_LIVE_RESULT_SCHEMA,
      status: manifest.scheduleStatus === 'UNAVAILABLE' ? 'SOURCE_UNAVAILABLE'
        : games.length === 0 ? 'NO_ELIGIBLE_GAMES'
          : slateTruncated || games.some(game => game.status !== 'RESEARCHED') ? 'PARTIAL' : 'RESEARCH_ONLY',
      targetDate: manifest.targetDate,
      capturedAt: evaluatedAt,
      sourceWindowStartedAt: manifest.captures.reduce<string | null>((earliest, capture) =>
        earliest === null || capture.startedAt < earliest ? capture.startedAt : earliest, null),
      sourceCaptureCount: manifest.captures.length,
      scheduleFailureCode: manifest.scheduleFailureCode,
      gameCount: games.length,
      games,
      marketCoverage: NBA_FULL_SLATE_MARKETS.map(id => ({
        id,
        status: !games.length ? 'NO_DATA' as const
          : !slateTruncated && candidateCounts.get(id) && games.every(game => game.status === 'RESEARCHED')
            && candidateCounts.get(id) === (GAME_MARKETS.some(market => market === id)
              ? games.length : games.reduce((sum, game) => sum + game.playerCount, 0))
            ? 'CONNECTED' as const : 'PARTIAL' as const,
        researchedCandidates: candidateCounts.get(id) ?? 0,
        modelValidation: 'UNVALIDATED' as const,
        quoteAcquisition: 'NOT_AUTHORIZED' as const,
        ranking: 'DISABLED' as const,
        publication: 'DISABLED' as const,
      })),
      rankedPlays: [] as const,
      limitations: [
        'Live ESPN schedule, roster, game-log and context sources are retained by content hash; provider coverage may be incomplete.',
        ...(manifest.officialInjuryFailureCode ? [`Official NBA injury report unavailable: ${manifest.officialInjuryFailureCode}.`] : []),
        ...(!manifest.officialInjuryFailureCode && manifest.officialInjuryUnmatchedGames
          ? [`Official NBA injury rows could not be matched for ${manifest.officialInjuryUnmatchedGames} games; unreported availability remains unknown.`] : []),
        ...(slateTruncated ? ['Some eligible games exceeded the slate processing limit and were not researched.'] : []),
        `Historical context is bounded to ${historyLimit} completed games per team within the free ESPN request budget; missing evidence remains marked partial.`,
        'Player model outputs are unvalidated research projections. No sportsbook purchase was made for this search.',
        ...(games.some(game => game.playerMarkets.some(player => player.markets.some(market =>
          'historicalPricing' in market && market.historicalPricing?.length)))
          ? ['Historical receipt prices are expired and independently unauthenticated; model probabilities and EV are unvalidated diagnostics, not picks.'] : []),
        'Research estimates require current retained, settlement-verified quotes; prices expire five minutes after the provider update or at tipoff, whichever comes first.',
        'Game-line estimates are unvalidated; their model source revision is not independently verified or admitted for recommendations.',
        'Research estimates are not validated picks. Betting recommendations remain disabled.',
      ],
    };
    return encodeLiveResult(result);
  }

  async function reconciled(context: Deepside2PhaseOperationContext): Promise<Uint8Array> {
    if (!context.artifacts.computed) throw new Error('DEEPSIDE2_LIVE_COMPUTED_RESULT_MISSING');
    const result = decodeLiveResult(context.artifacts.computed);
    if (result.schema !== DEEPSIDE2_LIVE_RESULT_SCHEMA || result.targetDate !== input.targetDate
      || result.rankedPlays.length !== 0 || result.marketCoverage.length !== NBA_FULL_SLATE_MARKETS.length
      || result.marketCoverage.some(item => item.modelValidation !== 'UNVALIDATED'
        || item.quoteAcquisition !== 'NOT_AUTHORIZED' || item.ranking !== 'DISABLED' || item.publication !== 'DISABLED')) {
      throw new Error('DEEPSIDE2_LIVE_RESULT_RECONCILIATION_FAILED');
    }
    const identity = currentNBAPlayerModelIdentity();
    for (const game of result.games) {
      if (game.receiptHash !== undefined && (!/^[a-f0-9]{64}$/.test(game.receiptHash)
        || game.gamePricedResearch?.some(price => price.receiptHash !== game.receiptHash)
        || game.playerMarkets.some(player => player.markets.some(market =>
          market.pricedResearch?.some(price => price.receiptHash !== game.receiptHash))))) {
        throw new Error('DEEPSIDE2_PRICING_POLICY_FAILED');
      }
      if (game.gamePricedResearch?.some(price => !validDeepside2GameResearchPrice(price, game.tipoff, result.capturedAt))) {
        throw new Error('DEEPSIDE2_GAME_PRICING_POLICY_FAILED');
      }
    }
    for (const game of result.games) for (const player of game.playerMarkets) {
      if (player.markets.length !== PLAYER_MARKETS.length) throw new Error('DEEPSIDE2_LIVE_MARKET_COVERAGE_FAILED');
      for (const market of player.markets) {
        if (market.classification !== 'UNVALIDATED_RESEARCH' || market.probabilities !== null || market.expectedValuePercent !== null) {
          throw new Error('DEEPSIDE2_LIVE_RESEARCH_POLICY_FAILED');
        }
        if (market.historicalPricing?.some(price => price.sourceStatus !== 'HISTORICAL_EXPIRED_UNAUTHENTICATED')
          || market.pricedResearch?.some(price => price.sourceStatus !== 'VERIFIED_AT_CAPTURE')) {
          throw new Error('DEEPSIDE2_PRICING_POLICY_FAILED');
        }
        const prices = [...market.historicalPricing ?? [], ...market.pricedResearch ?? []];
        if (prices.some(price => {
          const expected = price.probabilities && nbaExpectedValuePercent({
            outcomes: price.probabilities, direction: price.direction, americanOdds: price.americanOdds,
          });
          return !['HISTORICAL_EXPIRED_UNAUTHENTICATED', 'VERIFIED_AT_CAPTURE'].includes(price.sourceStatus)
          || price.sourceStatus === 'VERIFIED_AT_CAPTURE' && (!('expiresAt' in price)
            || price.providerTipoff !== undefined && (!Number.isFinite(Date.parse(price.providerTipoff))
              || Math.abs(Date.parse(price.providerTipoff) - Date.parse(game.tipoff)) > 900_000)
            || Date.parse(price.expiresAt) !== Math.min(Date.parse(price.quoteTimestamp) + 300_000, Date.parse(game.tipoff),
              price.providerTipoff ? Date.parse(price.providerTipoff) : Infinity)
            || Date.parse(price.expiresAt) <= Date.parse(result.capturedAt))
          || price.validationStatus !== 'UNVALIDATED' || !/^[a-f0-9]{64}$/.test(price.receiptHash)
          || !Number.isFinite(price.line) || !Number.isInteger(price.americanOdds)
          || price.americanOdds < -600 || price.americanOdds > -100 && price.americanOdds < 100
          || !['over', 'under'].includes(price.direction) || !price.sportsbook.trim()
          || !Number.isFinite(Date.parse(price.quoteTimestamp)) || !Number.isFinite(Date.parse(price.observedAt))
          || Date.parse(price.quoteTimestamp) > Date.parse(price.observedAt)
          || Date.parse(price.observedAt) > Date.parse(result.capturedAt)
          || Date.parse(result.capturedAt) >= Date.parse(game.tipoff)
          || !price.modelBinding || price.modelBinding.revision !== identity.revision || price.modelBinding.sourceHash !== identity.sourceHash
          || price.modelBinding.runtimeHash !== identity.runtimeHash
          || price.probabilities !== null && [price.probabilities.over, price.probabilities.under, price.probabilities.push]
            .some(value => !Number.isFinite(value) || value < 0 || value > 1)
          || price.probabilities !== null && Math.abs(price.probabilities.over + price.probabilities.under + price.probabilities.push - 1) > 1e-8
          || price.expectedValuePercent !== null && (!Number.isFinite(price.expectedValuePercent)
            || !price.probabilities || expected === null || Math.abs(price.expectedValuePercent - expected) > 1e-8);
        })) {
          throw new Error('DEEPSIDE2_PRICING_POLICY_FAILED');
        }
        if (market.modelBinding && (market.modelBinding.revision !== identity.revision
          || market.modelBinding.sourceHash !== identity.sourceHash || market.modelBinding.runtimeHash !== identity.runtimeHash)) {
          throw new Error('DEEPSIDE2_LIVE_MODEL_REVISION_MISMATCH');
      }
      }
    }
    if (sources.recordProspective) {
      const computedHash = context.job.phaseOutputs.computed;
      if (!computedHash) throw new Error('DEEPSIDE2_LIVE_COMPUTED_RESULT_MISSING');
      await sources.recordProspective(result, context.job.jobId, computedHash, context.signal);
    }
    return context.artifacts.computed;
  }

  return { inputsVerified, computed, reconciled };
}

export function createDeepside2LiveResearchOperations(sources: LiveResearchSources = defaultDeepside2LiveResearchSources) {
  return {
    inputsVerified(context: Deepside2PhaseOperationContext) {
      const input = assertLiveJob(context);
      return phase(input, sources).inputsVerified(context);
    },
    computed(context: Deepside2PhaseOperationContext) {
      const input = assertLiveJob(context);
      return phase(input, sources).computed(context);
    },
    reconciled(context: Deepside2PhaseOperationContext) {
      const input = assertLiveJob(context);
      return phase(input, sources).reconciled(context);
    },
  };
}

export function encodeDeepside2LiveInput(query: string, targetDate: string): Uint8Array {
  return encode({ schema: DEEPSIDE2_LIVE_INPUT_SCHEMA, query, targetDate,
    pipelineRevision: DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION } satisfies LiveInput);
}

export function readDeepside2LiveInputQuery(bytes: Uint8Array, targetDate: string): string {
  const input = decode<LiveInput>(bytes);
  if (!input || input.schema !== DEEPSIDE2_LIVE_INPUT_SCHEMA || input.targetDate !== targetDate
    || input.repricing !== undefined || typeof input.query !== 'string'
    || !input.query.trim() || input.query.length > 240) throw new Error('DEEPSIDE2_LIVE_REQUEST_INVALID');
  return input.query;
}

export function encodeDeepside2RepricingInput(
  query: string, targetDate: string, repricing: NonNullable<LiveInput['repricing']>,
): Uint8Array {
  return encode({ schema: DEEPSIDE2_LIVE_INPUT_SCHEMA, query, targetDate,
    pipelineRevision: DEEPSIDE2_LIVE_RESEARCH_PIPELINE_REVISION, repricing } satisfies LiveInput);
}

export function parseDeepside2LiveResult(bytes: Uint8Array): LiveResult {
  const result = decodeLiveResult(bytes);
  if (result.schema !== DEEPSIDE2_LIVE_RESULT_SCHEMA || !Array.isArray(result.games)
    || !Array.isArray(result.marketCoverage) || result.marketCoverage.length !== NBA_FULL_SLATE_MARKETS.length
    || result.rankedPlays.length !== 0) throw new Error('DEEPSIDE2_LIVE_RESULT_INVALID');
  return result;
}

export type Deepside2LiveResearchResult = LiveResult;
