import { createHash } from 'node:crypto';
import { nbaResearchSlateDate } from './researchReceipt';
import { APPROVAL_SAFETY_MARGIN_MS, createLocalSlateApprovalScope } from './localSlateApprovalScope';
import { calculateNBAEventOddsCredits } from './creditFormula';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_PRIORITY_ACQUISITION_MARKETS,
  NBA_FULL_SLATE_MARKETS } from '../fullSlateScope';

const regions = ['us', 'us2'] as const;
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export function prepareLocalSlateAcquisitionPlan(input: { slateDate: string; nowMs: number;
  discovery: Uint8Array; discoverySha256: string; scoreboard: Uint8Array; scoreboardSha256: string; markets?: readonly string[];
  requireInjuryWindow?: boolean }) {
  const markets = input.markets ?? NBA_PRIORITY_ACQUISITION_MARKETS;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.slateDate) || !Number.isSafeInteger(input.nowMs)
    || !/^[a-f0-9]{64}$/.test(input.discoverySha256) || !/^[a-f0-9]{64}$/.test(input.scoreboardSha256)
    || !Array.isArray(markets) || markets.length < 1 || new Set(markets).size !== markets.length
    || markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))
    || hash(input.discovery) !== input.discoverySha256 || hash(input.scoreboard) !== input.scoreboardSha256) {
    throw new Error('NBA_SLATE_PLAN_SOURCE_HASH_INVALID');
  }
  const provider: unknown = JSON.parse(Buffer.from(input.discovery).toString('utf8'));
  const scoreboard: unknown = JSON.parse(Buffer.from(input.scoreboard).toString('utf8'));
  if (!Array.isArray(provider) || !scoreboard || typeof scoreboard !== 'object'
    || !Array.isArray((scoreboard as { events?: unknown }).events)) throw new Error('NBA_SLATE_PLAN_SOURCE_INVALID');
  const providerRows = provider.map(event => {
    if (!event || !/^[a-f0-9]{32}$/.test(event.id) || event.sport_key !== 'basketball_nba'
      || typeof event.home_team !== 'string' || typeof event.away_team !== 'string'
      || !event.home_team || !event.away_team || sameLocalSlateTeam(event.home_team, event.away_team)
      || !Number.isFinite(Date.parse(event.commence_time))) throw new Error('NBA_SLATE_PLAN_PROVIDER_INVALID');
    return { id: event.id as string, home: event.home_team as string, away: event.away_team as string,
      start: event.commence_time as string };
  });
  if (new Set(providerRows.map(event => event.id)).size !== providerRows.length) throw new Error('NBA_SLATE_PLAN_DUPLICATE_PROVIDER_ID');
  const scoreboardRows = (scoreboard as { events: Array<Record<string, unknown>> }).events.map(event => {
    const competitions = event.competitions as Array<{ competitors?: Array<{ homeAway?: string; team?: { displayName?: string } }> }>;
    const competitors = competitions?.[0]?.competitors;
    const home = competitors?.filter(team => team.homeAway === 'home');
    const away = competitors?.filter(team => team.homeAway === 'away');
    const status = (event.status as { type?: { name?: string; completed?: boolean; state?: string } } | undefined)?.type;
    if (typeof event.id !== 'string' || !/^\d+$/.test(event.id) || typeof event.date !== 'string'
      || !Number.isFinite(Date.parse(event.date)) || !Array.isArray(competitions) || competitions.length !== 1
      || !Array.isArray(competitors) || competitors.length !== 2 || home?.length !== 1 || away?.length !== 1
      || !home[0].team?.displayName || !away[0].team?.displayName || !status) throw new Error('NBA_SLATE_PLAN_SCOREBOARD_INVALID');
    return { id: event.id, start: event.date, home: home[0].team.displayName, away: away[0].team.displayName, status };
  });
  if (new Set(scoreboardRows.map(event => event.id)).size !== scoreboardRows.length) throw new Error('NBA_SLATE_PLAN_DUPLICATE_SCOREBOARD_ID');
  const games: Array<{ gameId: string; eventId: string; home: string; away: string; scheduledStart: string;
    providerStart: string; offsetMinutes: number; conservativeCutoff: string; expectedCredits: number; path: string }> = [];
  const excluded: Array<{ gameId: string; reason: string }> = [];
  const used = new Set<string>();
  for (const game of scoreboardRows) {
    if (nbaResearchSlateDate(game.start) !== input.slateDate) { excluded.push({ gameId: game.id, reason: 'OTHER_SLATE' }); continue; }
    if (game.status.name !== 'STATUS_SCHEDULED' || game.status.completed !== false || game.status.state !== 'pre') {
      excluded.push({ gameId: game.id, reason: 'NOT_SCHEDULED' }); continue;
    }
    const matches = providerRows.filter(event => nbaResearchSlateDate(event.start) === input.slateDate
      && sameLocalSlateTeam(event.home, game.home) && sameLocalSlateTeam(event.away, game.away)
      && Math.abs(Date.parse(event.start) - Date.parse(game.start)) <= 15 * 60_000);
    if (matches.length !== 1 || used.has(matches[0].id)) { excluded.push({ gameId: game.id, reason: 'AMBIGUOUS_OR_UNMATCHED' }); continue; }
    const event = matches[0];
    used.add(event.id);
    const cutoff = Math.min(Date.parse(game.start), Date.parse(event.start));
    if (cutoff <= input.nowMs) { excluded.push({ gameId: game.id, reason: 'STARTED_OR_CUTOFF_REACHED' }); continue; }
    if (cutoff <= input.nowMs + APPROVAL_SAFETY_MARGIN_MS) {
      excluded.push({ gameId: game.id, reason: 'APPROVAL_WINDOW_CLOSED' }); continue;
    }
    games.push({ gameId: game.id, eventId: event.id, home: game.home, away: game.away, scheduledStart: game.start,
      providerStart: event.start, offsetMinutes: (Date.parse(event.start) - Date.parse(game.start)) / 60_000,
      conservativeCutoff: new Date(cutoff).toISOString(),
      expectedCredits: calculateNBAEventOddsCredits(1, markets.length, regions.length),
      path: `/v4/sports/basketball_nba/events/${event.id}/odds` });
  }
  const admittedGames: typeof games = [];
  let admittedCredits = 0;
  for (const game of games) {
    if (admittedCredits + game.expectedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) {
      excluded.push({ gameId: game.gameId, reason: 'PLAN_CREDIT_CAP' });
      continue;
    }
    admittedGames.push(game);
    admittedCredits += game.expectedCredits;
  }
  const approvalScope = createLocalSlateApprovalScope({ slateDate: input.slateDate, games: admittedGames, markets, regions,
    oddsFormat: 'american', nowMs: input.nowMs });
  const plan = { version: 1 as const, mode: 'OFFLINE_PROPOSAL_NO_DISPATCH' as const, slateDate: input.slateDate,
    evaluatedAt: new Date(input.nowMs).toISOString(), discoverySha256: input.discoverySha256, scoreboardSha256: input.scoreboardSha256,
    markets, regions, oddsFormat: 'american' as const, maximumRequests: admittedGames.length,
    expectedCredits: calculateNBAEventOddsCredits(admittedGames.length, markets.length, regions.length),
    retries: 0 as const, games: admittedGames, excluded, approvalScope, paidAuthorization: 'NOT_GRANTED' as const };
  return { ...plan, planSha256: hash(Buffer.from(JSON.stringify(plan))) };
}