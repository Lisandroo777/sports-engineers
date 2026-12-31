import type { LocalSlateStatus } from './localSlatePaidDispatcher';
import type { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';

type Game = ReturnType<typeof prepareLocalSlateAcquisitionPlan>['games'][number];

export async function readLocalSlateEspnStatus(input: { slateDate: string; game: Game; signal: AbortSignal;
  fetch: typeof fetch; now: () => number }): Promise<LocalSlateStatus> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.slateDate)) throw new Error('NBA_LOCAL_STATUS_DATE_INVALID');
  const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${input.slateDate.replaceAll('-', '')}`;
  const response = await input.fetch(url, { method: 'GET', cache: 'no-store', redirect: 'error', signal: input.signal });
  if (!response.ok || !response.body) throw new Error('NBA_LOCAL_STATUS_UNAVAILABLE');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 1_500_000) throw new Error('NBA_LOCAL_STATUS_TOO_LARGE');
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const observed = input.now();
  if (!Number.isSafeInteger(observed) || observed < 0) throw new Error('NBA_LOCAL_STATUS_CLOCK_INVALID');
  const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!Array.isArray(payload?.events)) throw new Error('NBA_LOCAL_STATUS_PAYLOAD_INVALID');
  const matches = payload.events.filter((event: { id?: unknown }) => event?.id === input.game.gameId);
  if (matches.length !== 1) throw new Error('NBA_LOCAL_STATUS_GAME_AMBIGUOUS');
  const event = matches[0];
  const competitions = event.competitions;
  const competitors = competitions?.[0]?.competitors;
  const home = competitors?.filter((item: { homeAway?: unknown }) => item.homeAway === 'home');
  const away = competitors?.filter((item: { homeAway?: unknown }) => item.homeAway === 'away');
  const status = event.status?.type;
  const observedStart = typeof event.date === 'string' ? Date.parse(event.date) : Number.NaN;
  const plannedStart = Date.parse(input.game.scheduledStart);
  if (!Array.isArray(competitions) || competitions.length !== 1 || !Array.isArray(competitors) || competitors.length !== 2
    || home?.length !== 1 || away?.length !== 1 || home[0].team?.displayName !== input.game.home
    || away[0].team?.displayName !== input.game.away || !Number.isFinite(observedStart)
    || Math.abs(observedStart - plannedStart) > 15 * 60_000
    || typeof status?.name !== 'string' || typeof status?.state !== 'string' || typeof status?.completed !== 'boolean') {
    throw new Error('NBA_LOCAL_STATUS_IDENTITY_INVALID');
  }
  return { gameId: input.game.gameId, eventId: input.game.eventId, home: input.game.home, away: input.game.away,
    scheduledStart: event.date, observedAt: new Date(observed).toISOString(), name: status.name,
    state: status.state, completed: status.completed };
}