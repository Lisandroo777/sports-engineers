import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readNBAArchivedPublicEvidence, readNBAArchivedSourceCaptures,
  restoreNBAArchivedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import type { Deepside2ExecutionRecord } from './executionStateCore';
import type { Deepside2PhaseOperationContext } from './historicalWorker';
import { createDeepside2LiveResearchExecutionController } from './executionController';
import { createDeepside2LocalArtifactStore } from './localArtifacts';
import { createDeepside2LocalExecutionStateStore, initializeDeepside2LocalExecutionStateStore } from './localExecutionState';
import {
  createDeepside2LiveResearchOperations,
  encodeDeepside2LiveInput,
  encodeDeepside2RepricingInput,
  parseDeepside2LiveResult,
  type LiveResearchSources,
} from './liveResearchPipeline';
import { createNBAContextProvider } from '../context/provider';
import { historicalFixture } from '../prediction/gameLines/fixtures';
import { projectNBAGame } from '../prediction/gameLines/model';
import { normalizeNBAScheduleStatuses } from '../schedule';
import { collectDeepside2OfficialInjuries } from './officialInjuries';
import { createDeepside2VerifiedReceiptSource } from './verifiedReceiptSource';
import { listPermanentPurchasedResearchByDate } from '../prediction/purchasedResearchIndexStore';
import { readV1AcquisitionHistory } from '../prediction/v1RetainedReceipts';
import { rankDeepside2Research } from './researchRanking';
import { expireDeepside2ResearchPrices } from './researchPriceFreshness';
import { deepside2ProspectiveDiagnostics } from './prospectiveResearch';
import type { NBAContextSnapshot } from '../context/types';
import type { NBAESPNCollector, NBAESPNResponseCapture } from '../client';
import type { NBAGame, NBAGameLogEntry, NBAPlayer, NBATeam } from '../types';

const encoder = new TextEncoder();
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const capturedAt = '2026-03-01T10:00:00.000Z';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function capture(url: string, collector: NBAESPNCollector, capturedAtOverride = capturedAt) {
  const body = encoder.encode(JSON.stringify({ source: url }));
  await collector({
    requestId: 'test-capture',
    url,
    startedAt: capturedAtOverride,
    completedAt: capturedAtOverride,
    status: 200,
    sha256: hash(body),
    body,
  } satisfies NBAESPNResponseCapture);
}

function makeSource(capturedAtOverride = capturedAt): LiveResearchSources {
  const home: NBATeam = { id: 1, name: 'Home', displayName: 'Home Team', abbreviation: 'HOM', logoUrl: null };
  const away: NBATeam = { id: 2, name: 'Away', displayName: 'Away Team', abbreviation: 'AWY', logoUrl: null };
  const game: NBAGame = {
    id: 'test-game',
    gameTime: '2026-03-01T23:00:00.000Z',
    seasonId: '2025',
    season: 2025,
    phase: 'REGULAR',
    round: null,
    homeTeam: home,
    awayTeam: away,
    homeScore: null,
    awayScore: null,
    completed: false,
  };
  const playerFor = (id: number, team: NBATeam): NBAPlayer => ({
    id, name: `Player ${id}`, position: 'G', team, jersey: null, headshotUrl: null,
  });
  const logsFor = (id: number): NBAGameLogEntry[] => Array.from({ length: 10 }, (_, index) => ({
    gameId: `${id}-${index}`,
    date: `2026-02-${String(19 - index).padStart(2, '0')}`,
    season: 2025,
    phase: 'REGULAR',
    round: null,
    opponent: 'Opponent',
    opponentAbbreviation: 'OPP',
    homeAway: 'home',
    result: null,
    stats: {
      minutes: 30,
      points: 15 + index,
      totalRebounds: 5,
      assists: 4,
      threePointFieldGoalsMade: 2,
      steals: 1,
      blocks: 1,
      turnovers: 2,
    },
  }));
  const fetcher: typeof fetch = async () => { throw new Error('TEST_NETWORK_DISABLED'); };

  return {
    async getSchedule(date, collector, onStatuses) {
      if (!collector) throw new Error('TEST_CAPTURE_REQUIRED');
      await capture(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date?.replaceAll('-', '')}`, collector, capturedAtOverride);
      onStatuses?.(new Map([[game.id, 'SCHEDULED']]));
      return [game];
    },
    async getRoster(teamId, team, collector) {
      if (!collector || !team) throw new Error('TEST_CAPTURE_REQUIRED');
      await capture(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/roster`, collector, capturedAtOverride);
      return [playerFor(Number(teamId), team)];
    },
    async getLogs(playerId, season, _options, collector) {
      if (!collector || season == null) throw new Error('TEST_CAPTURE_REQUIRED');
      await capture(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${playerId}/gamelog?season=${season}`, collector, capturedAtOverride);
      return logsFor(Number(playerId));
    },
    createContextProvider(options) {
      return createNBAContextProvider({ ...options, fetcher });
    },
    now: () => new Date(capturedAtOverride),
  };
}

function makeContext(
  sourceBytes: Uint8Array,
  artifacts: Partial<Deepside2PhaseOperationContext['artifacts']> = {},
  evidence = new Map<string, Uint8Array>(),
  onRead?: () => void,
  targetDate = '2026-03-01',
) {
  const jobId = 'a'.repeat(64);
  const job: Deepside2ExecutionRecord = {
    schemaVersion: 1,
    jobId,
    mode: 'LIVE_RESEARCH',
    targetDate,
    historicalCutoffMs: 0,
    sourceHash: hash(sourceBytes),
    requestHash: hash(encoder.encode('request')),
    status: 'RUNNING',
    phase: 'PLANNED',
    phaseOutputs: { inputsVerified: null, computed: null, reconciled: null },
    attempt: 1,
    revision: 1,
    leaseEpoch: 1,
    leaseOwner: 'b'.repeat(64),
    resultHash: null,
    failureCode: null,
    paidAcquisition: 'DISABLED',
    publication: 'DISABLED',
    events: [],
    integrityHash: 'test-only',
  };
  const context: Deepside2PhaseOperationContext = {
    job,
    artifacts: { source: sourceBytes, ...artifacts },
    signal: new AbortController().signal,
    async persistEvidence(bytes) {
      const digest = hash(bytes);
      evidence.set(digest, Uint8Array.from(bytes));
      return digest;
    },
    async readEvidence(digest) {
      onRead?.();
      const bytes = evidence.get(digest);
      if (!bytes) throw new Error('TEST_EVIDENCE_NOT_FOUND');
      return Uint8Array.from(bytes);
    },
  };
  return { context, evidence };
}

function contextSnapshotFor(game: NBAGame, asOf: string): NBAContextSnapshot {
  const phase = game.phase === 'PRESEASON' || game.phase === 'REGULAR' || game.phase === 'POSTSEASON'
    ? game.phase : 'UNKNOWN';
  return {
    target: {
      gameId: game.id, seasonId: game.seasonId ?? null, phase, startsAt: game.gameTime,
      completed: game.completed, completedAt: null, homeTeamId: game.homeTeam.id, awayTeamId: game.awayTeam.id,
      homeScore: null, awayScore: null, venueId: null, venueName: null, neutralSite: null, round: null,
      seriesEventIds: [], teams: [], plays: [],
      source: { id: `summary:${game.id}`, provider: 'ESPN',
        url: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${game.id}`,
        recordId: null, publishedAt: null, updatedAt: null, fetchedAt: asOf, freshness: 'UNKNOWN' },
    },
    asOf, games: [], calendar: [], injuries: [], injuryFeed: { state: 'AVAILABLE', source: null }, news: [],
    missing: ['Historical summary coverage is limited in this fixture.'],
  };
}

function makeSlateSource(games: readonly NBAGame[], now: Date) {
  const base = makeSource(now.toISOString());
  let activeContexts = 0;
  let maximumContexts = 0;
  let contextHistoryLimit = 0;
  let contextRequestLimit = 0;
  const sources: LiveResearchSources = {
    ...base,
    async getSchedule(date, collector, onStatuses) {
      if (!collector) throw new Error('TEST_CAPTURE_REQUIRED');
      await capture(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date?.replaceAll('-', '')}`,
        collector, now.toISOString());
      onStatuses?.(new Map(games.map(game => [game.id, 'SCHEDULED'])));
      return [...games];
    },
    createContextProvider(options) {
      contextHistoryLimit = options.maxGamesPerTeam ?? 0;
      contextRequestLimit = options.maxRequests ?? 0;
      return {
        async loadSnapshot({ gameId }) {
          activeContexts += 1;
          maximumContexts = Math.max(maximumContexts, activeContexts);
          await Promise.resolve();
          try {
            const game = games.find(candidate => candidate.id === gameId);
            if (!game) throw new Error('TEST_GAME_NOT_FOUND');
            return contextSnapshotFor(game, now.toISOString());
          } finally {
            activeContexts -= 1;
          }
        },
        requestsUsed: () => 0,
      };
    },
    now: () => now,
  };
  return {
    sources,
    maximumContexts: () => maximumContexts,
    contextHistoryLimit: () => contextHistoryLimit,
    contextRequestLimit: () => contextRequestLimit,
  };
}

it('fails closed before computation for noncanonical, uncertain, changed and post-tipoff receipt triggers', async () => {
  const sourceBytes = encodeDeepside2LiveInput('NBA research', '2026-03-01');
  const initial = makeContext(sourceBytes);
  const sources = makeSource();
  const getVerifiedReceipt = vi.fn(async () => null as { planBytes: Uint8Array; receiptBytes: Uint8Array } | null);
  const operations = createDeepside2LiveResearchOperations({ ...sources, getVerifiedReceipt });
  const inputs = await operations.inputsVerified(initial.context);
  initial.evidence.set(hash(inputs), inputs);
  const inputFor = (inputsHash: string, receipts = [{ gameId: 'test-game', receiptHash: 'a'.repeat(64) }]) =>
    encodeDeepside2RepricingInput('NBA research', '2026-03-01', { inputsHash, receipts });
  const contextFor = (input: Uint8Array) => makeContext(input, {}, initial.evidence).context;
  getVerifiedReceipt.mockClear();
  expect(() => operations.inputsVerified(contextFor(inputFor(hash(inputs), [
    { gameId: 'z', receiptHash: 'a'.repeat(64) }, { gameId: 'a', receiptHash: 'b'.repeat(64) },
  ])))).toThrow('DEEPSIDE2_LIVE_REQUEST_INVALID');
  expect(getVerifiedReceipt).not.toHaveBeenCalled();
  getVerifiedReceipt.mockRejectedValueOnce(new Error('V1_ACQUISITION_HISTORY_UNCERTAIN'));
  await expect(operations.inputsVerified(contextFor(inputFor(hash(inputs)))))
    .rejects.toThrow('V1_ACQUISITION_HISTORY_UNCERTAIN');
  await expect(operations.inputsVerified(contextFor(inputFor(hash(inputs)))))
    .rejects.toThrow('DEEPSIDE2_REPRICING_RECEIPT_CHANGED');

  const manifest = JSON.parse(new TextDecoder().decode(inputs));
  const reference = manifest.games[0];
  const raw = JSON.parse(new TextDecoder().decode(initial.evidence.get(reference.artifactHash)!));
  const expired = encoder.encode(JSON.stringify({ ...raw, game: { ...raw.game, gameTime: capturedAt } }));
  initial.evidence.set(hash(expired), expired);
  const changed = encoder.encode(JSON.stringify({ ...manifest, games: [{ ...reference, artifactHash: hash(expired) }] }));
  initial.evidence.set(hash(changed), changed);
  getVerifiedReceipt.mockClear();
  await expect(operations.inputsVerified(contextFor(inputFor(hash(changed)))))
    .rejects.toThrow('DEEPSIDE2_REPRICING_EVIDENCE_STALE');
  expect(getVerifiedReceipt).not.toHaveBeenCalled();
});

it('reprices completed research with a later verified receipt without collecting sources again', async () => {
  const fixture = historicalFixture();
  const captured = fixture.predictionAt;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(captured));
  const home: NBATeam = { id: 1, name: 'Home', displayName: 'Home Team', abbreviation: 'HOM', logoUrl: null };
  const away: NBATeam = { id: 2, name: 'Away', displayName: 'Away Team', abbreviation: 'AWY', logoUrl: null };
  const game: NBAGame = { id: fixture.snapshot.target.gameId, gameTime: fixture.snapshot.target.startsAt,
    seasonId: '2026', season: 2026, phase: 'REGULAR', round: null, homeTeam: home, awayTeam: away,
    homeScore: null, awayScore: null, completed: false };
  const eventId = 'a'.repeat(32);
  const markets = ['h2h', 'spreads', 'totals', 'team_totals'];
  const unsignedPlan = { slateDate: '2026-01-21', evaluatedAt: '2026-01-21T17:58:00Z', markets, games: [{
    gameId: game.id, eventId, home: home.displayName, away: away.displayName,
    scheduledStart: game.gameTime, providerStart: game.gameTime,
  }] };
  const planSha256 = hash(encoder.encode(JSON.stringify(unsignedPlan)));
  const planBytes = encoder.encode(JSON.stringify({ planSha256, ...unsignedPlan }));
  const body = encoder.encode(JSON.stringify({ id: eventId, sport_key: 'basketball_nba', commence_time: game.gameTime,
    home_team: home.displayName, away_team: away.displayName, bookmakers: [{ key: 'test', title: 'Test Book', markets: [
      { key: 'h2h', last_update: '2026-01-21T18:00:15Z', outcomes: [{ name: home.displayName, price: -110 }] },
      { key: 'spreads', last_update: '2026-01-21T18:00:15Z', outcomes: [{ name: away.displayName, point: 10.5, price: -110 }] },
      { key: 'totals', last_update: '2026-01-21T18:00:15Z', outcomes: [{ name: 'Over', point: 210.5, price: -110 }] },
      { key: 'team_totals', last_update: '2026-01-21T18:00:15Z',
        outcomes: [{ name: 'Under', description: home.displayName, point: 110.5, price: -110 }] },
    ] }] }));
  const params = new URLSearchParams({ markets: markets.join(','), oddsFormat: 'american', regions: 'us,us2' });
  const receiptBytes = encoder.encode(JSON.stringify({ version: 1, planHash: planSha256, eventId, httpStatus: 200,
    requestPath: `/v4/sports/basketball_nba/events/${eventId}/odds?${params}`, requestStartedAt: '2026-01-21T18:00:20Z',
    bodyCompletedAt: '2026-01-21T18:00:30Z', bodyBase64: Buffer.from(body).toString('base64'), bodySha256: hash(body) }));
  const source = makeSlateSource([game], new Date(captured)).sources;
  const getSchedule = vi.fn(source.getSchedule);
  const getRoster = vi.fn(source.getRoster);
  const getLogs = vi.fn(source.getLogs);
  let receiptAvailable = false;
  const getVerifiedReceipt = vi.fn(async () => receiptAvailable ? { planBytes, receiptBytes } : null);
  const operations = createDeepside2LiveResearchOperations({ ...source,
    now: () => new Date(),
    getSchedule, getRoster, getLogs,
    createContextProvider: () => ({ async loadSnapshot() { return fixture.snapshot; }, requestsUsed: () => 0 }),
    getVerifiedReceipt,
  });
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-01-21');
  const initial = makeContext(sourceBytes, {}, undefined, undefined, '2026-01-21');
  const inputsVerified = await operations.inputsVerified(initial.context);
  const computed = await operations.computed(makeContext(sourceBytes, { inputsVerified }, initial.evidence, undefined, '2026-01-21').context);
  await operations.reconciled(makeContext(sourceBytes, { computed }, initial.evidence, undefined, '2026-01-21').context);
  expect(parseDeepside2LiveResult(computed).games[0].gamePricedResearch).toBeUndefined();
  initial.evidence.set(hash(inputsVerified), inputsVerified);
  receiptAvailable = true;
  const rosterCalls = getRoster.mock.calls.length;
  const logCalls = getLogs.mock.calls.length;
  vi.setSystemTime(new Date('2026-01-21T18:01:00Z'));
  const repricingInput = encodeDeepside2RepricingInput('Best NBA plays today', '2026-01-21', {
    inputsHash: hash(inputsVerified), receipts: [{ gameId: game.id, receiptHash: hash(receiptBytes) }],
  });
  const repricing = makeContext(repricingInput, {}, initial.evidence, undefined, '2026-01-21');
  const updatedInputs = await operations.inputsVerified(repricing.context);
  const updatedComputed = await operations.computed(makeContext(repricingInput, { inputsVerified: updatedInputs },
    initial.evidence, undefined, '2026-01-21').context);
  await operations.reconciled(makeContext(repricingInput, { computed: updatedComputed },
    initial.evidence, undefined, '2026-01-21').context);
  const result = parseDeepside2LiveResult(updatedComputed);
  expect(result.games[0].receiptHash).toBe(hash(receiptBytes));
  expect(result.games[0].teams).toEqual({
    away: { id: game.awayTeam.id, abbreviation: game.awayTeam.abbreviation },
    home: { id: game.homeTeam.id, abbreviation: game.homeTeam.abbreviation },
  });
  expect(getSchedule).toHaveBeenCalledOnce();
  expect(getRoster).toHaveBeenCalledTimes(rosterCalls);
  expect(getLogs).toHaveBeenCalledTimes(logCalls);
  expect(result.games[0].gamePricedResearch?.map(price => price.marketId)).toEqual(markets);
  expect(rankDeepside2Research(result.games, 'BEST', Date.now()).filter(item => item.kind === 'GAME')).toHaveLength(4);

  const changedInput = encodeDeepside2RepricingInput('Best NBA plays today', '2026-01-21', {
    inputsHash: hash(inputsVerified), receipts: [{ gameId: game.id, receiptHash: 'b'.repeat(64) }],
  });
  await expect(operations.inputsVerified(makeContext(changedInput, {}, initial.evidence, undefined, '2026-01-21').context))
    .rejects.toThrow('DEEPSIDE2_REPRICING_RECEIPT_CHANGED');
  vi.setSystemTime(new Date('2026-01-21T18:15:00Z'));
  await expect(operations.inputsVerified(repricing.context)).rejects.toThrow('DEEPSIDE2_REPRICING_EVIDENCE_STALE');
});

describe.skipIf(!process.env.DEEPSIDE2_RETAINED_EVIDENCE_FILE)('retained public-evidence pipeline replay', () => {
  it('generates new unvalidated research from real source captures in the new pipeline', async () => {
    const bytes = readFileSync(process.env.DEEPSIDE2_RETAINED_EVIDENCE_FILE!);
    const directory = dirname(process.env.DEEPSIDE2_RETAINED_EVIDENCE_FILE!);
    const planBytes = readFileSync(join(directory, 'plan.json'));
    const receiptBytes = readFileSync(join(directory, 'receipt.json'));
    const receiptHeader = JSON.parse(receiptBytes.toString('utf8')) as { bodyCompletedAt: string };
    const header = JSON.parse(bytes.toString('utf8')) as { date: string; snapshot: { observedAt: number };
      publicCaptures: Array<{ completedAt: string }>; officialCaptures: Array<{ observedAt: string }> };
    const replayAt = Math.max(header.snapshot.observedAt, ...header.publicCaptures.map(item => Date.parse(item.completedAt)),
      ...header.officialCaptures.map(item => Date.parse(item.observedAt)), Date.parse(receiptHeader.bodyCompletedAt));
    const token = await restoreNBAArchivedPublicEvidence(bytes, header.date, replayAt);
    const prepared = readNBAArchivedPublicEvidence(token, header.date);
    const captures = readNBAArchivedSourceCaptures(token, header.date);
    const game = prepared.schedule.find(item => item.id === prepared.histories[0]?.gameId);
    expect(game).toBeDefined();
    const target = game!;
    const scoreboard = captures.publicCaptures.find(item => item.url.includes('/scoreboard?'));
    expect(scoreboard).toBeDefined();
    const statuses = normalizeNBAScheduleStatuses(JSON.parse(new TextDecoder().decode(scoreboard!.body)));
    expect(statuses.get(target.id)).toBe('SCHEDULED');
    const official = captures.officialCaptures.filter(item => item.kind === 'INJURY_INDEX' || item.kind === 'INJURY_REPORT');
    expect(official).toHaveLength(2);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(replayAt));
    const verifyLedger = process.env.DEEPSIDE2_VERIFY_RETAINED_LEDGER === 'true';
    const networkFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const capture = official.find(item => item.url === url);
      if (!capture) {
        if (verifyLedger && process.env.KV_REST_API_URL
          && new URL(String(url)).origin === new URL(process.env.KV_REST_API_URL).origin) {
          return networkFetch(url, init);
        }
        throw new Error('UNEXPECTED_TEST_URL');
      }
      return new Response(capture.body, { headers: {
        'content-type': capture.kind === 'INJURY_INDEX' ? 'text/html' : 'application/pdf',
      } });
    }));
    const retainedBytes = [planBytes, receiptBytes];
    if (verifyLedger) {
      const previousDirectory = join(dirname(directory), 'e20416af-d4d0-4c32-ba83-7fc9fa1f2e50');
      retainedBytes.push(readFileSync(join(previousDirectory, 'plan.json')), readFileSync(join(previousDirectory, 'receipt.json')));
    }
    const verifiedReceipt = createDeepside2VerifiedReceiptSource({
      list: listPermanentPurchasedResearchByDate,
      history: readV1AcquisitionHistory,
      archive: {
        async read(key) { return retainedBytes.find(item => hash(item) === key) ?? null; },
        async save() { throw new Error('TEST_READ_ONLY'); },
      },
      now: () => replayAt,
    });
    const sources: LiveResearchSources = {
      async getSchedule(_date, collector, onStatuses) {
        if (!collector) throw new Error('TEST_CAPTURE_REQUIRED');
        for (const capture of captures.publicCaptures) await collector(capture);
        onStatuses?.(statuses);
        return [target];
      },
      async getRoster(teamId) {
        const roster = prepared.rosters.get(teamId);
        if (!roster) throw new Error('TEST_RETAINED_ROSTER_MISSING');
        return roster;
      },
      async getLogs(playerId) {
        const row = prepared.histories.find(item => item.gameId === target.id && item.playerId === Number(playerId));
        if (!row) throw new Error('TEST_RETAINED_LOG_MISSING');
        return row.logs;
      },
      createContextProvider() {
        return {
          async loadSnapshot() {
            const snapshot = prepared.contexts.get(`${target.id}:${target.homeTeam.id}`);
            if (!snapshot) throw new Error('TEST_RETAINED_CONTEXT_MISSING');
            return snapshot;
          },
          requestsUsed: () => 0,
        };
      },
      getOfficialInjuries: collectDeepside2OfficialInjuries,
      ...(verifyLedger ? { getVerifiedReceipt: verifiedReceipt } : {
        getHistoricalReceipt: async () => ({ planBytes, receiptBytes }),
      }),
      now: () => new Date(replayAt),
    };
    const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', header.date);
    const initial = makeContext(sourceBytes, {}, new Map(), undefined, header.date);
    const operations = createDeepside2LiveResearchOperations(sources);
    const inputsVerified = await operations.inputsVerified(initial.context);
    const computed = await operations.computed(makeContext(sourceBytes, { inputsVerified },
      initial.evidence, undefined, header.date).context);
    expect(await operations.reconciled(makeContext(sourceBytes, { computed },
      initial.evidence, undefined, header.date).context)).toEqual(computed);
    const result = parseDeepside2LiveResult(computed);
    expect(result.games).toHaveLength(1);
    expect(result.games[0].playerMarkets.length).toBeGreaterThan(0);
    expect(result.games[0].playerMarkets.some(player => player.markets.some(market => market.projection !== null)),
      JSON.stringify(result.games[0].playerMarkets.slice(0, 3).map(player => ({
        player: player.playerName, reasons: player.markets[0]?.reasons,
      })))).toBe(true);
    expect(result.games[0].sources.some(source => source.provider === 'NBA'), JSON.stringify(result.limitations)).toBe(true);
    expect(result.games[0].playerMarkets.some(player => player.evidence.some(item =>
      item.metric === 'reportedAvailability' && item.state === 'AVAILABLE'
      && item.sourceRefs.some(source => source.provider === 'NBA')))).toBe(true);
    const prices = result.games[0].playerMarkets.flatMap(player => player.markets.flatMap(market =>
      [...market.pricedResearch ?? [], ...market.historicalPricing ?? []]));
    expect(prices.length).toBeGreaterThan(0);
    expect(prices.some(price => price.probabilities !== null && price.expectedValuePercent !== null)).toBe(true);
    expect(prices.every(price => price.sourceStatus === (verifyLedger ? 'VERIFIED_AT_CAPTURE' : 'HISTORICAL_EXPIRED_UNAUTHENTICATED')
      && price.validationStatus === 'UNVALIDATED' && price.americanOdds >= -600)).toBe(true);
    if (verifyLedger) {
      expect(rankDeepside2Research(result.games, 'BEST', replayAt).length).toBeGreaterThan(0);
      const diagnostics = deepside2ProspectiveDiagnostics(result, 'a'.repeat(64), hash(computed));
      expect(diagnostics.length).toBeGreaterThan(0);
      expect(diagnostics.every(record => record.validationUse === 'DIAGNOSTIC_ONLY')).toBe(true);
      const firstExpiry = Math.min(...prices.flatMap(price =>
        'expiresAt' in price ? [Date.parse(price.expiresAt)] : []));
      expect(expireDeepside2ResearchPrices(result, firstExpiry - 1).expiredPriceCount).toBe(0);
      expect(expireDeepside2ResearchPrices(result, firstExpiry).expiredPriceCount).toBeGreaterThan(0);
      expect(rankDeepside2Research(result.games, 'BEST', Date.parse(target.gameTime))).toEqual([]);
      const expired = expireDeepside2ResearchPrices(result, Date.parse(target.gameTime));
      expect(expired.expiredPriceCount).toBeGreaterThan(0);
      expect(expired.games[0].playerMarkets.every(player => player.markets.every(market =>
        !market.pricedResearch?.length))).toBe(true);
      if (process.env.DEEPSIDE2_REPLAY_OUTPUT_FILE) {
        await writeFile(process.env.DEEPSIDE2_REPLAY_OUTPUT_FILE, JSON.stringify({
          jobId: 'a'.repeat(64), mode: 'LIVE_RESEARCH', status: 'COMPLETED', phase: 'RECONCILED',
          revision: 1, targetDate: result.targetDate, liveResearch: result,
        }));
      }
    }
    expect(result.sourceCaptureCount).toBeGreaterThan(100);
    expect(result.rankedPlays).toEqual([]);
    expect(result.marketCoverage.every(item => item.modelValidation === 'UNVALIDATED')).toBe(true);

    const rootDir = await mkdtemp(join(tmpdir(), 'deepside2-retained-test-'));
    try {
      vi.stubEnv('NODE_ENV', 'test');
      vi.stubEnv('VERCEL', '');
      vi.stubEnv('DEEPSIDE2_LOCAL_DATA_DIR', rootDir);
      initializeDeepside2LocalExecutionStateStore({ rootDir });
      const state = createDeepside2LocalExecutionStateStore({ rootDir });
      const artifacts = await createDeepside2LocalArtifactStore({ rootDir });
      const initialOperations = verifyLedger ? createDeepside2LiveResearchOperations({
        ...sources, getVerifiedReceipt: async () => null,
      }) : operations;
      const controller = createDeepside2LiveResearchExecutionController({ state, artifacts, operations: initialOperations });
      const queued = await controller.submit({ idempotencyKey: 'retained-pricing-replay',
        targetDate: header.date, sourceBytes }, AbortSignal.timeout(5000));
      expect((await controller.runWorkerPass('a'.repeat(64), 1, 120000))[0].outcome).toBe('COMPLETED');
      const restarted = createDeepside2LiveResearchExecutionController({
        state: createDeepside2LocalExecutionStateStore({ rootDir }),
        artifacts: await createDeepside2LocalArtifactStore({ rootDir }),
        operations,
      });
      const stored = await restarted.read(queued.record.jobId);
      expect(stored?.snapshot.record.status).toBe('COMPLETED');
      expect(stored?.result).toBeTruthy();
      const restored = parseDeepside2LiveResult(stored!.result!);
      if (verifyLedger) {
        expect(restored.games[0].playerMarkets.every(player => player.markets.every(market => !market.pricedResearch?.length))).toBe(true);
        const inputsHash = stored!.snapshot.record.phaseOutputs.inputsVerified;
        if (!inputsHash) throw new Error('TEST_RETAINED_INPUTS_MISSING');
        const reprice = await restarted.submit({
          idempotencyKey: 'retained-late-pricing-replay',
          targetDate: header.date,
          sourceBytes: encodeDeepside2RepricingInput('Best NBA plays today', header.date, {
            inputsHash, receipts: [{ gameId: target.id, receiptHash: hash(receiptBytes) }],
          }),
        }, AbortSignal.timeout(5000));
        const repricingPass = (await restarted.runWorkerPass('b'.repeat(64), 1, 120000))[0];
        const failure = repricingPass.outcome === 'ERROR' && repricingPass.error instanceof Error
          && /^[A-Z0-9_:]+$/.test(repricingPass.error.message) ? repricingPass.error.message : 'UNSPECIFIED';
        expect(repricingPass.outcome, failure).toBe('COMPLETED');
        const repricedRead = await restarted.read(reprice.record.jobId);
        if (!repricedRead?.result) throw new Error('TEST_REPRICED_RESULT_MISSING');
        const repriced = parseDeepside2LiveResult(repricedRead.result);
        expect(repriced.games[0].receiptHash).toBe(hash(receiptBytes));
        expect(rankDeepside2Research(repriced.games, 'BEST', replayAt).length).toBeGreaterThan(0);
      } else {
        expect(restored.games[0].playerMarkets.some(player =>
          player.markets.some(market => market.historicalPricing?.length ?? 0))).toBe(true);
      }
      expect(restored.rankedPlays).toEqual([]);
    } finally {
      await rm(rootDir, { recursive: true, force: true });
    }
  }, 120000);
});

it('fails the phase rather than labeling evidence persistence failures as unavailable sources', async () => {
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const { context } = makeContext(sourceBytes);
  const operations = createDeepside2LiveResearchOperations(makeSource());
  await expect(operations.inputsVerified({
    ...context,
    persistEvidence: async () => { throw new Error('DEEPSIDE2_ARTIFACT_SIZE_INVALID'); },
  })).rejects.toThrow('DEEPSIDE2_LIVE_CAPTURE_FAILED');
});

it('researches all player markets from retained ESPN captures without ranking or price-derived values', async () => {
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const initialContext = makeContext(sourceBytes);
  const operations = createDeepside2LiveResearchOperations(makeSource());

  const inputsVerified = await operations.inputsVerified(initialContext.context);
  const computedContext = makeContext(sourceBytes, { inputsVerified }, initialContext.evidence);
  const computed = await operations.computed(computedContext.context);
  const reconciledContext = makeContext(sourceBytes, { computed }, initialContext.evidence);
  expect(await operations.reconciled(reconciledContext.context)).toEqual(computed);
  expect(Array.from(computed.slice(0, 2))).toEqual([0x1f, 0x8b]);
  const result = parseDeepside2LiveResult(computed);

  expect(result.status).toBe('PARTIAL');
  expect(result.games).toHaveLength(1);
  expect(result.games[0].playerMarkets).toHaveLength(2);
  for (const player of result.games[0].playerMarkets) {
    expect(player.markets).toHaveLength(11);
    expect(player.evidence.some((item: { metric: string }) => item.metric === 'historical_player_game_logs')).toBe(true);
    expect(player.markets.every((market: { probabilities: unknown; expectedValuePercent: unknown; classification: string }) =>
      market.probabilities === null && market.expectedValuePercent === null
      && market.classification === 'UNVALIDATED_RESEARCH')).toBe(true);
  }
  expect(result.marketCoverage).toHaveLength(15);
  expect(result.marketCoverage.every(item => item.status === 'PARTIAL')).toBe(true);
  expect(result.marketCoverage.every((item: { quoteAcquisition: string; ranking: string; publication: string }) =>
    item.quoteAcquisition === 'NOT_AUTHORIZED' && item.ranking === 'DISABLED' && item.publication === 'DISABLED')).toBe(true);
  expect(result.rankedPlays).toEqual([]);
});

it('rejects mismatched game context and marks its markets partial', async () => {
  const team = (id: number): NBATeam => ({
    id, name: `Team ${id}`, displayName: `Team ${id}`, abbreviation: `T${id}`, logoUrl: null,
  });
  const game: NBAGame = {
    id: '401910149', gameTime: '2026-03-01T23:00:00.000Z', seasonId: '2025', season: 2025,
    phase: 'REGULAR', round: null, homeTeam: team(1), awayTeam: team(2),
    homeScore: null, awayScore: null, completed: false,
  };
  const base = makeSlateSource([game], new Date(capturedAt)).sources;
  const sources: LiveResearchSources = {
    ...base,
    createContextProvider() {
      const snapshot = contextSnapshotFor(game, capturedAt);
      return {
        async loadSnapshot() {
          return { ...snapshot, target: { ...snapshot.target, gameId: 'wrong-game' }, missing: [] };
        },
        requestsUsed: () => 0,
      };
    },
  };
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const initial = makeContext(sourceBytes);
  const operations = createDeepside2LiveResearchOperations(sources);
  const inputsVerified = await operations.inputsVerified(initial.context);
  const computed = await operations.computed(makeContext(sourceBytes, { inputsVerified }, initial.evidence).context);
  const result = parseDeepside2LiveResult(computed);

  expect(result.games[0].status).toBe('PARTIAL');
  expect(result.games[0].contextFailureCode).toBe('CONTEXT_TARGET_MISMATCH');
  expect(result.games[0].gameModel).toBeNull();
  expect(result.games[0].playerMarkets.every(player => player.markets.every(
    market => market.reasons.includes('PLAYER_CONTEXT_PARTIAL'),
  ))).toBe(true);
  expect(result.marketCoverage.every(item => item.status === 'PARTIAL')).toBe(true);
});

it('marks individual missing context partial even if the snapshot has no top-level missing entries', async () => {
  const team = (id: number): NBATeam => ({
    id, name: `Team ${id}`, displayName: `Team ${id}`, abbreviation: `T${id}`, logoUrl: null,
  });
  const game: NBAGame = {
    id: '401910149', gameTime: '2026-03-01T23:00:00.000Z', seasonId: '2025', season: 2025,
    phase: 'REGULAR', round: null, homeTeam: team(1), awayTeam: team(2),
    homeScore: null, awayScore: null, completed: false,
  };
  const base = makeSlateSource([game], new Date(capturedAt)).sources;
  const sources: LiveResearchSources = {
    ...base,
    createContextProvider() {
      return {
        async loadSnapshot() { return { ...contextSnapshotFor(game, capturedAt), missing: [] }; },
        requestsUsed: () => 0,
      };
    },
  };
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const initial = makeContext(sourceBytes);
  const operations = createDeepside2LiveResearchOperations(sources);
  const inputsVerified = await operations.inputsVerified(initial.context);
  const computed = await operations.computed(makeContext(sourceBytes, { inputsVerified }, initial.evidence).context);
  const result = parseDeepside2LiveResult(computed);

  expect(result.games[0].status).toBe('PARTIAL');
  expect(result.games[0].contextFailureCode).toBe('PLAYER_CONTEXT_PARTIAL');
  expect(result.games[0].playerMarkets.every(player => player.markets.every(
    market => market.reasons.includes('PLAYER_CONTEXT_PARTIAL'),
  ))).toBe(true);
  expect(result.marketCoverage.every(item => item.status === 'PARTIAL')).toBe(true);
});

it('records only eligible games beyond the slate limit as excluded by that limit', async () => {
  const team = (id: number): NBATeam => ({
    id, name: `Team ${id}`, displayName: `Team ${id}`, abbreviation: `T${id}`, logoUrl: null,
  });
  const games: NBAGame[] = Array.from({ length: 17 }, (_, index) => ({
    id: String(401910149 + index), gameTime: '2026-03-01T23:00:00.000Z',
    seasonId: '2025', season: 2025, phase: 'REGULAR', round: null,
    homeTeam: team(100 + index * 2), awayTeam: team(101 + index * 2),
    homeScore: null, awayScore: null, completed: index === 0,
  }));
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const initial = makeContext(sourceBytes);
  const operations = createDeepside2LiveResearchOperations(makeSlateSource(games, new Date(capturedAt)).sources);
  const inputsVerified = await operations.inputsVerified(initial.context);
  const manifest = JSON.parse(new TextDecoder().decode(inputsVerified)) as {
    games: Array<{ gameId: string }>;
    exclusions: Array<{ gameId: string; reason: string }>;
  };

  expect(manifest.games.map(game => game.gameId)).toEqual(games.slice(1, 16).map(game => game.id));
  expect(manifest.exclusions).toEqual([
    { gameId: games[0].id, reason: 'GAME_ALREADY_COMPLETED' },
    { gameId: games[16].id, reason: 'SLATE_GAME_LIMIT' },
  ]);
  const computed = await operations.computed(makeContext(sourceBytes, { inputsVerified }, initial.evidence).context);
  const result = parseDeepside2LiveResult(computed);
  expect(result.status).toBe('PARTIAL');
  expect(result.limitations).toContain('Some eligible games exceeded the slate processing limit and were not researched.');
  expect(result.marketCoverage.every(item => item.status === 'PARTIAL')).toBe(true);
});

it('distinguishes known completed, started and unscheduled games from unknown status', async () => {
  const team: NBATeam = { id: 1, name: 'Team', displayName: 'Team', abbreviation: 'T', logoUrl: null };
  const games: NBAGame[] = ['final', 'started', 'postponed', 'unknown'].map((id, index) => ({
    id, gameTime: index < 2 ? '2026-03-01T09:00:00.000Z' : '2026-03-01T23:00:00.000Z',
    seasonId: '2025', season: 2025, phase: 'REGULAR', round: null,
    homeTeam: team, awayTeam: team, homeScore: null, awayScore: null, completed: index === 0,
  }));
  const base = makeSlateSource(games, new Date(capturedAt)).sources;
  const sources: LiveResearchSources = {
    ...base,
    async getSchedule(date, collector, onStatuses) {
      const schedule = await base.getSchedule(date, collector);
      onStatuses?.(new Map([
        ['final', 'NOT_SCHEDULED'], ['started', 'IN_PROGRESS'],
        ['postponed', 'NOT_SCHEDULED'], ['unknown', 'UNKNOWN'],
      ]));
      return schedule;
    },
  };
  const input = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const manifest = JSON.parse(new TextDecoder().decode(await createDeepside2LiveResearchOperations(sources)
    .inputsVerified(makeContext(input).context))) as { exclusions: Array<{ gameId: string; reason: string }> };
  expect(manifest.exclusions).toEqual([
    { gameId: 'final', reason: 'GAME_ALREADY_COMPLETED' },
    { gameId: 'started', reason: 'GAME_ALREADY_STARTED' },
    { gameId: 'postponed', reason: 'OFFICIAL_GAME_NOT_SCHEDULED' },
    { gameId: 'unknown', reason: 'OFFICIAL_GAME_STATUS_UNVERIFIED' },
  ]);
});

it('retains all ten pregame Eastern-slate games and records incomplete context as partial', async () => {
  const starts = [
    '2026-12-20T17:00:00.000Z',
    '2026-12-20T18:00:00.000Z',
    '2026-12-20T19:00:00.000Z',
    '2026-12-20T20:00:00.000Z',
    '2026-12-20T21:00:00.000Z',
    '2026-12-21T00:00:00.000Z',
    '2026-12-21T00:30:00.000Z',
    '2026-12-21T01:00:00.000Z',
    '2026-12-21T01:30:00.000Z',
    '2026-12-21T03:00:00.000Z',
  ];
  const games: NBAGame[] = starts.map((gameTime, index) => {
    const makeTeam = (id: number): NBATeam => ({
      id, name: `Team ${id}`, displayName: `Team ${id}`, abbreviation: `T${id}`, logoUrl: null,
    });
    return {
      id: String(401910149 + index), gameTime, seasonId: '2027', season: 2027, phase: 'REGULAR',
      round: null, homeTeam: makeTeam(100 + index * 2), awayTeam: makeTeam(101 + index * 2),
      homeScore: null, awayScore: null, completed: false,
    };
  });
  const now = new Date('2026-12-20T12:05:00.000Z');
  const slateSource = makeSlateSource(games, now);
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-12-20');
  const initialContext = makeContext(sourceBytes, {}, new Map(), undefined, '2026-12-20');
  const operations = createDeepside2LiveResearchOperations(slateSource.sources);

  const inputsVerified = await operations.inputsVerified(initialContext.context);
  const manifest = JSON.parse(new TextDecoder().decode(inputsVerified)) as {
    games: Array<{ gameId: string; artifactHash: string }>;
    exclusions: Array<{ gameId: string; reason: string }>;
  };
  const retainedGames = await Promise.all(manifest.games.map(async reference => {
    const bytes = await initialContext.context.readEvidence(reference.artifactHash);
    return JSON.parse(new TextDecoder().decode(bytes)) as {
      game: { id: string };
      contextFailureCode: string | null;
    };
  }));

  expect(manifest.games).toHaveLength(10);
  expect(manifest.exclusions).toEqual([]);
  expect(retainedGames.map(game => game.game.id).sort()).toEqual(games.map(game => game.id).sort());
  expect(retainedGames.every(game => game.contextFailureCode === 'CONTEXT_PARTIAL')).toBe(true);
  expect(slateSource.maximumContexts()).toBe(10);
  expect(slateSource.contextHistoryLimit()).toBe(15);
  expect(slateSource.contextRequestLimit()).toBe(500);
  expect(starts.filter(start => start.startsWith('2026-12-21')).length).toBe(5);
});

it('retains enough game history when a recent result is ineligible for the game model', async () => {
  const fixture = historicalFixture();
  const overtime = fixture.snapshot.games.at(-1)!;
  overtime.plays.push({ ...overtime.plays[3], period: 5 });
  const recentOnly = structuredClone(fixture);
  recentOnly.snapshot.games = recentOnly.snapshot.games.slice(-10);
  expect(projectNBAGame(recentOnly).status).toBe('INSUFFICIENT_DATA');

  const team = (id: number): NBATeam => ({
    id, name: `Team ${id}`, displayName: `Team ${id}`, abbreviation: `T${id}`, logoUrl: null,
  });
  const game: NBAGame = {
    id: fixture.snapshot.target.gameId, gameTime: fixture.snapshot.target.startsAt,
    seasonId: '2026', season: 2026, phase: 'REGULAR', round: null,
    homeTeam: team(1), awayTeam: team(2), homeScore: null, awayScore: null, completed: false,
  };
  const base = makeSlateSource([game], new Date(fixture.predictionAt)).sources;
  const sources: LiveResearchSources = {
    ...base,
    createContextProvider(options) {
      return {
        async loadSnapshot() {
          return {
            ...fixture.snapshot,
            games: fixture.snapshot.games.slice(-(options.maxGamesPerTeam ?? 0)),
          };
        },
        requestsUsed: () => 0,
      };
    },
  };
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-01-21');
  const initial = makeContext(sourceBytes, {}, new Map(), undefined, '2026-01-21');
  const operations = createDeepside2LiveResearchOperations(sources);
  const inputsVerified = await operations.inputsVerified(initial.context);
  const computed = await operations.computed(makeContext(
    sourceBytes, { inputsVerified }, initial.evidence, undefined, '2026-01-21',
  ).context);
  const result = parseDeepside2LiveResult(computed);
  expect(result.games[0].gameModel?.status).toBe('AVAILABLE');
  expect(result.games[0].gameModel?.validationStatus).toBe('UNVALIDATED');
  expect(result.games[0].status).toBe('PARTIAL');
  expect(result.rankedPlays).toEqual([]);
});

it('preserves the prior history bound for queued unversioned jobs and rejects unknown revisions', async () => {
  const sources = makeSlateSource([], new Date(capturedAt));
  const previous = encoder.encode(JSON.stringify({
    schema: 'deepside2-live-nba-input/1', query: 'Best NBA plays today', targetDate: '2026-03-01',
  }));
  await createDeepside2LiveResearchOperations(sources.sources).inputsVerified(makeContext(previous).context);
  expect(sources.contextHistoryLimit()).toBe(10);

  const unknown = encoder.encode(JSON.stringify({
    schema: 'deepside2-live-nba-input/1', query: 'Best NBA plays today', targetDate: '2026-03-01',
    pipelineRevision: 999,
  }));
  expect(() => createDeepside2LiveResearchOperations(sources.sources).inputsVerified(makeContext(unknown).context))
    .toThrow('DEEPSIDE2_LIVE_REQUEST_INVALID');
});

it('continues collecting official injuries for queued revision 6 jobs', async () => {
  const getOfficialInjuries = vi.fn(async () => new Map());
  const sourceBytes = encoder.encode(JSON.stringify({
    schema: 'deepside2-live-nba-input/1', query: 'Best NBA plays today',
    targetDate: '2026-03-01', pipelineRevision: 6,
  }));
  const operations = createDeepside2LiveResearchOperations({ ...makeSource(), getOfficialInjuries });
  await operations.inputsVerified(makeContext(sourceBytes).context);
  expect(getOfficialInjuries).toHaveBeenCalledOnce();
});

it('yields during retained source verification so worker lease heartbeats can run', async () => {
  const sourceBytes = encodeDeepside2LiveInput('Best NBA plays today', '2026-03-01');
  const initialContext = makeContext(sourceBytes);
  const evidenceBody = encoder.encode('retained ESPN source');
  const compressed = gzipSync(evidenceBody);
  const artifactHash = await initialContext.context.persistEvidence(compressed);
  const gameBytes = encoder.encode(JSON.stringify({
    game: {
      id: 'test-game',
      gameTime: '2026-03-01T23:00:00.000Z',
      homeTeam: { abbreviation: 'HOM' },
      awayTeam: { abbreviation: 'AWY' },
    },
    status: 'SCHEDULED',
    teams: [],
    players: [],
    contextSnapshot: null,
    contextFailureCode: null,
  }));
  const gameArtifactHash = await initialContext.context.persistEvidence(gameBytes);
  const sourceCapture = {
    requestId: null,
    url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20260301',
    startedAt: capturedAt,
    completedAt: capturedAt,
    status: 200,
    sha256: hash(evidenceBody),
    artifactHash,
    compression: 'gzip',
    byteLength: evidenceBody.byteLength,
    storedByteLength: compressed.byteLength,
  };
  const inputsVerified = encoder.encode(JSON.stringify({
    schema: 'deepside2-live-nba-evidence/1',
    targetDate: '2026-03-01',
    capturedAt,
    scheduleStatus: 'AVAILABLE',
    scheduleFailureCode: null,
    exclusions: [],
    games: [{ gameId: 'test-game', artifactHash: gameArtifactHash }],
    captures: Array.from({ length: 64 }, () => sourceCapture),
  }));
  let evidenceReads = 0;
  let readsWhenTimerRan = -1;
  const computedContext = makeContext(sourceBytes, { inputsVerified }, initialContext.evidence, () => {
    evidenceReads++;
  });
  setTimeout(() => { readsWhenTimerRan = evidenceReads; }, 0);

  await createDeepside2LiveResearchOperations(makeSource()).computed(computedContext.context);

  expect(readsWhenTimerRan).toBeGreaterThanOrEqual(0);
  expect(readsWhenTimerRan).toBeLessThan(64);
});
