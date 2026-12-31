import { createHash } from 'node:crypto';
import type { OddsEvent } from '../../odds/types';
import type { NBAGame } from '../types';
import { withResearchStage } from '../../reliability/researchFailure';
import { loadNBAResearchReceipt, nbaResearchMarketCoverage, nbaResearchMarketDeadlineMs, nbaResearchSlateDate,
  NBA_VERIFIED_RESEARCH_MARKETS, type NBAResearchReceipt } from './researchReceipt';

const teamKey = (value: string) => value.replace(/^LA /, 'Los Angeles ').toLowerCase().replace(/[^a-z0-9]/g, '');

export function diagnoseNBAUnmatchedEvent(game: NBAGame, games: NBAGame[], events: OddsEvent[], date: string) {
  const home = teamKey(game.homeTeam.displayName);
  const away = teamKey(game.awayTeam.displayName);
  const sameMatchup = events.filter(event => teamKey(event.homeTeam) === home && teamKey(event.awayTeam) === away);
  if (games.filter(other => other.id === game.id).length > 1) return 'AMBIGUOUS_SCHEDULE' as const;
  if (sameMatchup.length) {
    const timeMatches = sameMatchup.filter(event => Number.isFinite(Date.parse(event.commenceTime))
      && nbaResearchSlateDate(event.commenceTime) === date
      && Math.abs(Date.parse(event.commenceTime) - Date.parse(game.gameTime)) <= 15 * 60000);
    if (!timeMatches.length) return 'START_TIME_OR_DATE_MISMATCH' as const;
    if (timeMatches.some(event => games.filter(other => teamKey(other.homeTeam.displayName) === home
      && teamKey(other.awayTeam.displayName) === away
      && Math.abs(Date.parse(event.commenceTime) - Date.parse(other.gameTime)) <= 15 * 60000).length > 1)) {
      return 'AMBIGUOUS_SCHEDULE' as const;
    }
    return 'AMBIGUOUS_OR_INVALID_EVENT_IDENTITY' as const;
  }
  if (events.some(event => [home, away].includes(teamKey(event.homeTeam)) || [home, away].includes(teamKey(event.awayTeam)))) {
    return 'TEAM_OR_MATCHUP_MISMATCH' as const;
  }
  return 'NO_TEAM_MATCH_IN_EVENT_LIST' as const;
}

/** Binds ESPN schedule games to provider events by team identity, ET slate date and a 15-minute tipoff window. */
export function bindNBAScheduleToOddsEvents(games: NBAGame[], events: OddsEvent[], date: string) {
  const candidates = events.filter(event => /^[a-f0-9]{32}$/.test(event.id)
    && events.filter(other => other.id === event.id).length === 1
    && Number.isFinite(Date.parse(event.commenceTime)) && nbaResearchSlateDate(event.commenceTime) === date);
  const matchesGame = (event: OddsEvent, game: NBAGame) => teamKey(event.homeTeam) === teamKey(game.homeTeam.displayName)
    && teamKey(event.awayTeam) === teamKey(game.awayTeam.displayName)
    && Math.abs(Date.parse(event.commenceTime) - Date.parse(game.gameTime)) <= 15 * 60000;
  const used = new Set<string>();
  const matched: Array<{ game: NBAGame; event: OddsEvent }> = [];
  const unmatched: NBAGame[] = [];
  for (const game of games) {
    const matches = candidates.filter(event => matchesGame(event, game));
    const event = matches.length === 1 && !used.has(matches[0].id)
      && games.filter(other => other.id === game.id).length === 1
      && games.filter(other => matchesGame(matches[0], other)).length === 1 ? matches[0] : undefined;
    if (event) { used.add(event.id); matched.push({ game, event }); } else unmatched.push(game);
  }
  return { matched, unmatched };
}

export function nbaFullSlatePlanToken(plan: { date: string; estimatedCredits: number; markets: string[];
  games: Array<{ gameId: string; eventId: string; refreshMarkets: string[]; custodyDigest?: string }> }) {
  return createHash('sha256').update(JSON.stringify({ date: plan.date, estimatedCredits: plan.estimatedCredits,
    markets: [...plan.markets].sort(),
    games: plan.games.map(game => ({ gameId: game.gameId, eventId: game.eventId, refreshMarkets: [...game.refreshMarkets].sort(),
      ...(game.custodyDigest === undefined ? {} : { custodyDigest: game.custodyDigest }) })) })).digest('hex');
}

export function planNBAResearch(events: OddsEvent[], selected: string[], receipts: Map<string, NBAResearchReceipt | null>,
  availableCredits: number, now = Date.now(), paidRefreshAuthorized = true, minimumQuoteValidityMs = 0) {
  if (!Number.isSafeInteger(minimumQuoteValidityMs) || minimumQuoteValidityMs < 0) {
    throw new Error('NBA_PREFLIGHT_VALIDITY_INVALID');
  }
  const markets = NBA_VERIFIED_RESEARCH_MARKETS.filter(id => selected.includes(id));
  let remaining = availableCredits;
  const games = events.map(event => {
    if (!/^[a-f0-9]{32}$/.test(event.id) || !event.homeTeam || !event.awayTeam || event.homeTeam === event.awayTeam
      || !Number.isFinite(Date.parse(event.commenceTime)) || Date.parse(event.commenceTime) <= now) {
      return { eventId: event.id, homeTeam: event.homeTeam, awayTeam: event.awayTeam, markets: markets.map(id => ({ id,
        state: 'INVALID_EVENT' as const, needsRefresh: false })), refreshMarkets: [], expectedCredits: 0,
        allowed: false, status: 'EVENT_IDENTITY_INVALID' as const, reason: 'NBA event ID, team binding, or upcoming tipoff is invalid.' };
    }
    const coverage = nbaResearchMarketCoverage(receipts.get(event.id) ?? null,
      { id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam }, markets, now);
    const validityBoundCoverage = minimumQuoteValidityMs === 0 ? coverage : coverage.map(market => {
      if (market.needsRefresh) return market;
      const receipt = receipts.get(event.id);
      const deadline = receipt && nbaResearchMarketDeadlineMs(receipt, { id: event.id, tipoff: event.commenceTime,
        homeTeam: event.homeTeam, awayTeam: event.awayTeam }, market.id, now);
      return deadline === null || deadline === undefined || deadline <= now + minimumQuoteValidityMs
        ? { ...market, state: 'STALE' as const, needsRefresh: true } : market;
    });
    const refreshMarkets = validityBoundCoverage.filter(market => market.needsRefresh).map(market => market.id);
    const expectedCredits = refreshMarkets.length * 2;
    const allowed = expectedCredits === 0 || paidRefreshAuthorized && expectedCredits <= remaining;
    if (allowed) remaining -= expectedCredits;
    return { eventId: event.id, homeTeam: event.homeTeam, awayTeam: event.awayTeam, markets: validityBoundCoverage,
      refreshMarkets, expectedCredits, allowed,
      status: !refreshMarkets.length ? 'CACHE_READY' : !paidRefreshAuthorized ? 'AUTHORIZATION_REQUIRED'
        : allowed ? 'REFRESH_PLANNED' : 'BUDGET_BLOCKED',
      ...(!paidRefreshAuthorized && refreshMarkets.length ? { reason: 'NBA paid refresh is not authorized for this request.' }
        : !allowed && refreshMarkets.length ? { reason: 'Available search credits cannot cover this game’s selected markets.' } : {}) };
  });
  return { availableCredits, expectedCredits: games.reduce((total, game) => total + game.expectedCredits, 0),
    reservedPlanCredits: availableCredits - remaining, completeWithinBudget: games.every(game => game.allowed), games };
}

export async function preflightNBAResearch(events: OddsEvent[], selected: string[], availableCredits: number,
  paidRefreshAuthorized = true) {
  const receipts = new Map(await Promise.all(events.map(async event => [event.id,
    /^[a-f0-9]{32}$/.test(event.id)
      ? await withResearchStage('nba-receipt-read', () => loadNBAResearchReceipt(event.id)) : null] as const)));
  return planNBAResearch(events, selected, receipts, availableCredits, Date.now(), paidRefreshAuthorized);
}