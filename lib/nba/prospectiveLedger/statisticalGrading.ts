import { createHash } from 'node:crypto';
import { gradeNBAActual, validateNBAProspectiveSnapshot } from './core';
import type { NBAProspectivePredictionSnapshot } from './types';

export interface NBAStatisticalGradeRevision {
  revisionId: string;
  predictionId: string;
  snapshotFingerprint: string;
  kind: 'STATISTICAL_ONLY';
  sportsbookSettlement: 'UNVERIFIED';
  grade: 'WIN' | 'LOSS' | 'PUSH';
  actual: number;
  source: 'ESPN_PUBLIC_SUMMARY';
  sourceUrl: string;
  sourceSignature: string;
  observedAt: string;
  supersedesRevisionId: string | null;
}

export interface NBAStatisticalGradeRepository {
  getSnapshot(predictionId: string): Promise<NBAProspectivePredictionSnapshot | null>;
  revisions(predictionId: string): Promise<NBAStatisticalGradeRevision[]>;
  appendIfCurrent(revision: NBAStatisticalGradeRevision, evidence: Uint8Array): Promise<'CREATED' | 'UNCHANGED' | 'CONFLICT'>;
}

type Summary = {
  header?: { id?: string; competitions?: Array<{ id?: string; date?: string; status?: { type?: { completed?: boolean; state?: string; name?: string } };
    competitors?: Array<{ homeAway?: string; team?: { id?: string; displayName?: string } }> }> };
  boxscore?: { players?: Array<{ team?: { id?: string; displayName?: string }; statistics?: Array<{ labels?: string[];
    athletes?: Array<{ athlete?: { id?: string; displayName?: string }; stats?: string[]; didNotPlay?: boolean }> }> }> };
};

export async function linkNBAStatisticalGrade(predictionId: string, repository: NBAStatisticalGradeRepository,
  fetchSummary: typeof fetch): Promise<'CREATED' | 'UNCHANGED' | 'CONFLICT'> {
  const saved = await repository.getSnapshot(predictionId);
  if (!saved) throw new Error('Prediction not found.');
  const snapshot = structuredClone(saved);
  validateNBAProspectiveSnapshot(snapshot);
  if (snapshot.predictionId !== predictionId || !/^\d+$/.test(snapshot.gameId)
    || !Number.isFinite(Date.parse(snapshot.createdAt)) || Date.now() <= Date.parse(snapshot.tipoff)) throw new Error('Invalid prediction or game chronology.');
  const sourceUrl = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${snapshot.gameId}`;
  const response = await fetchSummary(sourceUrl, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!response.ok || response.url !== sourceUrl) throw new Error('ESPN summary unavailable or source mismatch.');
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0 || bytes.length > 2_000_000) throw new Error('Invalid ESPN summary size.');
  const observedAt = new Date().toISOString();
  if (Date.parse(observedAt) <= Date.parse(snapshot.tipoff)) throw new Error('ESPN observation predates the game.');
  const actual = validateNBAStatisticalEvidence(snapshot, bytes);
  const sourceSignature = createHash('sha256').update(bytes).digest('hex');
  const history = await repository.revisions(predictionId);
  if (history.some((revision, index) => revision.predictionId !== predictionId
    || revision.snapshotFingerprint !== snapshot.contentFingerprint || revision.kind !== 'STATISTICAL_ONLY'
    || !Number.isFinite(Date.parse(revision.observedAt)) || Date.parse(revision.observedAt) <= Date.parse(snapshot.tipoff)
    || (index > 0 && Date.parse(revision.observedAt) <= Date.parse(history[index - 1].observedAt))
    || revision.supersedesRevisionId !== (history[index - 1]?.revisionId ?? null))) throw new Error('Invalid statistical revision history.');
  const current = history.at(-1);
  if (current?.sourceSignature === sourceSignature) return 'UNCHANGED';
  if (current && Date.parse(current.observedAt) >= Date.parse(observedAt)) return 'CONFLICT';
  if (history.some(revision => revision.sourceSignature === sourceSignature)) return 'CONFLICT';
  const supersedesRevisionId = current?.revisionId ?? null;
  const revisionId = createHash('sha256').update(JSON.stringify([predictionId, snapshot.contentFingerprint, sourceSignature, supersedesRevisionId])).digest('hex');
  return repository.appendIfCurrent({ revisionId, predictionId, snapshotFingerprint: snapshot.contentFingerprint,
    kind: 'STATISTICAL_ONLY', sportsbookSettlement: 'UNVERIFIED', grade: gradeNBAActual(actual, snapshot.line, snapshot.direction), actual,
    source: 'ESPN_PUBLIC_SUMMARY', sourceUrl, sourceSignature, observedAt, supersedesRevisionId }, bytes);
}

export function validateNBAStatisticalEvidence(snapshot: NBAProspectivePredictionSnapshot, bytes: Uint8Array): number {
  if (bytes.length === 0 || bytes.length > 2_000_000) throw new Error('Invalid ESPN summary size.');
  const summary = JSON.parse(Buffer.from(bytes).toString('utf8')) as Summary;
  const competitions = summary.header?.competitions;
  if (summary.header?.id !== snapshot.gameId || competitions?.length !== 1) throw new Error('ESPN game mismatch.');
  const competition = competitions[0];
  const status = competition.status?.type;
  if (competition.id !== snapshot.gameId || Date.parse(competition.date ?? '') !== Date.parse(snapshot.tipoff)
    || status?.completed !== true || status.state !== 'post' || status.name !== 'STATUS_FINAL') throw new Error('ESPN game is not the exact final.');
  const competitors = competition.competitors ?? [];
  const home = competitors.filter(row => row.homeAway === 'home');
  const away = competitors.filter(row => row.homeAway === 'away');
  if (competitors.length !== 2 || home.length !== 1 || away.length !== 1
    || home[0].team?.displayName !== snapshot.homeTeam || away[0].team?.displayName !== snapshot.awayTeam
    || !home[0].team?.id || !away[0].team?.id || home[0].team.id === away[0].team.id
    || ![snapshot.homeTeam, snapshot.awayTeam].includes(snapshot.team)
    || ![snapshot.homeTeam, snapshot.awayTeam].includes(snapshot.opponent) || snapshot.team === snapshot.opponent) throw new Error('ESPN matchup mismatch.');
  const playerTeam = snapshot.team === snapshot.homeTeam ? home[0].team : away[0].team;
  const players = (summary.boxscore?.players ?? []).flatMap(team => (team.statistics ?? []).flatMap(group =>
    (group.athletes ?? []).filter(row => row.athlete?.id === String(snapshot.playerId)).map(row => ({ team: team.team, group, row }))));
  if (players.length !== 1 || players[0].team?.id !== playerTeam?.id || players[0].team?.displayName !== snapshot.team
    || players[0].row.athlete?.displayName !== snapshot.player || players[0].row.didNotPlay !== false) throw new Error('ESPN player mismatch or participation unavailable.');
  const { group, row } = players[0];
  const label = { points: 'PTS', rebounds: 'REB', assists: 'AST' }[snapshot.market];
  if (!label || group.labels?.filter(value => value === label).length !== 1 || group.labels.filter(value => value === 'MIN').length !== 1) throw new Error('ESPN market unavailable.');
  const raw = row.stats?.[group.labels.indexOf(label)];
  const minutes = row.stats?.[group.labels.indexOf('MIN')];
  if (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))
    || typeof minutes !== 'string' || !/^(?:\d+|\d+:\d{2})$/.test(minutes) || Number(minutes.split(':')[0]) <= 0) throw new Error('ESPN statistic or participation unavailable.');
  return Number(raw);
}