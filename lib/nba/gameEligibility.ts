import { AsyncLocalStorage } from 'node:async_hooks';
import { getNBASchedule, type NBAScheduleStatus } from './schedule';
import type { NBAGame } from './types';

type ScheduleSnapshot = { schedule: NBAGame[]; statuses: Map<string, NBAScheduleStatus> };
const snapshots = new AsyncLocalStorage<Map<string, Promise<ScheduleSnapshot>>>();

export function withNBAEligibilitySnapshot<T>(operation: () => Promise<T>): Promise<T> {
  return snapshots.run(new Map(), operation);
}

export function readNBAEligibilitySnapshot(date: string): Promise<ScheduleSnapshot> {
  const active = snapshots.getStore();
  const existing = active?.get(date);
  if (existing) return existing;
  const read = readSchedule(date);
  active?.set(date, read);
  return read;
}

async function readSchedule(date: string): Promise<ScheduleSnapshot> {
  let statuses = new Map<string, NBAScheduleStatus>();
  const schedule = await getNBASchedule(date, undefined, value => { statuses = value; });
  return { schedule, statuses };
}

export async function verifyNBAUpcomingGame(date: string, expected: NBAGame): Promise<boolean> {
  const { schedule, statuses } = await readNBAEligibilitySnapshot(date);
  const current = schedule.find(game => game.id === expected.id);
  return Boolean(current && statuses.get(expected.id) === 'SCHEDULED' && !current.completed
    && current.homeTeam.id === expected.homeTeam.id && current.awayTeam.id === expected.awayTeam.id
    && Number.isFinite(Date.parse(current.gameTime)) && Date.parse(current.gameTime) === Date.parse(expected.gameTime)
    && Date.parse(current.gameTime) > Date.now());
}
