import { getNBAInjuryStatuses, type NBAInjuryStatus } from '../injuries';
import { resolveNBAEventPlayer, searchNBAPlayers } from '../players';
import { getNBAPlayerGameLogs } from '../stats';
import { getNBASchedule } from '../schedule';
import { getOddsEventsForSport, withCachedOddsOnly } from '../../odds/client';
import { nbaSeasonYear } from '../prediction/v2/diagnostics';
import { projectNBAEarlySeason, type NBAV2Observation } from '../prediction/v2/earlySeason';
import { loadCachedNBAPlayerPropsWithReceipt, type CachedNBAPlayerPropsResult } from '../prediction/cachedProps';
import { loadNBAResearchEvents } from '../prediction/researchReceipt';
import { createNBAProspectiveSnapshot } from './core';
import { redisNBAProspectiveLedgerRepository } from './redisStore';
import type { NBAProspectivePredictionRecord, NBAProspectiveSnapshotInput } from './types';

const QUOTE_MAX_AGE_MS = 5 * 60 * 1000;
const ESPN_MAX_AGE_MS = 15 * 60 * 1000;

export interface NBAProspectiveCaptureDependencies {
  now: () => Date;
  schedule: typeof getNBASchedule;
  events: typeof getOddsEventsForSport;
  researchEvents: typeof loadNBAResearchEvents;
  cachedQuotes: typeof loadCachedNBAPlayerPropsWithReceipt;
  searchPlayers: typeof searchNBAPlayers;
  resolvePlayer: typeof resolveNBAEventPlayer;
  playerLogs: typeof getNBAPlayerGameLogs;
  injuries: typeof getNBAInjuryStatuses;
  observedAt: (source: 'logs' | 'injuries', playerId?: number) => string;
  capture: typeof redisNBAProspectiveLedgerRepository.capture;
  modelRevision?: 'nba-v2-legacy-v1' | 'nba-v2-calibrated-v2-75pct';
}

export const defaultNBAProspectiveCaptureDependencies: NBAProspectiveCaptureDependencies = {
  modelRevision: 'nba-v2-calibrated-v2-75pct',
  now: () => new Date(), schedule: getNBASchedule, events: getOddsEventsForSport,
  researchEvents: loadNBAResearchEvents, cachedQuotes: loadCachedNBAPlayerPropsWithReceipt,
  searchPlayers: searchNBAPlayers, resolvePlayer: resolveNBAEventPlayer, playerLogs: getNBAPlayerGameLogs, injuries: getNBAInjuryStatuses,
  observedAt: () => new Date().toISOString(),
  capture: redisNBAProspectiveLedgerRepository.capture,
};

export interface NBAProspectiveCaptureSummary {
  evaluated: number; captured: number; duplicates: number; rejected: number;
  reasons: Record<string, number>; records: NBAProspectivePredictionRecord[];
}

function increment(reasons: Record<string, number>, reason: string) { reasons[reason] = (reasons[reason] ?? 0) + 1; }
const slateDate = (tipoff: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(tipoff));

function resolveEvent(events: Awaited<ReturnType<typeof getOddsEventsForSport>>, game: Awaited<ReturnType<typeof getNBASchedule>>[number]) {
  const normalize = (value: string) => value.toLowerCase().replace(/^la /, 'los angeles ').replace(/[^a-z]/g, '');
  const matches = events.filter(event => normalize(event.homeTeam) === normalize(game.homeTeam.displayName)
    && normalize(event.awayTeam) === normalize(game.awayTeam.displayName)
    && Math.abs(Date.parse(event.commenceTime) - Date.parse(game.gameTime)) <= 15 * 60000);
  return matches.length === 1 ? matches[0] : null;
}

export async function captureCachedNBAProspectiveGame(input: { date: string; gameId: string }, overrides: Partial<NBAProspectiveCaptureDependencies> = {}): Promise<NBAProspectiveCaptureSummary> {
  return withCachedOddsOnly(() => captureCachedNBAProspectiveGameInternal(input, overrides));
}

async function captureCachedNBAProspectiveGameInternal(input: { date: string; gameId: string }, overrides: Partial<NBAProspectiveCaptureDependencies>): Promise<NBAProspectiveCaptureSummary> {
  const dependencies = { ...defaultNBAProspectiveCaptureDependencies, ...overrides };
  const summary: NBAProspectiveCaptureSummary = { evaluated: 0, captured: 0, duplicates: 0, rejected: 0, reasons: {}, records: [] };
  const schedule = await dependencies.schedule(input.date);
  const games = schedule.filter(row => row.id === input.gameId);
  const game = games.length === 1 ? games[0] : null;
  if (!game || game.completed || game.phase !== 'REGULAR' || slateDate(game.gameTime) !== input.date) throw new Error('Exact upcoming regular-season NBA game required.');
  const cutoffAt = Date.parse(game.gameTime) - 60 * 60000;
  if (!Number.isFinite(cutoffAt) || dependencies.now().getTime() >= cutoffAt) throw new Error('NBA prospective capture closed at T-60 minutes.');

  const date = slateDate(game.gameTime);
  let events = await dependencies.researchEvents(date).catch(() => []);
  if (!events.length) events = await dependencies.events('basketball_nba');
  const event = resolveEvent(events, game);
  if (!event || !/^[a-f0-9]{32}$/.test(event.id)) throw new Error('Exact Odds API NBA event could not be verified from event data.');
  const quoteCache = await dependencies.cachedQuotes(event.id, event.commenceTime, false, true);
  const quoteObservedAt = dependencies.now().toISOString();
  if (!quoteCache) {
    summary.rejected += 1; increment(summary.reasons, 'NO_FRESH_CACHED_PLAYER_QUOTES');
    return summary;
  }
  const cacheObservedAt = new Date(quoteCache.cachedAt).toISOString();
  if (!Number.isFinite(quoteCache.cachedAt) || !Number.isFinite(quoteCache.expiresAt)
    || quoteCache.expiresAt <= dependencies.now().getTime() || quoteCache.cachedAt > cutoffAt
    || quoteCache.cachedAt > dependencies.now().getTime() || dependencies.now().getTime() - quoteCache.cachedAt > QUOTE_MAX_AGE_MS
    || !quoteCache.props.every(prop => Number.isFinite(Date.parse(prop.lastUpdate))
      && Date.parse(prop.lastUpdate) <= cutoffAt && Date.parse(prop.lastUpdate) <= quoteCache.cachedAt
      && dependencies.now().getTime() - Date.parse(prop.lastUpdate) <= QUOTE_MAX_AGE_MS)) {
    summary.rejected += 1; increment(summary.reasons, 'STALE_OR_POST_CUTOFF_CACHED_QUOTES');
    return summary;
  }
  const injuryStatuses = await dependencies.injuries();
  const injuryObservedAt = overrides.observedAt ? dependencies.observedAt('injuries') : dependencies.now().toISOString();

  const candidates: Array<{ quote: NonNullable<CachedNBAPlayerPropsResult>['props'][number]; playerId: number; player: string;
    team: string; opponent: string; priorLogs: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>;
    currentLogs: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>; logsObservedAt: string }> = [];
  const playerLogs = new Map<number, Awaited<ReturnType<typeof getNBAPlayerGameLogs>>>();
  const logsObservedAt = new Map<number, string>();
  const identities = new Map<string, ReturnType<typeof resolveNBAEventPlayer>>();

  for (const quote of quoteCache.props.filter(row => row.historicalAnalysisAvailable && ['points', 'rebounds', 'assists'].includes(row.marketKey))) {
    if (!Number.isFinite(quote.line) || Number.isInteger(quote.line)) {
      summary.rejected += 1; increment(summary.reasons, 'PUSH_PROBABILITY_UNAVAILABLE'); continue;
    }
    if (quote.overOdds == null || quote.underOdds == null) {
      summary.rejected += 1; increment(summary.reasons, 'TWO_SIDED_QUOTE_REQUIRED'); continue;
    }
    if (!identities.has(quote.player)) identities.set(quote.player,
      dependencies.resolvePlayer(quote.player, [game.homeTeam, game.awayTeam]));
    const identity = await identities.get(quote.player)!;
    if (identity.status !== 'MATCHED' || !identity.player?.team) {
      summary.rejected += 1; increment(summary.reasons, 'PLAYER_IDENTITY_UNVERIFIED'); continue;
    }
    const player = identity.player;
    if (!player.team || player.team.id !== game.homeTeam.id && player.team.id !== game.awayTeam.id) {
      summary.rejected += 1; increment(summary.reasons, 'PLAYER_TEAM_ID_UNVERIFIED'); continue;
    }
    const season = nbaSeasonYear(game.gameTime);
    if (!playerLogs.has(player.id)) {
      const seasons = await Promise.all([season - 1, season].map(year => dependencies.playerLogs(player.id, year).catch(() => [])));
      playerLogs.set(player.id, [...new Map(seasons.flat().map(log => [log.gameId, log])).values()]);
      logsObservedAt.set(player.id, overrides.observedAt ? dependencies.observedAt('logs', player.id) : dependencies.now().toISOString());
    }
    const allLogs = playerLogs.get(player.id)!;
    const priorLogs = allLogs.filter(log => log.season === season - 1 && log.phase === 'REGULAR');
    const currentLogs = allLogs.filter(log => log.season === season && log.phase === 'REGULAR');
    const team = player.team.displayName;
    const opponent = team === game.homeTeam.displayName ? game.awayTeam.displayName : game.homeTeam.displayName;
    candidates.push({ quote, playerId: player.id, player: player.name, team, opponent, priorLogs, currentLogs,
      logsObservedAt: logsObservedAt.get(player.id)! });
  }

  const statKey = { points: 'points', rebounds: 'totalRebounds', assists: 'assists' } as const;
  const observations = (rows: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>, market: keyof typeof statKey): NBAV2Observation[] => rows.map(log => ({
    gameId: log.gameId, date: log.date, minutes: log.stats.minutes ?? null, value: log.stats[statKey[market]] ?? null,
  }));
  for (const binding of candidates) {
    const quote = binding.quote;
    const prior = observations(binding.priorLogs, quote.marketKey as keyof typeof statKey).filter(row => Date.parse(row.date) < cutoffAt).slice(-40);
    const current = observations(binding.currentLogs, quote.marketKey as keyof typeof statKey).filter(row => Date.parse(row.date) < cutoffAt);
    const projection = projectNBAEarlySeason({ priorSeason: prior, currentSeason: current, targetTipoff: game.gameTime, line: quote.line });
    const priorSeasonGames = projection.priorSeasonGames;
    const currentSeasonGames = projection.currentSeasonGames;
    const quoteUpdatedAt = quote.lastUpdate;
    const availability: NBAInjuryStatus | null = injuryStatuses.find(row => row.playerId === binding.playerId) ?? null;
    for (const [direction, odds, oppositeOdds] of [['over', quote.overOdds, quote.underOdds], ['under', quote.underOdds, quote.overOdds]] as const) {
      if (odds == null || oppositeOdds == null) { summary.rejected += 1; increment(summary.reasons, 'TWO_SIDED_QUOTE_REQUIRED'); continue; }
      if (projection.status !== 'AVAILABLE') { summary.rejected += 1; increment(summary.reasons, projection.status); continue; }
      const candidateProbability = direction === 'over' ? projection.overProbability! : 1 - projection.overProbability!;
      const implied = (value: number) => value > 0 ? 100 / (value + 100) : -value / (-value + 100);
      const selectedImplied = implied(odds);
      const oppositeImplied = implied(oppositeOdds);
      const overNoVig = implied(quote.overOdds!) / (implied(quote.overOdds!) + implied(quote.underOdds!));
      summary.evaluated += 1;
    const evidenceReceipt = (source: 'THE_ODDS_API' | 'ESPN', observedAt: string, sourceUpdatedAt: string, sourceId: string) => ({
      source, observedAt, sourceUpdatedAt, sourceId,
    });
    const snapshotInput: NBAProspectiveSnapshotInput = {
      modelRevision: dependencies.modelRevision,
      gameId: game.id, eventId: event.id, tipoff: game.gameTime, homeTeam: game.homeTeam.displayName, awayTeam: game.awayTeam.displayName,
      playerId: binding.playerId, player: binding.player, team: binding.team, opponent: binding.opponent,
      market: quote.marketKey as NBAProspectiveSnapshotInput['market'], direction,
      line: quote.line, sportsbook: quote.sportsbookName, americanOdds: odds,
      oppositeAmericanOdds: oppositeOdds, noVigProbability: direction === 'over' ? overNoVig : 1 - overNoVig,
      probability: candidateProbability, expectedStat: projection.expectedStat!, standardDeviation: projection.standardDeviation!,
      priorSeasonGames, currentSeasonGames,
      inputs: {
        priorSeason: prior,
        currentSeason: current,
        availability: availability ? { playerId: availability.playerId, status: availability.status, detail: availability.detail, updatedAt: availability.updatedAt } : { status: 'REPORT_MISSING' },
        role: { expectedMinutes: projection.expectedMinutes, roleShift: projection.roleShift, source: 'FROZEN_V2_MINUTES_ESTIMATE' },
        matchup: { opponent: binding.opponent, source: 'ESPN_SCHEDULE_IDENTITY_ONLY' },
        quote: { line: quote.line, sportsbook: quote.sportsbookName, americanOdds: odds, oppositeAmericanOdds: oppositeOdds,
          quoteUpdatedAt, cacheKey: quoteCache.cacheKey, cacheObservedAt },
        receipts: [
          evidenceReceipt('THE_ODDS_API', quoteObservedAt, quoteUpdatedAt, `${quoteCache.cacheKey}:${quoteCache.cachedAt}`),
          evidenceReceipt('ESPN', binding.logsObservedAt, binding.priorLogs.at(-1)?.date ?? binding.logsObservedAt,
            `gamelog:${binding.playerId}:${binding.priorLogs.at(-1)?.gameId ?? 'no-prior-game'}`),
          evidenceReceipt('ESPN', injuryObservedAt, injuryObservedAt, `injuries:${game.id}:${binding.playerId}:${availability?.updatedAt ?? 'feed-observed'}`),
        ],
      },
    };
    try {
      if (dependencies.now().getTime() - quoteCache.cachedAt > QUOTE_MAX_AGE_MS
        || dependencies.now().getTime() - Date.parse(quoteUpdatedAt) > QUOTE_MAX_AGE_MS
        || dependencies.now().getTime() >= quoteCache.expiresAt)
        throw new Error('STALE_OR_POST_CUTOFF_CACHED_QUOTES');
      const snapshot = createNBAProspectiveSnapshot(snapshotInput, dependencies.now());
      const result = await dependencies.capture(snapshot);
      if (result.created) summary.captured += 1; else summary.duplicates += 1;
      summary.records.push(result.record);
    } catch (error) {
      summary.rejected += 1; increment(summary.reasons, error instanceof Error ? error.message : 'CAPTURE_REJECTED');
    }
    }
  }
  return summary;
}