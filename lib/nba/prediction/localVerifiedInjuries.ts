import { createHash } from 'node:crypto';
import https from 'node:https';
import { checkServerIdentity, rootCertificates } from 'node:tls';
import { easternTimestamp, extractOfficialPdf, parseOfficialItems } from '../intelligence/adapters/officialInjuries';
import { resolveIdentity } from '../intelligence/identity';
import type { IdentityEntry } from '../intelligence/types';
import { retryTimedOutRead } from '../../reliability/retry';
import { NBA_TEAM_ABBREVIATIONS as abbreviations } from '../teamAbbreviations.ts';

export type InjuryGame = {
  gameId: string;
  slateDate: string;
  startsAt: string;
  matchup: string;
  homeTeamId: number;
  awayTeamId: number;
  teams: { teamId: number; reportName: string }[];
};

export function officialInjuryMatchup(away: string, home: string): string | null {
  return abbreviations[away] && abbreviations[home] ? `${abbreviations[away]}@${abbreviations[home]}` : null;
}

function officialUrl(sourceUrl: string) {
  let url: URL;
  try { url = new URL(sourceUrl); } catch { throw new Error('INJURY_SOURCE_INVALID'); }
  const filename = url.pathname.match(/^\/referee\/injury\/Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/);
  if (url.protocol !== 'https:' || url.hostname !== 'ak-static.cms.nba.com' || url.port || url.username || url.password
    || url.search || url.hash || !filename) throw new Error('INJURY_SOURCE_INVALID');
  const hours = Number(filename[2]);
  const minutes = Number(filename[3]);
  if (hours < 1 || hours > 12 || minutes > 59) throw new Error('INJURY_SOURCE_INVALID');
  const filenameTime = easternTimestamp(filename[1], hours % 12 + (filename[4] === 'PM' ? 12 : 0), minutes);
  if (!filenameTime || url.href !== sourceUrl) throw new Error('INJURY_SOURCE_INVALID');
  return { url, filename, filenameTime };
}

function verifyParsedInjury(input: { parsed: ReturnType<typeof parseOfficialItems>; sourceUrl: string; sourceSha256: string;
  evaluatedAt: string; game: InjuryGame; identities: IdentityEntry[] }) {
  const { filename, filenameTime } = officialUrl(input.sourceUrl);
  const parsed = input.parsed;
  if (parsed.issues.length || !parsed.reportedAt || parsed.reportedAt !== filenameTime) throw new Error('INJURY_PDF_UNVERIFIABLE');
  const reportTime = Date.parse(parsed.reportedAt);
  const evaluatedAt = Date.parse(input.evaluatedAt);
  const startsAt = Date.parse(input.game.startsAt);
  if (!Number.isFinite(evaluatedAt) || !Number.isFinite(startsAt) || reportTime > evaluatedAt
    || evaluatedAt - reportTime >= 6 * 60 * 60 * 1000 || evaluatedAt >= startsAt
    || filename[1] !== input.game.slateDate) throw new Error('INJURY_PDF_STALE_OR_WRONG_DATE');
  if (input.game.teams.length !== 2 || new Set(input.game.teams.map(team => team.teamId)).size !== 2
    || new Set(input.game.teams.map(team => team.reportName)).size !== 2) throw new Error('INJURY_TEAM_IDENTITY_INVALID');
  const home = input.game.teams.find(team => team.teamId === input.game.homeTeamId);
  const away = input.game.teams.find(team => team.teamId === input.game.awayTeamId);
  if (!home || !away || home.teamId === away.teamId || !abbreviations[home.reportName] || !abbreviations[away.reportName]
    || input.game.matchup !== `${abbreviations[away.reportName]}@${abbreviations[home.reportName]}`) throw new Error('INJURY_TEAM_IDENTITY_INVALID');
  const rows = parsed.rows.filter(row => row.gameDate === input.game.slateDate && row.matchup === input.game.matchup);
  if (!rows.length) throw new Error('INJURY_GAME_MISMATCH');
  const statuses = new Map<number, { status: string; reason: string | null; teamId: number; page: number }>();
  const missingSubmissionTeams = new Set<number>();
  for (const row of rows) {
    const teams = input.game.teams.filter(team => team.reportName === row.teamName);
    if (teams.length !== 1) throw new Error('INJURY_TEAM_IDENTITY_INVALID');
    if (!row.playerName) { missingSubmissionTeams.add(teams[0].teamId); continue; }
    const identity = resolveIdentity(row.playerName, teams[0].teamId, input.game.startsAt, input.identities);
    if (identity.playerId === null || statuses.has(identity.playerId)) throw new Error('INJURY_PLAYER_IDENTITY_INVALID');
    statuses.set(identity.playerId, { status: row.status, reason: row.reason, teamId: teams[0].teamId, page: row.page });
  }
  return { sourceSha256: input.sourceSha256, sourceUrl: input.sourceUrl, reportTime: parsed.reportedAt, statuses, missingSubmissionTeams };
}

export async function verifyLocalInjuryPdf(input: {
  bytes: Uint8Array; expectedSha256: string; sourceUrl: string; evaluatedAt: string; game: InjuryGame; identities: IdentityEntry[];
}) {
  const hash = createHash('sha256').update(input.bytes).digest('hex');
  if (!/^[a-f0-9]{64}$/.test(input.expectedSha256) || hash !== input.expectedSha256) throw new Error('INJURY_PDF_HASH_INVALID');
  officialUrl(input.sourceUrl);
  const parsed = parseOfficialItems(await extractOfficialPdf(input.bytes));
  return { ...verifyParsedInjury({ ...input, parsed, sourceSha256: hash }), sourceOrigin: 'NOT_AUTHENTICATED_OFFLINE' as const };
}

export async function fetchAuthenticatedOfficialReport(sourceUrl: string) {
  const { url, filenameTime } = officialUrl(sourceUrl);
  const bytes = await retryTimedOutRead(() => new Promise<Buffer>((resolve, reject) => {
    const request = https.request({ protocol: 'https:', hostname: 'ak-static.cms.nba.com', port: 443,
      path: url.pathname, method: 'GET', agent: false, ca: [...rootCertificates], rejectUnauthorized: true,
      checkServerIdentity, minVersion: 'TLSv1.2', headers: { accept: 'application/pdf', 'accept-encoding': 'identity' },
      signal: AbortSignal.timeout(15_000) }, response => {
      void (async () => {
        const socket = response.socket;
        if (!socket || !('encrypted' in socket) || !socket.encrypted || !('authorized' in socket) || !socket.authorized
          || response.statusCode !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
          response.destroy(); throw new Error('INJURY_FETCH_UNTRUSTED');
        }
        const length = response.headers['content-length'];
        if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > 5_000_000)) {
          response.destroy(); throw new Error('INJURY_FETCH_TOO_LARGE');
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          const buffer = Buffer.from(chunk);
          size += buffer.length;
          if (size > 5_000_000) { response.destroy(); throw new Error('INJURY_FETCH_TOO_LARGE'); }
          chunks.push(buffer);
        }
        if (!response.complete) throw new Error('INJURY_FETCH_INCOMPLETE');
        return Buffer.concat(chunks);
      })().then(resolve, reject);
    });
    request.once('error', reject);
    request.end();
  }));
  const observedAt = new Date().toISOString();
  const sourceSha256 = createHash('sha256').update(bytes).digest('hex');
  const parsed = parseOfficialItems(await extractOfficialPdf(bytes));
  if (parsed.issues.length || parsed.reportedAt !== filenameTime) throw new Error('INJURY_PDF_UNVERIFIABLE');
  return { observedAt, sourceSha256, sourceUrl, parsed, bytes };
}

export async function fetchAndVerifyOfficialInjuries(input: { sourceUrl: string; games: InjuryGame[]; identities: IdentityEntry[] }) {
  if (!input.games.length || new Set(input.games.map(game => game.gameId)).size !== input.games.length) throw new Error('INJURY_GAMES_INVALID');
  const { observedAt, sourceSha256, parsed } = await fetchAuthenticatedOfficialReport(input.sourceUrl);
  const evaluatedAt = new Date().toISOString();
  if (Date.parse(evaluatedAt) < Date.parse(observedAt)) throw new Error('INJURY_CLOCK_INVALID');
  const games = input.games.map(game => ({ gameId: game.gameId, ...verifyParsedInjury({ parsed, sourceSha256,
    sourceUrl: input.sourceUrl, evaluatedAt, game, identities: input.identities }) }));
  return { observedAt, evaluatedAt, sourceOrigin: 'AUTHENTICATED_HTTPS_AT_FETCH' as const, games };
}