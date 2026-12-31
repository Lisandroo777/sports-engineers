import { getNBASchedule } from '../schedule';
import { getNBATeamRoster, searchNBAPlayers, normalizeNBAPlayerName } from '../players';
import { getNBAPlayerGameLogs } from '../stats';
import { getNBAInjuryStatuses } from '../injuries';
import { nbaSeasonYear } from '../prediction/v2/diagnostics';
import { getOddsEventsForSport, withOneRunPaidRefresh } from '../../odds/client';
import { acquireNBAResearchReceipt } from '../prediction/researchAcquisition';
import { loadNBAResearchEvents } from '../prediction/researchReceipt';
import { defaultNBAProspectiveCaptureDependencies } from './capture';
import { prepareNBAProspectiveCapture } from './coordinatedCapture';
import { collectionJobStore, executeNBACollectionJob, planNBACollection, type CollectionJob } from './collection';
import { COLLECTION_CREDITS_PER_GAME, COLLECTION_MARKETS, getNBACollectionApproval, reserveNBACollectionAttempt } from './collectionApproval';
import { assertV1AcquisitionConsistencyProven } from '../prediction/v1AcquisitionConsistencyGate';

export function nbaCollectionEnabled() {
  return process.env.NBA_PROSPECTIVE_COLLECTION_ENABLED === 'true'
    && process.env.NBA_ODDS_AUTO_REFRESH === 'true'
    && process.env.ODDS_AUTO_REFRESH !== 'true'
    && process.env.ODDS_ALLOW_PAID_REFRESH !== 'true';
}

export async function discoverNBACollection(now = new Date()) {
  const date = (time: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit' }).format(time);
  const dates = [...new Set([date(now), date(new Date(now.getTime() + 86400000))])];
  const schedules = await Promise.all(dates.map(day => getNBASchedule(day)));
  const events = await getOddsEventsForSport('basketball_nba');
  return dates.flatMap((day, index) => planNBACollection(schedules[index], events, day, now));
}

export function checkNBACollectionDeadline(deadline: number, now = Date.now()) {
  if (now >= deadline) throw new Error('Collection worker soft deadline reached; no further acquisition or persistence.');
}

async function preloadCollectionGame(job: CollectionJob, approvalId: string, deadline: number) {
  checkNBACollectionDeadline(deadline);
  const game = (await getNBASchedule(job.date)).find(row => row.id === job.gameId && row.gameTime === job.tipoff);
  if (!game || !job.event) throw new Error('Scheduled game changed; collection must be replanned.');
  const rosters = await Promise.all([game.homeTeam.id, game.awayTeam.id].map(id => getNBATeamRoster(String(id))));
  const names = [...new Set(rosters.flat().map(player => player.name))];
  if (!names.length) throw new Error('Free ESPN roster unavailable.');
  const identities = new Map<string, Awaited<ReturnType<typeof searchNBAPlayers>>>();
  const histories = new Map<string, Awaited<ReturnType<typeof getNBAPlayerGameLogs>>>();
  const observed = new Map<number, string>();
  const eligible: string[] = [];
  const excluded: Record<string, number> = {};
  const season = nbaSeasonYear(game.gameTime);
  for (const name of names) {
    checkNBACollectionDeadline(deadline);
    const players = (await searchNBAPlayers(name)).filter(player => normalizeNBAPlayerName(player.name) === normalizeNBAPlayerName(name)
      && player.team != null && [game.homeTeam.id, game.awayTeam.id].includes(player.team.id)
      && [game.homeTeam.displayName, game.awayTeam.displayName].includes(player.team.displayName));
    if (players.length !== 1) { excluded.IDENTITY_UNVERIFIED = (excluded.IDENTITY_UNVERIFIED ?? 0) + 1; continue; }
    const player = players[0];
    for (const year of [season - 1, season]) {
      checkNBACollectionDeadline(deadline);
      histories.set(`${player.id}:${year}`, await getNBAPlayerGameLogs(player.id, year));
    }
    observed.set(player.id, new Date().toISOString());
    const prior = histories.get(`${player.id}:${season - 1}`)!;
    const valid = ['points', 'totalRebounds', 'assists'].every(stat => prior.filter(log => log.phase === 'REGULAR'
      && log.season === season - 1 && Date.parse(log.date) < Date.parse(job.cutoff)
      && (log.stats.minutes ?? 0) >= 5 && Number.isFinite(log.stats[stat])).length >= 20);
    if (!valid) { excluded.INSUFFICIENT_PRIOR_SEASON = (excluded.INSUFFICIENT_PRIOR_SEASON ?? 0) + 1; continue; }
    identities.set(normalizeNBAPlayerName(name), players);
    eligible.push(name);
  }
  if (!eligible.length) throw new Error('No verified roster candidates meet the frozen baseline.');
  checkNBACollectionDeadline(deadline);
  const injuries = await getNBAInjuryStatuses();
  const injuriesAt = new Date().toISOString();
  const cachedEvents = await loadNBAResearchEvents(job.date);
  const prepared = await prepareNBAProspectiveCapture({ date: job.date, gameId: job.gameId, playerNames: eligible }, {
    ...defaultNBAProspectiveCaptureDependencies,
    modelRevision: 'nba-v2-calibrated-v2-75pct',
    capture: async snapshot => {
      checkNBACollectionDeadline(deadline);
      const approval = await getNBACollectionApproval();
      if (approval.status !== 'ACTIVE' || approval.approval?.id !== approvalId) throw new Error('Collection approval expired or unavailable before persistence.');
      checkNBACollectionDeadline(deadline);
      return defaultNBAProspectiveCaptureDependencies.capture(snapshot);
    },
    schedule: async () => [game], researchEvents: async () => [...cachedEvents.filter(event => event.id !== job.event!.id), job.event!],
    events: async () => { throw new Error('Unexpected event network after preload.'); },
    searchPlayers: async name => identities.get(normalizeNBAPlayerName(name)) ?? [],
    playerLogs: async (id, year) => histories.get(`${id}:${year}`) ?? [],
    injuries: async () => injuries,
    observedAt: (source, id) => source === 'injuries' ? injuriesAt : observed.get(id!)!,
  });
  return { run: async (refresh: () => Promise<void>) => ({ ...await prepared.run(refresh), preloadExcluded: excluded, preloadPlayers: eligible.length }) };
}

export async function runNBACollectionTick() {
  const deadline = Date.now() + 240000;
  if (!nbaCollectionEnabled()) return { status: 'DISABLED', jobs: [] };
  const approval = await getNBACollectionApproval();
  if (approval.status !== 'ACTIVE' || !approval.approval) return { status: approval.status, jobs: [] };
  // Discovery may update shared provider accounting; do not start an active
  // collection tick until its paid-attempt protocol is safe.
  assertV1AcquisitionConsistencyProven();
  const approvalId = approval.approval.id;
  const jobs = await discoverNBACollection();
  checkNBACollectionDeadline(deadline);
  const results = [];
  for (const job of jobs.filter(row => row.state === 'MISSED_WINDOW')) {
    if (!await collectionJobStore.get(job.id)) await collectionJobStore.save(job, { status: 'MISSED_WINDOW', at: new Date().toISOString() });
  }
  for (const job of jobs.filter(row => row.state === 'DUE')) {
    const prior = await collectionJobStore.get(job.id);
    if (prior?.status === 'COMPLETED' || await collectionJobStore.paidStarted(job.gameId)) continue;
    const result = await executeNBACollectionJob(job, {
      enabled: nbaCollectionEnabled(), now: () => new Date(), store: collectionJobStore,
      prepare: () => preloadCollectionGame(job, approvalId, deadline),
      refresh: () => withOneRunPaidRefresh(() => acquireNBAResearchReceipt(job.event!, [...COLLECTION_MARKETS],
        async () => {
          checkNBACollectionDeadline(deadline);
          await reserveNBACollectionAttempt(approvalId, job.gameId, job.latestStart);
          checkNBACollectionDeadline(deadline);
        }),
        { maxRequests: 1, maxCredits: COLLECTION_CREDITS_PER_GAME, sport: 'nba' }),
    });
    results.push({ jobId: job.id, gameId: job.gameId, ...result });
    break;
  }
  return { status: 'ACTIVE', jobs: results };
}