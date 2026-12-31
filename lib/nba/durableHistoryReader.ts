import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hasDurableKV } from '../storage/kv';
import { validateFreeHistorySeed, type FreeHistoryState } from './historyUpdate';
import { easternDate, eventIdentity, scoreboardURL, summaryObservations, summaryURL, verifyReceipt } from './historyUpdateCore.mjs';
import { createHistoryUpdateStore, type LoadedHistory } from './historyUpdateStore';
import type { NBAGameLogEntry, NBAGameStatMap } from './types';

const SEED_COUNT = 308;
const SEED_OBSERVATIONS_SHA256 = 'a6497af7c4623293256c060da65cb6dbc00acb5673d740f83747d5446b0907aa';
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export interface DurableNBAHistoryOptions { asOf?: string }
type Receipt = { url: string; sha256: string; fetchedAt: string; completedAt?: string | null };
type Observation = {
  playerId: string; teamId: string; gameId: string; startedAt: string; completedAt: string | null;
  knownAt: string; availableAt: string; originalKnownAt: string | null; didNotPlay: boolean | null;
  minutes: number | null; stats: Record<string, number | null>; source: Receipt;
  completionEvidence: unknown; identityEvidence?: string;
};
type Competitor = { homeAway?: string; score?: string | number; team: { id: string; displayName?: string; abbreviation?: string } };
type Metadata = { gameDate: string; atVs?: string; gameResult?: string; opponent?: { displayName?: string; abbreviation?: string } };

export async function readDurableNBAPlayerHistory(loaded: LoadedHistory<FreeHistoryState>, playerId: number | string,
  seasonYear?: number, options: DurableNBAHistoryOptions = {}): Promise<NBAGameLogEntry[] | null> {
  const cutoff = options.asOf ?? new Date().toISOString();
  assert.ok(Number.isFinite(Date.parse(cutoff)), 'DURABLE_HISTORY_INVALID_CUTOFF');
  assert.equal(digest(loaded.revision), loaded.head.hash, 'DURABLE_HISTORY_REVISION_HASH_MISMATCH');
  assert.equal(loaded.head.revision, loaded.revision.revision, 'DURABLE_HISTORY_REVISION_MISMATCH');
  assert.equal(digest(loaded.revision.payload), loaded.revision.stateHash, 'DURABLE_HISTORY_STATE_HASH_MISMATCH');
  const state = validateFreeHistorySeed(loaded.revision.payload);
  assert.ok(state.observations.length >= SEED_COUNT, 'CORRECTION_REVIEW_REQUIRED: missing seed observations');
  assert.equal(digest(state.observations.slice(0, SEED_COUNT)), SEED_OBSERVATIONS_SHA256,
    'CORRECTION_REVIEW_REQUIRED: changed seed observations');
  const now = new Date().toISOString();
  const requestedSeason = seasonYear ?? (new Date(cutoff).getUTCFullYear() + (new Date(cutoff).getUTCMonth() >= 9 ? 1 : 0));
  const watch = state.watch.find(player => player.playerId === String(playerId));
  if (!watch || requestedSeason !== state.season) return null;
  const receiptFor = (reference: Receipt) => {
    const matches = state.sources.filter(source => source.url === reference.url && source.sha256 === reference.sha256
      && source.fetchedAt === reference.fetchedAt && (source.completedAt ?? null) === (reference.completedAt ?? null));
    assert.equal(matches.length, 1, 'DURABLE_HISTORY_SOURCE_REFERENCE_INVALID');
    return matches[0];
  };
  const replayed = new Map<string, Awaited<ReturnType<typeof summaryObservations>>>();
  const seen = new Map<string, Observation>();
  const logs: NBAGameLogEntry[] = [];
  for (const [index, rawRow] of state.observations.entries()) {
    const row = rawRow as unknown as Observation;
    const owner = state.watch.find(player => player.playerId === row.playerId);
    assert.ok(owner && owner.teamId === row.teamId, 'DURABLE_HISTORY_PLAYER_TEAM_MISMATCH');
    const key = `${row.playerId}:${row.gameId}`;
    const previous = seen.get(key);
    if (previous) {
      assert.deepEqual(row, previous, 'CORRECTION_REVIEW_REQUIRED: conflicting duplicate observation');
      continue;
    }
    seen.set(key, row);
    const source = receiptFor(row.source);
    const parsed = verifyReceipt(source, now, index < SEED_COUNT);
    let metadata: Metadata;
    let identityEvidence: string;
    if (index < SEED_COUNT) {
      assert.equal(source.url, `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${row.playerId}/gamelog?season=${state.season}`,
        'DURABLE_HISTORY_SEED_URL_MISMATCH');
      metadata = parsed.events?.[row.gameId];
      assert.ok(metadata, 'DURABLE_HISTORY_SEED_EVENT_MISSING');
      assert.equal(Date.parse(metadata.gameDate), Date.parse(row.startedAt), 'DURABLE_HISTORY_SEED_DATE_MISMATCH');
      assert.ok(['@', 'vs', 'vs.'].includes(metadata.atVs ?? ''), 'DURABLE_HISTORY_HOME_AWAY_MISSING');
      identityEvidence = row.identityEvidence!;
    } else {
      assert.equal(source.url, summaryURL(row.gameId), 'DURABLE_HISTORY_SUMMARY_URL_MISMATCH');
      const evidence = row.completionEvidence as { scoreboardSha256: string; summarySha256: string };
      assert.equal(evidence.summarySha256, source.sha256, 'DURABLE_HISTORY_SUMMARY_HASH_MISMATCH');
      const boards = state.sources.filter(receipt => receipt.sha256 === evidence.scoreboardSha256
        && receipt.url === scoreboardURL(easternDate(row.startedAt)));
      assert.equal(boards.length, 1, 'DURABLE_HISTORY_SCOREBOARD_REFERENCE_INVALID');
      const scoreboard = boards[0];
      const replayKey = `${row.gameId}:${digest(scoreboard)}:${digest(source)}`;
      let derived = replayed.get(replayKey);
      if (!derived) {
        const board = verifyReceipt(scoreboard, now);
        const events = (board.events ?? []).filter((event: { id: string }) => String(event.id) === row.gameId);
        assert.equal(events.length, 1, 'DURABLE_HISTORY_EVENT_IDENTITY_INVALID');
        const event = eventIdentity(events[0], easternDate(row.startedAt), state.season, scoreboard.completedAt);
        derived = await summaryObservations(state, event, scoreboard, source, now);
        replayed.set(replayKey, derived);
      }
      assert.deepEqual(row, derived.find((candidate: Observation) => candidate.playerId === row.playerId),
        'CORRECTION_REVIEW_REQUIRED: summary observation mismatch');
      const competitors = parsed.header.competitions[0].competitors as Competitor[];
      const own = competitors.find(team => String(team.team.id) === row.teamId);
      const opponent = competitors.find(team => String(team.team.id) !== row.teamId);
      assert.ok(own && opponent && (own.homeAway === 'home' || own.homeAway === 'away')
        && opponent.homeAway === (own.homeAway === 'home' ? 'away' : 'home'), 'DURABLE_HISTORY_HOME_AWAY_MISSING');
      const score = (value: unknown) => (typeof value === 'number' || typeof value === 'string' && value.trim() !== '')
        && Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
      const ownScore = score(own.score), opponentScore = score(opponent.score);
      metadata = { gameDate: row.startedAt, atVs: own.homeAway === 'away' ? '@' : 'vs', opponent: opponent.team,
        gameResult: ownScore === null || opponentScore === null ? undefined : ownScore > opponentScore ? 'W' : ownScore < opponentScore ? 'L' : 'T' };
      identityEvidence = 'SCOREBOARD_SUMMARY_PLAYER_TEAM_VERIFIED';
    }
    assert.ok([row.startedAt, row.knownAt, row.availableAt].every(value => typeof value === 'string' && Number.isFinite(Date.parse(value))),
      'DURABLE_HISTORY_TIMESTAMP_INVALID');
    if (row.playerId !== String(playerId) || row.didNotPlay !== false || !Number.isFinite(row.minutes) || row.minutes! < 5
      || Date.parse(row.knownAt) > Date.parse(cutoff) || Date.parse(row.availableAt) > Date.parse(cutoff)
      || Date.parse(row.startedAt) >= Date.parse(cutoff)) continue;
    const stats: NBAGameStatMap = { minutes: row.minutes! };
    for (const [market, stat] of [['points', 'points'], ['rebounds', 'totalRebounds'], ['assists', 'assists']]) {
      const value = row.stats[market];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) stats[stat] = value;
    }
    logs.push({ gameId: row.gameId, date: row.startedAt, season: state.season, phase: 'REGULAR', round: null,
      opponent: metadata.opponent?.displayName ?? 'Data unavailable', opponentAbbreviation: metadata.opponent?.abbreviation ?? '',
      homeAway: metadata.atVs === '@' ? 'away' : 'home', result: metadata.gameResult ?? null, stats,
      historyProvenance: { source: 'DURABLE_FREE_HISTORY', revision: loaded.head.revision, hash: loaded.head.hash,
        playerId: row.playerId, teamId: row.teamId, receipt: { ...row.source }, completedAt: row.completedAt,
        completionEvidence: row.completionEvidence, knownAt: row.knownAt, availableAt: row.availableAt,
        originalKnownAt: row.originalKnownAt, identityEvidence } });
  }
  return logs.sort((left, right) => Date.parse(left.date) - Date.parse(right.date));
}

export async function loadDurableNBAPlayerHistory(playerId: number | string, seasonYear?: number,
  options: DurableNBAHistoryOptions = {}): Promise<NBAGameLogEntry[] | null> {
  try {
    if (!hasDurableKV()) return null;
    const loaded = await createHistoryUpdateStore<FreeHistoryState>().load();
    return loaded ? await readDurableNBAPlayerHistory(loaded, playerId, seasonYear, options) : null;
  } catch (cause) {
    throw new Error('DURABLE_NBA_HISTORY_READ_FAILED', { cause });
  }
}