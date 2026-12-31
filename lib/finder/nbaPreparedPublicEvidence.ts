import { createHash } from 'node:crypto';
import { getNBASchedule, normalizeNBAScheduleStatuses, type NBAScheduleStatus } from '../nba/schedule';
import { getNBAPlayer, getNBATeamRoster, normalizeNBAPlayer, normalizeNBATeamRoster, resolveNBAEventPlayer } from '../nba/players';
import { normalizeNBASchedule } from '../nba/schedule';
import { getNBAPlayerGameLogs, normalizeNBAPlayerGameLogs } from '../nba/stats';
import { loadFinderOfficialInjuries, type FinderOfficialGame, type OfficialInjuryEvidenceCapture, type OfficialInjuryEvidenceCollector } from '../nba/prediction/finderOfficialInjuries';
import { officialInjuryMatchup } from '../nba/prediction/localVerifiedInjuries';
import type { NBAGame, NBAPlayer, NBAGameLogEntry } from '../nba/types';
import type { OfficialInjuryTarget } from '../nba/intelligence/currentOfficialInjuries';
import { officialRosterNameCandidates } from '../nba/intelligence/officialRosterIdentity';
import type { PreparedFinderHistory } from '../nba/prediction/preparedFinderHistory';
import { resolvePreparedFinderHistory } from '../nba/prediction/preparedFinderHistory';
import { sameLocalSlateTeam } from '../nba/prediction/localSlateTeamIdentity';
import { isOfficialInjuryIndexURL, selectLatestOfficialInjuryRevision } from '../nba/prediction/latestOfficialInjuryIndex';
import { extractOfficialPdf, parseOfficialItems } from '../nba/intelligence/adapters/officialInjuries';
import type { prepareLocalSlateAcquisitionPlan } from '../nba/prediction/localSlateAcquisitionPlan';
import { createNBAContextProvider } from '../nba/context/provider';
import type { NBAContextSnapshot, SourceReference } from '../nba/context/types';
import type { NBAESPNCollector } from '../nba/client';
import { NBADataUnavailableError } from '../nba/client';
import { isDeepStrictEqual } from 'node:util';
import { iso } from '../nba/context/evidence';
import { normalizeInjuries, normalizeNews, normalizeScheduleEvent, normalizeSummary, record, list } from '../nba/context/normalize';

export type NBAPreparedPublicEvidence = object;
export type NBAArchivedPublicEvidence = object;
type PublicCapture = { requestId?: string; url: string; startedAt: string; completedAt: string; status: number; sha256: string; body: Uint8Array };
type OfficialCapture = OfficialInjuryEvidenceCapture;
type Evidence = { date: string; observedAt: number; captureStartedAt?: number; schedule: NBAGame[]; injuries: Map<string, FinderOfficialGame>;
  rosters: Map<string, NBAPlayer[]>; profiles: Map<number, NBAPlayer>; histories: PreparedFinderHistory[];
  contexts: Map<string, NBAContextSnapshot>; contextRequests: number };
const evidence = new WeakMap<NBAPreparedPublicEvidence, Evidence>();
const preparedScheduleStatuses = new WeakMap<NBAPreparedPublicEvidence, Map<string, NBAScheduleStatus>>();
const unavailableCaptures = new WeakMap<NBAPreparedPublicEvidence, PublicCapture[]>();
const strictEvidence = new WeakMap<NBAPreparedPublicEvidence, { publicCaptures: PublicCapture[]; officialCaptures: OfficialCapture[]; digest: string; captureDigest: string }>();
const archivedEvidence = new WeakMap<NBAArchivedPublicEvidence, number>();
const decodedCaptures = new WeakMap<PublicCapture, { sha256: string; value: Record<string, unknown> }>();
const sha = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const NBA_PREPARED_PLAYER_CONCURRENCY = 4;

function captureFingerprint(publicCaptures: PublicCapture[], officialCaptures: OfficialCapture[]): string {
  return sha(JSON.stringify([publicCaptures, officialCaptures].map(captures => captures.map(capture => {
    const { body, ...metadata } = capture;
    if (!(body instanceof Uint8Array) || sha(body) !== capture.sha256) throw new Error('NBA_PREPARED_SOURCE_INVALID');
    return metadata;
  }))));
}

function validateUnavailableCaptures(captures: PublicCapture[], startedAt: number) {
  if (!Array.isArray(captures) || captures.length > 1000) throw new Error('NBA_PREPARED_FAILED_SOURCE_INVALID');
  let size = 0;
  for (const capture of captures) {
    size += capture.body?.byteLength ?? 0;
    if (!/^https:\/\/site\.web\.api\.espn\.com\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?(?:\?.*)?$/.test(capture.url)
      || !Number.isInteger(capture.status) || capture.status < 400 || capture.status > 599
      || !(capture.body instanceof Uint8Array) || size > 32 * 1024 * 1024 || sha(capture.body) !== capture.sha256
      || !Number.isFinite(Date.parse(capture.startedAt)) || Date.parse(capture.startedAt) < startedAt
      || Date.parse(capture.completedAt) < Date.parse(capture.startedAt) || !Number.isFinite(Date.parse(capture.completedAt))
      || Date.parse(capture.completedAt) > Date.now()) throw new Error('NBA_PREPARED_FAILED_SOURCE_INVALID');
  }
}

function normalizedFingerprint(value: Evidence): string {
  return sha(JSON.stringify({ date: value.date, observedAt: value.observedAt, captureStartedAt: value.captureStartedAt,
    schedule: value.schedule,
    injuries: [...value.injuries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, game]) => [id, game.bound, game.report,
      [...game.identities.entries()].sort(([a], [b]) => a - b).map(([playerId, source]) => [playerId, source]),
      game.reportBytes ? sha(game.reportBytes) : null]),
    rosters: [...value.rosters.entries()].sort(([a], [b]) => a.localeCompare(b)),
    profiles: [...value.profiles.entries()].sort(([a], [b]) => a - b), histories: value.histories,
    contexts: [...value.contexts.entries()].sort(([a], [b]) => a.localeCompare(b)), contextRequests: value.contextRequests }));
}

function capturedJson(record: PublicCapture): Record<string, unknown> {
  const cached = decodedCaptures.get(record);
  if (cached?.sha256 === record.sha256) return cached.value;
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(record.body));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('NBA_PREPARED_SOURCE_INVALID');
  decodedCaptures.set(record, { sha256: record.sha256, value: parsed as Record<string, unknown> });
  return parsed as Record<string, unknown>;
}

function bindPublicCaptures(value: Evidence, captures: PublicCapture[], startedAt: number): void {
  const decoded = new Map<PublicCapture, Record<string, unknown>>();
  const parsed = (capture: PublicCapture) => {
    if (!decoded.has(capture)) decoded.set(capture, capturedJson(capture));
    return decoded.get(capture)!;
  };
  const byUrl = new Map<string, PublicCapture[]>();
  const byCanonicalUrl = new Map<string, PublicCapture[]>();
  for (const capture of captures) {
    const url = new URL(capture.url);
    const start = Date.parse(capture.startedAt), end = Date.parse(capture.completedAt);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
      || !capture.requestId || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(capture.requestId)
      || capture.status !== 200 || !(capture.body instanceof Uint8Array) || sha(capture.body) !== capture.sha256
      || !Number.isFinite(start) || !Number.isFinite(end) || start < startedAt || end < start || end > Date.now()) {
      throw new Error('NBA_PREPARED_SOURCE_INVALID');
    }
    const rows = byUrl.get(capture.url) ?? [];
    rows.push(capture);
    byUrl.set(capture.url, rows);
    const canonicalUrl = url.search && url.pathname.endsWith('/gamelog')
      ? `${url.protocol}//${url.host}${url.pathname}` : url.href;
    const canonicalRows = byCanonicalUrl.get(canonicalUrl) ?? [];
    canonicalRows.push(capture);
    byCanonicalUrl.set(canonicalUrl, canonicalRows);
  }
  const scheduleCapture = captures.filter(record => {
    return record.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${value.date.replace(/-/g, '')}`;
  });
  if (scheduleCapture.length !== 1) throw new Error('NBA_PREPARED_SCHEDULE_UNBOUND');
  const normalizedSchedule = normalizeNBASchedule(parsed(scheduleCapture[0]) as never);
  if (!isDeepStrictEqual(normalizedSchedule, value.schedule)) throw new Error('NBA_PREPARED_SCHEDULE_UNBOUND');

  for (const [teamId, roster] of value.rosters) {
    const rows = byCanonicalUrl.get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${teamId}/roster`) ?? [];
    if (rows.length !== 1) throw new Error('NBA_PREPARED_ROSTER_UNBOUND');
    const raw = parsed(rows[0]);
    const team = value.schedule.flatMap(game => [game.homeTeam, game.awayTeam]).find(item => String(item.id) === teamId);
    if (!team || !isDeepStrictEqual(normalizeNBATeamRoster(raw as never, teamId, team), roster)) throw new Error('NBA_PREPARED_ROSTER_UNBOUND');
  }

  for (const [playerId, profile] of value.profiles) {
    const rows = byCanonicalUrl.get(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${playerId}`) ?? [];
    if (rows.length !== 1) throw new Error('NBA_PREPARED_PROFILE_UNBOUND');
    if (!isDeepStrictEqual(normalizeNBAPlayer(parsed(rows[0]) as never, playerId), profile)) {
      throw new Error('NBA_PREPARED_PROFILE_UNBOUND');
    }
  }

  for (const history of value.histories) {
    const declaredSources = [history.sourceEvidence, ...(history.additionalSourceEvidence ?? [])].filter((source): source is NonNullable<PreparedFinderHistory['sourceEvidence']> => Boolean(source));
    if (!declaredSources.length || declaredSources.some(source => !/^[a-f0-9]{64}$/.test(source.sha256))) throw new Error('NBA_PREPARED_HISTORY_UNBOUND');
    const sources = [...new Map(declaredSources.map(source => [`${source.sha256}:${source.completedAt}`, source])).values()];
    const historyUrl = `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${history.playerId}/gamelog`;
    const merged = new Map<string, NBAGameLogEntry>();
    for (const source of sources) {
      const sourceUrl = (() => { try { const url = new URL(source.url); return url.search && url.pathname.endsWith('/gamelog')
        ? `${url.protocol}//${url.host}${url.pathname}` : source.url; } catch { return source.url; } })();
      const rows = sourceUrl === historyUrl
        ? (byCanonicalUrl.get(historyUrl) ?? []).filter(record => record.sha256 === source.sha256 && record.completedAt === source.completedAt) : [];
      if (rows.length !== 1 && !(declaredSources.length > sources.length && rows.length === declaredSources.filter(item => item.sha256 === source.sha256 && item.completedAt === source.completedAt).length)) {
        throw new Error('NBA_PREPARED_HISTORY_UNBOUND');
      }
      const uniqueRows = [...new Map(rows.map(row => [row.sha256, row])).values()];
      if (uniqueRows.length !== 1) throw new Error('NBA_PREPARED_HISTORY_UNBOUND');
      for (const log of normalizeNBAPlayerGameLogs(parsed(uniqueRows[0]) as never).filter(log => log.result
        && log.gameId !== history.gameId && Number.isFinite(Date.parse(log.date))
        && Date.parse(log.date) < Date.parse(history.observedAt) && Date.parse(log.date) < Date.parse(history.tipoff))) {
        if (merged.has(log.gameId)) throw new Error('NBA_PREPARED_HISTORY_DUPLICATE');
        merged.set(log.gameId, log);
      }
    }
    const normalized = [...merged.values()].sort((left, right) => Date.parse(left.date) - Date.parse(right.date));
    if (JSON.stringify(normalized) !== JSON.stringify(history.logs)) throw new Error('NBA_PREPARED_HISTORY_UNBOUND');
  }

  const captureFor = (source: SourceReference, requireBodyHash = true): PublicCapture => {
    const matches = (byUrl.get(source.url) ?? []).filter(item => item.completedAt === source.fetchedAt
      && (!requireBodyHash || item.sha256 === source.recordId));
    if (matches.length !== 1) throw new Error('NBA_PREPARED_CONTEXT_SOURCE_UNBOUND');
    return matches[0];
  };
  const sourceFor = (capture: PublicCapture): SourceReference => {
    const payload = parsed(capture);
    const url = new URL(capture.url);
    const base = `${url.protocol}//${url.host}/apis/site/v2/sports/basketball/nba/`;
    const id = capture.url.startsWith(base) ? capture.url.slice(base.length) : capture.url.slice('https://site.web.api.espn.com/apis/'.length);
    return { id, provider: 'ESPN', url: capture.url, recordId: capture.sha256, publishedAt: null,
      updatedAt: iso(record(payload).timestamp), fetchedAt: capture.completedAt, freshness: 'UNKNOWN' };
  };
  const replaySummary = (source: SourceReference, gameId: string) => {
    const capture = captureFor(source);
    const replay = normalizeSummary(parsed(capture), sourceFor(capture));
    if (!replay || replay.gameId !== gameId) throw new Error('NBA_PREPARED_CONTEXT_SUMMARY_UNBOUND');
    return replay;
  };
  for (const snapshot of value.contexts.values()) {
    const targetCapture = captureFor(snapshot.target.source);
    const targetUrl = new URL(targetCapture.url);
    const targetEvents = targetUrl.pathname.endsWith('/scoreboard') ? list(record(parsed(targetCapture)).events)
      .filter(event => record(event).id === snapshot.target.gameId) : [];
    const replayTarget = targetEvents.length === 1 ? normalizeScheduleEvent(targetEvents[0], sourceFor(targetCapture))
      : replaySummary(snapshot.target.source, snapshot.target.gameId);
    if (!isDeepStrictEqual(replayTarget, snapshot.target)) {
      throw new Error('NBA_PREPARED_CONTEXT_TARGET_MISMATCH');
    }
    for (const game of snapshot.games) {
      if (!isDeepStrictEqual(replaySummary(game.source, game.gameId), game)) throw new Error('NBA_PREPARED_CONTEXT_GAME_MISMATCH');
    }
    for (const game of snapshot.calendar) {
      const capture = captureFor(game.source);
      const payload = parsed(capture);
      const events = list(record(payload).events).filter(event => record(event).id === game.gameId);
      if (events.length !== 1 || !isDeepStrictEqual(normalizeScheduleEvent(events[0], sourceFor(capture)), game)) {
        throw new Error('NBA_PREPARED_CONTEXT_CALENDAR_MISMATCH');
      }
    }
    if (snapshot.injuryFeed.state === 'AVAILABLE') {
      const source = snapshot.injuryFeed.source;
      if (!source) throw new Error('NBA_PREPARED_CONTEXT_INJURY_SOURCE_MISSING');
      const capture = captureFor(source);
      const replay = normalizeInjuries(parsed(capture), sourceFor(capture));
      if (!isDeepStrictEqual(replay, snapshot.injuries)) throw new Error('NBA_PREPARED_CONTEXT_INJURIES_MISMATCH');
    }
    const replayedNews = new Map<string, ReturnType<typeof normalizeNews>[number]>();
    for (const news of snapshot.news) {
      const matches = captures.filter(capture => capture.completedAt === news.source.fetchedAt
        && normalizeNews(parsed(capture), sourceFor(capture)).some(item => isDeepStrictEqual(item, news)));
      if (matches.length !== 1) throw new Error('NBA_PREPARED_CONTEXT_NEWS_MISMATCH');
      replayedNews.set(news.id, news);
    }
    if (replayedNews.size !== snapshot.news.length) throw new Error('NBA_PREPARED_CONTEXT_NEWS_MISMATCH');
  }
}

function validateOfficialCaptureBodies(captures: OfficialCapture[], startedAt: number): void {
  for (const capture of captures) {
    const observed = Date.parse(capture.observedAt);
    const url = new URL(capture.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !(capture.body instanceof Uint8Array) || sha(capture.body) !== capture.sha256
      || !Number.isFinite(observed) || observed < startedAt || observed > Date.now()) throw new Error('NBA_PREPARED_OFFICIAL_SOURCE_INVALID');
  }
}

async function bindOfficialCaptures(value: Evidence, captures: OfficialCapture[], startedAt: number, now = Date.now()): Promise<void> {
  validateOfficialCaptureBodies(captures, startedAt);
  for (const [gameId, game] of value.injuries) {
    const report = captures.filter((capture): capture is Extract<OfficialCapture, { kind: 'INJURY_REPORT' }> => capture.kind === 'INJURY_REPORT' && capture.sha256 === game.report.recordId
      && capture.url === game.report.url && capture.observedAt === game.report.fetchedAt && Boolean(game.reportBytes)
      && Buffer.from(capture.body).equals(Buffer.from(game.reportBytes!)));
    if (report.length !== 1) throw new Error('NBA_PREPARED_OFFICIAL_REPORT_UNBOUND');
    const pdf = report[0];
    const parsed = parseOfficialItems(await extractOfficialPdf(pdf.body));
    if (parsed.issues.length || parsed.reportedAt !== pdf.reportTime || parsed.reportedAt !== game.bound.reportTime) {
      throw new Error('NBA_PREPARED_OFFICIAL_REPORT_CONTENT_MISMATCH');
    }
    if (Date.parse(game.bound.tipoff) - now <= 6 * 3600000) {
      const index = captures.filter((capture): capture is Extract<OfficialCapture, { kind: 'INJURY_INDEX' }> => capture.kind === 'INJURY_INDEX' && capture.slateDate === value.date
        && capture.selectedReportUrl === game.report.url && capture.reportTime === game.bound.reportTime
        && isOfficialInjuryIndexURL(capture.url));
      if (index.length !== 1) throw new Error('NBA_PREPARED_OFFICIAL_INDEX_UNBOUND');
      let html: string;
      try { html = new TextDecoder('utf-8', { fatal: true }).decode(index[0].body); } catch { throw new Error('NBA_PREPARED_OFFICIAL_INDEX_INVALID'); }
      const selected = selectLatestOfficialInjuryRevision(html, value.date, index[0].observedAt);
      if (selected.sourceUrl !== game.report.url || selected.reportTime !== game.bound.reportTime) {
        throw new Error('NBA_PREPARED_OFFICIAL_INDEX_CONTENT_MISMATCH');
      }
      const parsedRows = parsed.rows.filter(row => row.gameDate === value.date && row.matchup === game.bound.matchup);
      for (const [identityPlayerId, source] of game.identities.entries()) {
        const boundRows = game.bound.rows.filter(row => row.identity === 'MATCHED' && row.playerId === identityPlayerId);
        if (boundRows.length !== 1) throw new Error('NBA_PREPARED_OFFICIAL_ROW_UNBOUND');
        const [bound] = boundRows;
        const reportRows = parsedRows.filter(row => row.playerName === bound.playerName
          && row.teamName === bound.teamName && row.status === bound.status);
        if (reportRows.length !== 1) throw new Error('NBA_PREPARED_OFFICIAL_ROW_UNBOUND');
        const rosterNames = bound.playerName ? officialRosterNameCandidates(bound.playerName) : [];
        const roster = captures.filter((capture): capture is Extract<OfficialCapture, { kind: 'ROSTER_IDENTITY' }> => capture.kind === 'ROSTER_IDENTITY' && capture.gameId === gameId
          && capture.teamId === bound.teamId && capture.teamName === bound.teamName
          && capture.sha256 === source.recordId && capture.url === source.url && capture.observedAt === source.fetchedAt);
        if (roster.length !== 1) throw new Error('NBA_PREPARED_OFFICIAL_ROSTER_UNBOUND');
        const capture = roster[0];
        let body: Record<string, unknown>;
        try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(capture.body)); } catch { throw new Error('NBA_PREPARED_OFFICIAL_ROSTER_INVALID'); }
        const team = body.team as Record<string, unknown> | undefined;
        const athletes = body.athletes;
        const matches = Array.isArray(athletes) ? (athletes as Array<Record<string, unknown>>).filter(athlete => {
          const name = athlete.fullName ?? athlete.displayName;
          return typeof name === 'string' && rosterNames.includes(name);
        }) : [];
        if (String(team?.id) !== String(capture.teamId) || team?.displayName !== capture.teamName
          || matches.length !== 1 || Number(matches[0].id) !== identityPlayerId) {
          throw new Error('NBA_PREPARED_OFFICIAL_ROSTER_CONTENT_MISMATCH');
        }
      }
    }
  }
}

async function bindEvidence(value: Evidence, publicCaptures: PublicCapture[], officialCaptures: OfficialCapture[], startedAt: number, now = Date.now()): Promise<void> {
  bindPublicCaptures(value, publicCaptures, startedAt);
  await bindOfficialCaptures(value, officialCaptures, startedAt, now);
}

export async function prepareNBAStrictPublicEvidence(date: string, playersByGame: Record<string, string[]> = {},
  rosterGameIds: readonly string[] = [], includeContext = true, gameLineGameIds: readonly string[] = [],
  injuryGameIds?: readonly string[]): Promise<NBAPreparedPublicEvidence> {
  const startedAt = Date.now();
  const publicCaptures: PublicCapture[] = [];
  const officialCaptures: OfficialCapture[] = [];
  const failedCaptures: PublicCapture[] = [];
  const token = await prepareNBAPublicEvidence(date, playersByGame, rosterGameIds, includeContext,
    capture => {
      const record = { ...capture, body: Uint8Array.from(capture.body) };
      if (capture.status >= 400 && capture.status <= 599
        && /^https:\/\/site\.web\.api\.espn\.com\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(?:\/gamelog)?(?:\?.*)?$/.test(capture.url)) failedCaptures.push(record);
      else publicCaptures.push(record);
    },
    capture => { officialCaptures.push({ ...capture, body: Uint8Array.from(capture.body) }); }, gameLineGameIds, injuryGameIds);
  const value = readNBAPublicEvidence(token, date);
  value.captureStartedAt = startedAt;
  await bindEvidence(value, publicCaptures, officialCaptures, startedAt);
  validateUnavailableCaptures(failedCaptures, startedAt);
  strictEvidence.set(token, { publicCaptures, officialCaptures, digest: normalizedFingerprint(value),
    captureDigest: captureFingerprint(publicCaptures, officialCaptures) });
  unavailableCaptures.set(token, failedCaptures);
  return token;
}

function verifyStrictToken(token: NBAPreparedPublicEvidence, date: string, archivedAt?: number,
  expiredCode = 'NBA_PREPARED_CAPTURE_REQUIRED') {
  const proof = strictEvidence.get(token);
  if (!proof) throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  const stored = evidence.get(token);
  if (!stored || stored.date !== date) throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  const now = archivedAt ?? Date.now();
  if (archivedAt === undefined ? archivedEvidence.has(token) : archivedEvidence.get(token) !== archivedAt) {
    throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  }
  if (now < stored.observedAt || now - stored.observedAt >= 300000) throw new Error(expiredCode);
  let value: Evidence;
  try { value = readEvidenceAt(token, date, archivedAt); } catch {
    const current = archivedAt ?? Date.now();
    if (current < stored.observedAt || current - stored.observedAt >= 300000) {
      throw new Error(expiredCode);
    }
    throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  }
  if (normalizedFingerprint(value) !== proof.digest) throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  if (captureFingerprint(proof.publicCaptures, proof.officialCaptures) !== proof.captureDigest) {
    throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  }
  return { value, publicCaptures: proof.publicCaptures, officialCaptures: proof.officialCaptures };
}

export async function prepareNBAPublicEvidence(date: string, playersByGame: Record<string, string[]> = {},
  rosterGameIds: readonly string[] = [], includeContext = false, collector?: NBAESPNCollector,
  officialCollector?: OfficialInjuryEvidenceCollector, gameLineGameIds: readonly string[] = [],
  injuryGameIds?: readonly string[]): Promise<NBAPreparedPublicEvidence> {
  const observedAt = Date.now();
  let statuses = new Map<string, NBAScheduleStatus>();
  let scheduleCapture: PublicCapture | undefined;
  const scheduleCollector: NBAESPNCollector | undefined = collector ? async capture => {
    scheduleCapture = { ...capture, body: Uint8Array.from(capture.body) };
    await collector(capture);
  } : undefined;
  const schedule = await getNBASchedule(date, scheduleCollector, value => { statuses = value; });
  const rosters = new Map<string, NBAPlayer[]>();
  const profiles = new Map<number, NBAPlayer>();
  const histories: PreparedFinderHistory[] = [];
  const collectPlayers = async () => {
    for (const game of schedule.filter(game => !game.completed && Date.parse(game.gameTime) > Date.now()
    && (playersByGame[game.id]?.length || rosterGameIds.includes(game.id) || gameLineGameIds.includes(game.id)))) {
    try {
      const missingTeams = [game.homeTeam, game.awayTeam].filter(team => !rosters.has(String(team.id)));
      const capturedRosters = await Promise.allSettled(missingTeams.map(async team => {
        const key = String(team.id);
        const roster = collector ? await getNBATeamRoster(key, team, collector) : await getNBATeamRoster(key, team);
        return { key, roster };
      }));
      const failure = capturedRosters.find(result => result.status === 'rejected');
      if (failure?.status === 'rejected') throw failure.reason;
      for (const result of capturedRosters) if (result.status === 'fulfilled') rosters.set(result.value.key, result.value.roster);
    } catch (error) { if (collector) throw error; continue; }
    const dependencies = { roster: async (teamId: string) => rosters.get(teamId) ?? [],
      profile: async (playerId: number | string) => {
        const id = Number(playerId);
        if (!profiles.has(id)) profiles.set(id, collector ? await getNBAPlayer(id, collector) : await getNBAPlayer(id));
        return profiles.get(id)!;
      } };
    const rosterNames = [game.homeTeam, game.awayTeam]
      .flatMap(team => (rosters.get(String(team.id)) ?? []).map(player => player.name));
    const names = [...new Set([...(playersByGame[game.id] ?? []),
      ...(gameLineGameIds.includes(game.id) ? rosterNames : playersByGame[game.id] ? [] : rosterNames)])];
    const uniqueNames = [...new Set(names)];
    const capturedHistoryPlayerIds = new Set<number>();
    let nextPlayer = 0;
    let playerCollectionFailed = false;
    await Promise.all(Array.from({ length: Math.min(NBA_PREPARED_PLAYER_CONCURRENCY, uniqueNames.length) }, async () => {
      while (!playerCollectionFailed && nextPlayer < uniqueNames.length) {
        const name = uniqueNames[nextPlayer++];
        let resolved: Awaited<ReturnType<typeof resolveNBAEventPlayer>>;
        try { resolved = await resolveNBAEventPlayer(name, [game.homeTeam, game.awayTeam], dependencies, Boolean(collector)); }
        catch (error) {
          if (!(error instanceof NBADataUnavailableError)) throw error;
          console.warn('[nba-preparation] player profile unavailable', { gameId: game.id, player: name });
          continue;
        }
        const player = resolved.player;
        if (resolved.status !== 'MATCHED' || !player?.team) continue;
        if (capturedHistoryPlayerIds.has(player.id)) continue;
        capturedHistoryPlayerIds.add(player.id);
        let priorHistoryCapture: PublicCapture | undefined;
        let currentHistoryCapture: PublicCapture | undefined;
        const priorHistoryCollector: NBAESPNCollector | undefined = collector ? async capture => {
          priorHistoryCapture = { ...capture, body: Uint8Array.from(capture.body) };
          await collector(capture);
        } : undefined;
        const currentHistoryCollector: NBAESPNCollector | undefined = collector ? async capture => {
          currentHistoryCapture = { ...capture, body: Uint8Array.from(capture.body) };
          await collector(capture);
        } : undefined;
        let logs: Awaited<ReturnType<typeof getNBAPlayerGameLogs>>;
        try {
          const month = new Date(game.gameTime).getUTCMonth();
          const season = new Date(game.gameTime).getUTCFullYear() + (month >= 7 ? 1 : 0);
          const [prior, current] = await Promise.all([
            collector ? getNBAPlayerGameLogs(player.id, season - 1, {}, priorHistoryCollector)
              : getNBAPlayerGameLogs(player.id, season - 1).catch(() => []),
            collector ? getNBAPlayerGameLogs(player.id, season, {}, currentHistoryCollector)
              : getNBAPlayerGameLogs(player.id, season).catch(() => []),
          ]);
          logs = [...new Map([...prior, ...current].map(log => [log.gameId, log])).values()]
            .sort((left, right) => Date.parse(left.date) - Date.parse(right.date));
        }
        catch (error) {
          if (!(error instanceof NBADataUnavailableError)) throw error;
          console.warn('[nba-preparation] player history unavailable', { gameId: game.id, playerId: player.id });
          continue;
        }
        const observedAt = Date.now();
        const tipoff = Date.parse(game.gameTime);
        if (observedAt >= tipoff) continue;
        histories.push({ playerId: player.id, teamId: player.team.id,
          opponentTeamId: player.team.id === game.homeTeam.id ? game.awayTeam.id : game.homeTeam.id,
          gameId: game.id, tipoff: game.gameTime, observedAt: new Date(observedAt).toISOString(),
          expiresAt: new Date(Math.min(tipoff, observedAt + 300000)).toISOString(),
          ...(priorHistoryCapture ? { sourceEvidence: { url: priorHistoryCapture.url, sha256: priorHistoryCapture.sha256,
            completedAt: priorHistoryCapture.completedAt } } : {}),
          ...(priorHistoryCapture && currentHistoryCapture ? { additionalSourceEvidence: [{
            url: currentHistoryCapture.url, sha256: currentHistoryCapture.sha256, completedAt: currentHistoryCapture.completedAt }] } : {}),
          logs: logs.filter(log => log.result && log.gameId !== game.id && Number.isFinite(Date.parse(log.date))
            && Date.parse(log.date) < observedAt && Date.parse(log.date) < tipoff) });
      }
    }).map(worker => worker.catch(error => {
      playerCollectionFailed = true;
      throw error;
    })));
    }
  };
  const contexts = new Map<string, NBAContextSnapshot>();
  let contextRequests = 0;
  const collectContext = async () => {
    if (!includeContext) return;
    const games = schedule.filter(game => !game.completed && Date.parse(game.gameTime) > Date.now()
      && (playersByGame[game.id]?.length || rosterGameIds.includes(game.id)));
    for (const game of games) {
      if (Date.now() - observedAt >= 300000) throw new Error('NBA_PUBLIC_PREPARATION_EXPIRED');
      const gameLines = gameLineGameIds.includes(game.id);
      let targetFallback = null;
      if (scheduleCapture?.status === 200) {
        const payload: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(scheduleCapture.body));
        const matches = list(record(payload).events).filter(event => record(event).id === game.id);
        const url = new URL(scheduleCapture.url);
        const base = `${url.protocol}//${url.host}/apis/site/v2/sports/basketball/nba/`;
        const source: SourceReference = { id: scheduleCapture.url.slice(base.length), provider: 'ESPN',
          url: scheduleCapture.url, recordId: scheduleCapture.sha256, publishedAt: null,
          updatedAt: iso(record(payload).timestamp), fetchedAt: scheduleCapture.completedAt, freshness: 'UNKNOWN' };
        if (matches.length === 1) targetFallback = normalizeScheduleEvent(matches[0], source);
      }
      const contextProvider = createNBAContextProvider({ maxRequests: gameLines ? 60 : 16, maxGamesPerTeam: gameLines ? 15 : 3,
        collector, targetFallback });
      await Promise.all([game.homeTeam, game.awayTeam].map(async team => {
        try { contexts.set(`${game.id}:${team.id}`, await contextProvider.loadSnapshot({ gameId: game.id, teamId: team.id })); }
        catch (error) { if (collector) throw error; }
      }));
      contextRequests += contextProvider.requestsUsed();
    };
  }
  const targets: OfficialInjuryTarget[] = schedule.filter(game =>
    !game.completed && (injuryGameIds === undefined || injuryGameIds.includes(game.id))).flatMap(game => {
    const matchup = officialInjuryMatchup(game.awayTeam.displayName, game.homeTeam.displayName);
    return matchup ? [{ gameId: game.id, slateDate: date, tipoff: game.gameTime, matchup,
      teams: [{ teamId: game.awayTeam.id, reportName: game.awayTeam.displayName },
        { teamId: game.homeTeam.id, reportName: game.homeTeam.displayName }] }] : [];
  });
  const [, , injuries] = await Promise.all([
    collectPlayers(),
    collectContext(),
    officialCollector ? loadFinderOfficialInjuries(date, targets, officialCollector)
      : loadFinderOfficialInjuries(date, targets),
  ]);
  if (Date.now() < observedAt || Date.now() - observedAt >= 300000) throw new Error('NBA_PUBLIC_PREPARATION_EXPIRED');
  const token = Object.freeze({});
  const value = { date, observedAt, schedule, injuries, rosters, profiles, histories, contexts, contextRequests };
  evidence.set(token, value);
  preparedScheduleStatuses.set(token, statuses);
  return token;
}

function readEvidenceAt(token: NBAPreparedPublicEvidence, date: string, archivedAt?: number): Evidence {
  const value = evidence.get(token);
  const now = archivedAt ?? Date.now();
  if (archivedAt === undefined ? archivedEvidence.has(token) : archivedEvidence.get(token) !== archivedAt) {
    throw new Error('NBA_PREPARED_PUBLIC_EVIDENCE_INVALID');
  }
  if (!value || value.date !== date || now < value.observedAt || now - value.observedAt >= 300000) {
    throw new Error('NBA_PREPARED_PUBLIC_EVIDENCE_INVALID');
  }
  return value;
}

export function readNBAPublicEvidence(token: NBAPreparedPublicEvidence, date: string): Evidence {
  return readEvidenceAt(token, date);
}

export function readNBAPreparedGameStatuses(token: NBAPreparedPublicEvidence, date: string): Map<string, NBAScheduleStatus> {
  if (strictEvidence.has(token)) {
    const proof = verifyStrictToken(token, date);
    const url = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${date.replace(/-/g, '')}`;
    const capture = proof.publicCaptures.find(item => item.url === url);
    if (!capture) throw new Error('NBA_PREPARED_SCHEDULE_UNBOUND');
    const data: Parameters<typeof normalizeNBAScheduleStatuses>[0] = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(capture.body));
    return normalizeNBAScheduleStatuses(data);
  }
  readNBAPublicEvidence(token, date);
  return new Map(preparedScheduleStatuses.get(token) ?? []);
}

function encodePreparedValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return { preparedBytes: Buffer.from(value).toString('base64') };
  if (value instanceof Map) return { preparedMap: [...value.entries()].map(([key, entry]) => [key, encodePreparedValue(entry)]) };
  if (Array.isArray(value)) return value.map(encodePreparedValue);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodePreparedValue(entry)]));
  return value;
}

export function serializeNBAStrictPublicEvidence(token: NBAPreparedPublicEvidence, date: string): Buffer {
  const proof = verifyStrictToken(token, date);
  return Buffer.from(JSON.stringify({ version: 1, date, snapshot: encodePreparedValue(proof.value),
    publicCaptures: encodePreparedValue(proof.publicCaptures), officialCaptures: encodePreparedValue(proof.officialCaptures),
    digest: normalizedFingerprint(proof.value), unavailablePublicCaptures: encodePreparedValue(unavailableCaptures.get(token) ?? []) }));
}

export async function restoreNBAStrictPublicEvidence(bytes: Uint8Array, date: string): Promise<NBAPreparedPublicEvidence> {
  return restorePreparedEvidence(bytes, date);
}

export async function restoreNBAArchivedPublicEvidence(bytes: Uint8Array, date: string, asOf?: number): Promise<NBAArchivedPublicEvidence> {
  let archivedAsOf: unknown = asOf;
  if (archivedAsOf === undefined) {
    try {
      const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      archivedAsOf = snapshot?.snapshot?.observedAt;
    } catch {
      throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
    }
  }
  if (typeof archivedAsOf !== 'number' || !Number.isSafeInteger(archivedAsOf) || archivedAsOf < 0 || archivedAsOf > Date.now()) {
    throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
  }
  return restorePreparedEvidence(bytes, date, archivedAsOf);
}

async function restorePreparedEvidence(bytes: Uint8Array, date: string, asOf?: number): Promise<NBAPreparedPublicEvidence> {
  if (typeof window !== 'undefined' || bytes.byteLength > 64 * 1024 * 1024) throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
  const snapshot = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (Object.keys(value).join(',') === 'preparedBytes' && typeof value.preparedBytes === 'string') {
        const body = Buffer.from(value.preparedBytes, 'base64');
        if (body.toString('base64') !== value.preparedBytes) throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
        return Uint8Array.from(body);
      }
      if (Object.keys(value).join(',') === 'preparedMap' && Array.isArray(value.preparedMap)) return new Map(value.preparedMap);
    }
    return value;
  });
  const value = snapshot.snapshot as Evidence;
  const now = asOf ?? Date.now();
  if (snapshot.version !== 1 || snapshot.date !== date || value?.date !== date
    || !Number.isFinite(value.observedAt) || now < value.observedAt || now - value.observedAt >= 300000
    || !Array.isArray(snapshot.publicCaptures) || !Array.isArray(snapshot.officialCaptures)
    || snapshot.publicCaptures.length + snapshot.officialCaptures.length > 1000
    || normalizedFingerprint(value) !== snapshot.digest) throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
  const captureStartedAt = value.captureStartedAt ?? Math.min(value.observedAt, ...[
    ...snapshot.publicCaptures.map((capture: PublicCapture) => Date.parse(capture.startedAt)),
    ...snapshot.officialCaptures.map((capture: OfficialCapture) => Date.parse(capture.observedAt)),
  ].filter(Number.isFinite));
  if (!Number.isSafeInteger(captureStartedAt) || captureStartedAt < 0
    || value.captureStartedAt !== undefined && captureStartedAt > value.observedAt) {
    throw new Error('NBA_PREPARED_SNAPSHOT_INVALID');
  }
  await bindEvidence(value, snapshot.publicCaptures, snapshot.officialCaptures, captureStartedAt, now);
  validateUnavailableCaptures(snapshot.unavailablePublicCaptures ?? [], value.observedAt);
  const token = Object.freeze({});
  if (asOf !== undefined) archivedEvidence.set(token, asOf);
  evidence.set(token, value);
  strictEvidence.set(token, { publicCaptures: snapshot.publicCaptures, officialCaptures: snapshot.officialCaptures, digest: snapshot.digest,
    captureDigest: captureFingerprint(snapshot.publicCaptures, snapshot.officialCaptures) });
  unavailableCaptures.set(token, snapshot.unavailablePublicCaptures ?? []);
  verifyStrictToken(token, date, asOf, 'NBA_PREPARED_SNAPSHOT_INVALID');
  return token;
}

export function readNBAArchivedPublicEvidence(token: NBAArchivedPublicEvidence, date: string): Evidence {
  const asOf = archivedEvidence.get(token);
  if (asOf === undefined) throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  return verifyStrictToken(token, date, asOf).value;
}

export function nbaArchivedEvidenceAsOf(token: NBAArchivedPublicEvidence): number {
  const asOf = archivedEvidence.get(token);
  if (asOf === undefined) throw new Error('NBA_PREPARED_CAPTURE_REQUIRED');
  return asOf;
}

export function readNBAArchivedSourceCaptures(token: NBAArchivedPublicEvidence, date: string) {
  const asOf = nbaArchivedEvidenceAsOf(token);
  return copySourceCaptures(token, verifyStrictToken(token, date, asOf));
}

export function readNBAArchivedPublicCaptureReferences(token: NBAArchivedPublicEvidence, date: string) {
  return publicCaptureReferences(verifyStrictToken(token, date, nbaArchivedEvidenceAsOf(token)));
}

export function readNBAStrictPublicEvidence(token: NBAPreparedPublicEvidence, date: string): Evidence {
  return verifyStrictToken(token, date).value;
}

export function readNBAPreparedGameParticipation(token: NBAPreparedPublicEvidence, date: string, gameId: string,
  now = Date.now()): PreparedFinderHistory[] {
  const { value } = verifyStrictToken(token, date);
  const game = value.schedule.find(row => row.id === gameId);
  if (!game) throw new Error('NBA_PREPARED_GAME_NOT_FOUND');
  return value.histories.filter(row => row.gameId === gameId
    && (row.teamId === game.homeTeam.id && row.opponentTeamId === game.awayTeam.id
      || row.teamId === game.awayTeam.id && row.opponentTeamId === game.homeTeam.id)
    && resolvePreparedFinderHistory(value.histories, { playerId: row.playerId, teamId: row.teamId,
      opponentTeamId: row.opponentTeamId, gameId, tipoff: game.gameTime, now }) !== null)
    .map(row => ({ ...row, logs: row.logs.map(log => ({ ...log, stats: { ...log.stats } })) }));
}

export function isNBAArchivedPublicEvidence(token: object): boolean {
  return archivedEvidence.has(token);
}

export function hasNBAPreparedOfficialCapture(token: NBAPreparedPublicEvidence): boolean {
  if (archivedEvidence.has(token)) return false;
  const proof = strictEvidence.get(token);
  if (!proof) return false;
  try {
    const value = evidence.get(token);
    if (!value || normalizedFingerprint(value) !== proof.digest) return false;
    if (captureFingerprint(proof.publicCaptures, proof.officialCaptures) !== proof.captureDigest) return false;
    return true;
  } catch { return false; }
}

export function readNBAPreparedSourceCaptures(token: NBAPreparedPublicEvidence, date: string) {
  return copySourceCaptures(token, verifyStrictToken(token, date));
}

export function readNBAPreparedPublicCaptureReferences(token: NBAPreparedPublicEvidence, date: string) {
  return publicCaptureReferences(verifyStrictToken(token, date));
}

function publicCaptureReferences(proof: ReturnType<typeof verifyStrictToken>) {
  return proof.publicCaptures.map(({ url, sha256, completedAt }) => ({ url, sha256, completedAt }));
}

function copySourceCaptures(token: NBAPreparedPublicEvidence, proof: ReturnType<typeof verifyStrictToken>) {
  return { publicCaptures: proof.publicCaptures.map(record => ({ ...record, body: Uint8Array.from(record.body) })),
    unavailablePublicCaptures: (unavailableCaptures.get(token) ?? []).map(record => ({ ...record, body: Uint8Array.from(record.body) })),
    officialCaptures: proof.officialCaptures.map(record => ({ ...record, body: Uint8Array.from(record.body) })) };
}

export function verifyNBAAcquisitionEvidence(token: NBAPreparedPublicEvidence,
  plan: ReturnType<typeof prepareLocalSlateAcquisitionPlan>): void {
  const prepared = readNBAPublicEvidence(token, plan.slateDate);
  const now = Date.now();
  for (const game of plan.games) {
    const matching = prepared.schedule.filter(item => item.id === game.gameId && !item.completed
      && Date.parse(item.gameTime) === Date.parse(game.scheduledStart)
      && sameLocalSlateTeam(item.homeTeam.displayName, game.home) && sameLocalSlateTeam(item.awayTeam.displayName, game.away));
    const injury = prepared.injuries.get(game.gameId);
    const reported = Date.parse(injury?.bound.reportTime ?? '');
    const fetched = Date.parse(injury?.report.fetchedAt ?? '');
    if (matching.length !== 1 || now >= Date.parse(game.conservativeCutoff)
      || !injury || injury.bound.gameId !== game.gameId || Date.parse(injury.bound.tipoff) !== Date.parse(game.scheduledStart)
      || injury.bound.coverage !== 'REPORT_ROWS_PRESENT'
      || !Number.isFinite(reported) || !Number.isFinite(fetched) || reported > fetched || fetched > now
      || now - reported >= 6 * 3600000) throw new Error('NBA_ACQUISITION_PUBLIC_EVIDENCE_INCOMPLETE');
    const histories = prepared.histories.filter(row => row.gameId === game.gameId
      && resolvePreparedFinderHistory(prepared.histories, { playerId: row.playerId, teamId: row.teamId,
        opponentTeamId: row.opponentTeamId, gameId: game.gameId, tipoff: game.scheduledStart, now })?.length);
    if (!histories.length) throw new Error('NBA_ACQUISITION_PUBLIC_EVIDENCE_INCOMPLETE');
  }
}