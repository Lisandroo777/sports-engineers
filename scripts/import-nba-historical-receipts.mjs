import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const marker = 'HISTORICAL_RECEIPTS_ONLY_NO_PREDICTIONS';
const approved = Object.freeze({
  date: '2026-11-29',
  plan: '403e86c4ce23b99629811e9754d42fcaf07b1142f10472f529f5459fe17f3166',
  bytes: 'f7dbbc3f694a6914c14fa4872dec2aafed41c91605cb4310cb632ad362e646ab',
  scope: 'afe3bdf2d81dc54c152fb30a64a9086b21274ad80ce9ddac8fb4d427d9ca1176',
  receipts: Object.freeze({
    '077041bb6b66ea722682979bcf86f66e': '60448dce0ee81ad513fcd5f75c9a0feaff9a27f1548cb0e2b38c37dc1fbd7070',
    '26e59e2a8b2f6c27e65521cc6c575071': '752d9653187702bb92758fd7b24ea9e207ca87c6a7e8245e69bc7ac5480d1de7',
    '4bd283b56c39833be76560b01ffa13a4': 'dcaebaf12c190a7357c596b806e4315a2d856979a17109b6190aa779d45b21db',
    '5aeadcadff3284becae4c7279bd252ec': '1178266c79a4e400eeffbd924656313ecf033fa1fb23e2475e409fcf45ef0ae2',
    '7410d74e93358cbc8124db3fb9af2e53': 'e9e1dd5d9a0fdf0d6ca6688e700f1c098df4f38206740f0040058ce52e221e1e',
    '74d9e88c1fd92a4ac2080638ff6609f8': 'cdd953e0549b1f2e42d7dc0fe527e89046e61a206794dedabae2a1706923b1ae',
    '9e8c8437d6a8b9db51a082a9005f28a1': 'a6166984d27f5ecaae2ce0bf7f16da3ce793de2fccfa033a46df5776793599b7',
    'ebe57bacdd38a77e9b672e58528b0fce': 'eaac778067c8b2ce6aa0adf293f9518d5656cca444bc29f56cf5c9085365e13e',
    'f66a6f648547af78d03e6650d6d7ccc6': '74d4a309d382b7ae5b8e5f72f693d49863058a2843212d118df516168063a76b',
  }),
});
const digest = value => createHash('sha256').update(value).digest('hex');
const fail = () => { throw new Error('NBA_HISTORICAL_RECEIPTS_INVALID'); };
const team = name => name === 'LA Clippers' ? 'Los Angeles Clippers' : name;
const dateInNewYork = value => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) fail();
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
};

export function requireHistoricalPreview(env) {
  const match = /^vercel_blob_rw_([A-Za-z0-9]+)_(\S+)$/.exec(env.BLOB_READ_WRITE_TOKEN ?? '');
  if (env.NBA_HISTORICAL_RECEIPTS_IMPORT !== 'true' || env.VERCEL_ENV !== 'preview'
    || !match || !env.NBA_V1_BLOB_PREVIEW_STORE_ID || match[1] !== env.NBA_V1_BLOB_PREVIEW_STORE_ID) {
    throw new Error('NBA_HISTORICAL_PREVIEW_OPT_IN_REQUIRED');
  }
}

function parse(bytes) {
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return fail(); }
}

function input(type, name, bytes) {
  return { type, name, size: bytes.length, sha256: digest(bytes), bytes: (async function* () {
    for (let offset = 0; offset < bytes.length; offset += 64 * 1024) yield bytes.subarray(offset, offset + 64 * 1024);
  })() };
}

export async function prepareHistoricalReceipts(root, pins = approved) {
  let planBytes;
  try { planBytes = await readFile(path.join(root, 'plan.json')); } catch { throw new Error('NBA_HISTORICAL_PLAN_UNAVAILABLE'); }
  const plan = parse(planBytes);
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) fail();
  const { planSha256, ...unsigned } = plan;
  const scope = plan.approvalScope;
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) fail();
  const { scopeSha256, ...unsignedScope } = scope;
  if (digest(planBytes) !== pins.bytes || planSha256 !== pins.plan || digest(JSON.stringify(unsigned)) !== pins.plan
    || scopeSha256 !== pins.scope || digest(JSON.stringify(unsignedScope)) !== pins.scope
    || plan.version !== 1 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.slateDate !== pins.date
    || scope.slateDate !== pins.date || plan.maximumRequests !== 9 || scope.requestCount !== 9
    || !Array.isArray(plan.games) || plan.games.length !== 9 || !Array.isArray(scope.events) || scope.events.length !== 9) fail();
  const games = new Map();
  const gameIds = new Set();
  for (const game of plan.games) {
    if (!game || !/^[a-f0-9]{32}$/.test(game.eventId ?? '') || typeof game.gameId !== 'string' || !game.gameId
      || games.has(game.eventId) || gameIds.has(game.gameId)
      || game.path !== `/v4/sports/basketball_nba/events/${game.eventId}/odds`
      || typeof game.home !== 'string' || !game.home || typeof game.away !== 'string' || !game.away
      || dateInNewYork(game.scheduledStart) !== pins.date || dateInNewYork(game.providerStart) !== pins.date) fail();
    games.set(game.eventId, game);
    gameIds.add(game.gameId);
  }
  const scopeIds = new Set();
  for (const event of scope.events) {
    const game = games.get(event?.eventId);
    if (!game || scopeIds.has(event.eventId) || ['gameId', 'home', 'away', 'scheduledStart', 'providerStart']
      .some(key => event[key] !== game[key])) fail();
    scopeIds.add(event.eventId);
  }
  const directory = path.join(root, 'receipts');
  let names;
  try { names = (await readdir(directory)).filter(name => name.endsWith('.provider-response.json')).sort(); } catch { fail(); }
  const expected = [...games.keys()].map(id => `${id}.provider-response.json`).sort();
  if (names.length !== 9 || names.some((name, index) => name !== expected[index])) fail();
  const artifacts = [input('plan', 'plan.json', planBytes)];
  for (const name of names) {
    let bytes;
    try { bytes = await readFile(path.join(directory, name)); } catch { fail(); }
    const receipt = parse(bytes);
    const eventId = name.slice(0, 32);
    const game = games.get(eventId);
    if (digest(bytes) !== pins.receipts?.[eventId] || !receipt || receipt.version !== 1 || receipt.planSha256 !== pins.plan || receipt.eventId !== eventId
      || receipt.requestPath !== game.path || receipt.httpStatus !== 200 || typeof receipt.bodyBase64 !== 'string'
      || !/^[a-f0-9]{64}$/.test(receipt.bodySha256 ?? '')) fail();
    const bodyBytes = Buffer.from(receipt.bodyBase64, 'base64');
    if (bodyBytes.toString('base64') !== receipt.bodyBase64 || digest(bodyBytes) !== receipt.bodySha256) fail();
    const body = parse(bodyBytes);
    if (!body || body.id !== eventId || body.sport_key !== 'basketball_nba'
      || body.commence_time !== game.providerStart || team(body.home_team) !== team(game.home)
      || team(body.away_team) !== team(game.away)) fail();
    artifacts.push(input('receipts', name, bytes));
  }
  artifacts.push(input('report', 'historical-marker.json', Buffer.from(JSON.stringify({ classification: marker }))));
  return artifacts;
}

export async function importHistoricalReceipts({ root, archive, pins = approved }) {
  const artifacts = await prepareHistoricalReceipts(root, pins);
  const expected = artifacts.map(({ type, name, size, sha256 }) => ({ type, name, size, sha256 }));
  const saved = await archive.save(artifacts);
  const manifest = await archive.loadManifest(saved.sha256);
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length !== expected.length) fail();
  for (const item of expected) {
    const matches = manifest.artifacts.filter(entry => entry.name === item.name);
    if (matches.length !== 1 || ['type', 'size', 'sha256'].some(key => matches[0][key] !== item[key])) fail();
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of archive.readArtifactUnverifiedUntilComplete(manifest, item.name)) {
      size += chunk.length;
      hash.update(chunk);
    }
    if (size !== item.size || hash.digest('hex') !== item.sha256) fail();
  }
  return { classification: marker, archiveSha256: saved.sha256, verifiedArtifacts: expected.length };
}

async function main() {
  if (process.argv.length !== 2) throw new Error('NBA_HISTORICAL_ARGUMENT_INVALID');
  requireHistoricalPreview(process.env);
  for (const key of Object.keys(process.env)) {
    if (!['HOME', 'PATH', 'VERCEL_ENV', 'NBA_HISTORICAL_RECEIPTS_IMPORT', 'NBA_V1_BLOB_PREVIEW_STORE_ID', 'BLOB_READ_WRITE_TOKEN'].includes(key)) delete process.env[key];
  }
  const root = path.join(homedir(), '.deepside', 'nba-research-archive', '2026-11-29-afe3bdf2');
  const { createNBAV1PrivateStreamingArchive } = await import('../lib/nba/prediction/v1PrivateArchive.mjs');
  const archive = createNBAV1PrivateStreamingArchive();
  const result = await importHistoricalReceipts({ root, archive });
  console.log(JSON.stringify(result));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message === 'NBA_HISTORICAL_PLAN_UNAVAILABLE' ? error.message : 'NBA_HISTORICAL_IMPORT_FAILED');
    process.exitCode = 1;
  });
}