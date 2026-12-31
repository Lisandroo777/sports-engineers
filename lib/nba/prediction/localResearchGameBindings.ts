import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';

type Plan = ReturnType<typeof prepareLocalSlateAcquisitionPlan>;

export function bindLocalResearchGames(input: {
  plan: Plan;
  discovery: Uint8Array;
  planScoreboard: Uint8Array;
  currentScoreboard: Uint8Array;
  currentScoreboardSha256: string;
  currentScoreboardObservedAt: string;
  nowMs: number;
}): { planSha256: string; games: Array<{ gameId: string; eventId: string; scheduledStart: string; teamIds: number[] }> } {
  const { plan } = input;
  const observedAt = Date.parse(input.currentScoreboardObservedAt);
  if (!Number.isSafeInteger(input.nowMs) || !Number.isFinite(observedAt) || observedAt > input.nowMs
    || input.nowMs - observedAt > 5 * 60_000 || !/^[a-f0-9]{64}$/.test(input.currentScoreboardSha256)
    || createHash('sha256').update(input.currentScoreboard).digest('hex') !== input.currentScoreboardSha256) {
    throw new Error('NBA_LOCAL_BINDING_CURRENT_SCOREBOARD_INVALID');
  }
  const evaluatedAt = Date.parse(plan.evaluatedAt);
  if (!Number.isSafeInteger(evaluatedAt) || evaluatedAt > observedAt || !plan.games.length) {
    throw new Error('NBA_LOCAL_BINDING_PLAN_INVALID');
  }
  const rebuilt = prepareLocalSlateAcquisitionPlan({ slateDate: plan.slateDate, nowMs: evaluatedAt,
    discovery: input.discovery, discoverySha256: plan.discoverySha256, scoreboard: input.planScoreboard,
    scoreboardSha256: plan.scoreboardSha256, markets: plan.markets });
  if (!isDeepStrictEqual(plan, rebuilt)) throw new Error('NBA_LOCAL_BINDING_PLAN_INVALID');

  const board: unknown = JSON.parse(Buffer.from(input.currentScoreboard).toString('utf8'));
  if (!board || typeof board !== 'object' || !Array.isArray((board as { events?: unknown }).events)) {
    throw new Error('NBA_LOCAL_BINDING_CURRENT_SCOREBOARD_INVALID');
  }
  const events = (board as { events: Array<Record<string, unknown>> }).events;
  const games = plan.games.map(game => {
    const matches = events.filter(event => event && event.id === game.gameId);
    const event = matches[0];
    const competitions = event?.competitions as Array<{ competitors?: Array<{
      homeAway?: string; team?: { id?: string; displayName?: string };
    }> }> | undefined;
    const competitors = competitions?.[0]?.competitors;
    const home = competitors?.filter(team => team.homeAway === 'home');
    const away = competitors?.filter(team => team.homeAway === 'away');
    const status = (event?.status as { type?: { name?: string; state?: string; completed?: boolean } } | undefined)?.type;
    const homeId = home?.[0]?.team?.id;
    const awayId = away?.[0]?.team?.id;
    const validId = (id: unknown): id is string => typeof id === 'string' && /^[1-9]\d*$/.test(id)
      && Number.isSafeInteger(Number(id));
    if (matches.length !== 1 || !Array.isArray(competitions) || competitions.length !== 1
      || !Array.isArray(competitors) || competitors.length !== 2 || home?.length !== 1 || away?.length !== 1
      || !validId(homeId) || !validId(awayId) || homeId === awayId
      || !sameLocalSlateTeam(home[0].team?.displayName, game.home) || !sameLocalSlateTeam(away[0].team?.displayName, game.away)
      || typeof event.date !== 'string' || Date.parse(event.date) !== Date.parse(game.scheduledStart)
      || status?.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed !== false
      || input.nowMs >= Date.parse(game.conservativeCutoff)) {
      throw new Error('NBA_LOCAL_BINDING_GAME_INVALID');
    }
    return { gameId: game.gameId, eventId: game.eventId, scheduledStart: game.scheduledStart,
      teamIds: [Number(homeId), Number(awayId)] };
  });
  return { planSha256: plan.planSha256, games };
}