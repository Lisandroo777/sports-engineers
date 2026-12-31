import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { verifyReceipt } from './replay-fc5b06e0-historical.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const site = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/';
const web = 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/';
export function allowedPublicPilotURL(url) {
  return typeof url === 'string' && ((url.startsWith(site) && /^(scoreboard\?dates=20261203|teams\/\d+\/roster|summary\?event=\d+)$/.test(url.slice(site.length)))
    || (url.startsWith(web) && /^athletes\/\d+(\/gamelog)?$/.test(url.slice(web.length))));
}
async function main() {
const { data } = verifyReceipt(readFileSync('/private/tmp/deepside-nba-pilot-fc5b06e0-dc7a-41ce-b824-98891085ea61-original-receipt.json'));
const records = [];
async function capture(url) {
  if (!allowedPublicPilotURL(url)) throw new Error('PUBLIC_URL_DENIED');
  const startedAt = new Date().toISOString();
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } });
  if (!response.ok) throw new Error('PUBLIC_SOURCE_UNAVAILABLE');
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    size += part.length;
    if (size > 5_000_000) throw new Error('PUBLIC_SOURCE_TOO_LARGE');
    parts.push(Buffer.from(part));
  }
  const bytes = Buffer.concat(parts);
  const parsed = JSON.parse(bytes);
  records.push({ url, startedAt, observedAt: new Date().toISOString(), sha256: sha(bytes), bodyBase64: bytes.toString('base64') });
  return parsed;
}
try {
  const scoreboard = await capture(`${site}scoreboard?dates=20261203`);
  const games = (scoreboard.events ?? []).filter(game => {
    const competitors = game.competitions?.[0]?.competitors ?? [];
    return competitors.some(team => team.team?.displayName === data.home_team)
      && competitors.some(team => team.team?.displayName === data.away_team)
      && Math.abs(Date.parse(game.date) - Date.parse(data.commence_time)) <= 900000;
  });
  if (games.length !== 1) throw new Error('PUBLIC_GAME_IDENTITY_UNAVAILABLE');
  const game = games[0];
  const names = new Set(data.bookmakers.flatMap(book => book.markets.flatMap(market => market.outcomes.map(outcome => outcome.description?.toLowerCase()))));
  const ids = new Set();
  for (const competitor of game.competitions[0].competitors) {
    if (!/^\d+$/.test(competitor.team.id)) throw new Error('PUBLIC_TEAM_ID_INVALID');
    const roster = await capture(`${site}teams/${competitor.team.id}/roster`);
    for (const player of roster.athletes ?? []) {
      if (names.has((player.fullName ?? player.displayName ?? '').toLowerCase()) && /^\d+$/.test(player.id)) ids.add(player.id);
    }
  }
  for (const id of ids) {
    await capture(`${web}athletes/${id}`);
    await capture(`${web}athletes/${id}/gamelog`);
  }
  if (/^\d+$/.test(game.id)) await capture(`${site}summary?event=${game.id}`);
  const directory = mkdtempSync('/private/tmp/deepside-pilot-public-');
  const bytes = Buffer.from(JSON.stringify({ schema: 'deepside-pilot-public-evidence/1', gameId: game.id, records }));
  const output = `${directory}/sources.json`;
  writeFileSync(output, bytes, { mode: 0o600, flag: 'wx' });
  console.log(JSON.stringify({ status: 'PUBLIC_EVIDENCE_CAPTURED', output, sha256: sha(bytes), gameId: game.id,
    sources: records.length, players: ids.size, paidRequests: 0, hostedWrites: 0 }));
} catch (error) {
  console.error(JSON.stringify({ status: 'BLOCKED', code: /^[A-Z_]+$/.test(error.message) ? error.message : 'PUBLIC_CAPTURE_FAILED', paidRequests: 0, hostedWrites: 0 }));
  process.exitCode = 1;
}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();