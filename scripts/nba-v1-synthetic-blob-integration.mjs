import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { captureNBAV1Run } from './nba-v1-durable-capture.mjs';
import { processNBAV1Outcomes } from './nba-v1-outcome-processor.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const script = fileURLToPath(import.meta.url);
const marker = 'SYNTHETIC_TEST_ONLY_NOT_PROSPECTIVE_RESULTS';

export function requirePreviewOptIn(env) {
  const token = env.BLOB_READ_WRITE_TOKEN ?? '';
  const match = /^vercel_blob_rw_([A-Za-z0-9]+)_(\S+)$/.exec(token);
  if (env.NBA_V1_BLOB_SYNTHETIC_PROBE !== 'true' || env.VERCEL_ENV !== 'preview'
    || !match || !env.NBA_V1_BLOB_PREVIEW_STORE_ID || match[1] !== env.NBA_V1_BLOB_PREVIEW_STORE_ID) {
    throw new Error('NBA_V1_SYNTHETIC_PREVIEW_OPT_IN_REQUIRED');
  }
}

function safeEnvironment(env) {
  return { PATH: env.PATH ?? '', HOME: env.HOME ?? '', VERCEL_ENV: env.VERCEL_ENV,
    NBA_V1_BLOB_SYNTHETIC_PROBE: env.NBA_V1_BLOB_SYNTHETIC_PROBE, NBA_V1_BLOB_PREVIEW_STORE_ID: env.NBA_V1_BLOB_PREVIEW_STORE_ID,
    BLOB_READ_WRITE_TOKEN: env.BLOB_READ_WRITE_TOKEN };
}

async function syntheticCapture(root, now) {
  const executionDir = path.join(root, 'receipts');
  await mkdir(executionDir, { mode: 0o700 });
  const tipoff = new Date(now + 60000).toISOString();
  const observed = new Date(now - 3000).toISOString();
  const evaluated = new Date(now - 1000).toISOString();
  const prior = new Date(now - 86400000).toISOString();
  const eventId = 'a'.repeat(32);
  const game = { gameId: '401999001', eventId, home: 'Synthetic Home', away: 'Synthetic Away', scheduledStart: tipoff,
    providerStart: tipoff, path: `/v4/sports/basketball_nba/events/${eventId}/odds` };
  const unsigned = { synthetic: marker, games: [game] };
  const planSha256 = sha(JSON.stringify(unsigned));
  const planPath = path.join(root, 'plan.json');
  await writeFile(planPath, JSON.stringify({ ...unsigned, planSha256 }), { mode: 0o600 });
  const body = Buffer.from(JSON.stringify({ id: eventId, sport_key: 'basketball_nba', commence_time: tipoff,
    bookmakers: [{ title: 'Synthetic Book', markets: [{ key: 'player_points', last_update: observed,
      outcomes: [{ name: 'Over', description: 'Synthetic Player', point: 20, price: -110 }] }] }] }));
  await writeFile(path.join(executionDir, `${eventId}.provider-response.json`), JSON.stringify({ synthetic: marker,
    eventId, planSha256, httpStatus: 200, requestPath: game.path, observedAt: new Date(now - 2000).toISOString(),
    bodyBase64: body.toString('base64'), bodySha256: sha(body) }), { mode: 0o600 });
  const source = (url, value) => {
    const bytes = Buffer.from(JSON.stringify(value));
    return { url, observedAt: new Date(now - 2000).toISOString(), sha256: sha(bytes), bodyBase64: bytes.toString('base64') };
  };
  const sources = Buffer.from(JSON.stringify({ synthetic: marker, responses: [
    source('https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/10/gamelog', { names: ['points'],
      events: { prior: { gameDate: prior, gameResult: 'W' } },
      seasonTypes: [{ categories: [{ type: 'event', events: [{ eventId: 'prior', stats: ['20'] }] }] }] }),
    source('https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/10',
      { athlete: { id: '10', fullName: 'Synthetic Player', team: { id: '1' } } }),
    source('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/1/roster',
      { team: { id: '1' }, athletes: [{ id: '10', fullName: 'Synthetic Player' }] }),
    source(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${tipoff.slice(0, 10).replaceAll('-', '')}`,
      { events: [{ id: game.gameId, date: tipoff, status: { type: { state: 'pre', completed: false } },
        competitions: [{ competitors: [{ homeAway: 'home', team: { displayName: game.home } },
          { homeAway: 'away', team: { displayName: game.away } }] }] }] }),
  ] }));
  const sourcesPath = path.join(root, 'sources.json');
  await writeFile(sourcesPath, sources, { mode: 0o600 });
  const input = { targetGameId: game.gameId, playerId: 10, teamId: 1, market: 'points', line: 20, direction: 'over',
    americanOdds: -110, sportsbook: 'Synthetic Book', targetTipoff: tipoff, evaluatedAt: evaluated, quoteTimestamp: observed,
    observations: [{ log: { gameId: 'prior', date: prior, result: 'W', stats: { points: 20 } } }] };
  const candidate = { id: 'synthetic-only', gameId: game.gameId, eventId, playerId: 10, teamId: 1,
    playerName: 'Synthetic Player', team: game.home, market: 'points', line: 20, side: 'over', oddsAmerican: -110,
    book: 'Synthetic Book', nbaProjectionInput: input,
    nbaPrediction: { playerId: 10, market: 'points', evaluatedAt: evaluated, modelVersion: 'NBA_MODEL_V1',
      validationStatus: 'UNVALIDATED', eligibleForReview: true, probabilities: { over: 0.6 }, expectedValuePercent: 10 } };
  const records = gzipSync(Buffer.from(`${JSON.stringify({ type: 'header', synthetic: marker, planSha256,
    sourcesSha256: sha(sources), reviewEligibleCandidateIds: [candidate.id] })}\n${JSON.stringify({ type: 'candidate', candidate })}\n`));
  const recordsPath = path.join(root, 'records.gz');
  await writeFile(recordsPath, records, { mode: 0o600 });
  const captured = await captureNBAV1Run({ directory: path.join(root, 'capture'), planPath, executionDir, recordsPath,
    sourcesPath, recordsSha256: sha(records), sourcesSha256: sha(sources) });
  return { captured, game };
}

async function fileInput(directory, name, type) {
  const file = path.join(directory, name);
  const bytes = await readFile(file);
  return { type, name, size: (await stat(file)).size, sha256: sha(bytes), bytes: createReadStream(file) };
}

export async function restoreSyntheticCapture(archive, reference, destination, expected) {
  const manifest = await archive.loadManifest(reference);
  if (manifest.artifacts.length !== expected.length || expected.some(item => !manifest.artifacts.some(entry =>
    entry.name === item.name && entry.type === item.type && entry.sha256 === item.sha256 && entry.size === item.size))) {
    throw new Error('NBA_V1_SYNTHETIC_ARCHIVE_MISMATCH');
  }
  await mkdir(destination, { mode: 0o700 });
  for (const entry of manifest.artifacts) {
    const parts = [];
    for await (const part of archive.readArtifactUnverifiedUntilComplete(manifest, entry.name)) parts.push(part);
    const bytes = Buffer.concat(parts);
    if (bytes.length !== entry.size || sha(bytes) !== entry.sha256) throw new Error('NBA_V1_SYNTHETIC_ARCHIVE_MISMATCH');
    await writeFile(path.join(destination, entry.name), bytes, { flag: 'wx', mode: 0o600 });
  }
}

function finalFetcher(game) {
  return async url => {
    const expected = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${game.gameId}`;
    if (url !== expected) throw new Error('NBA_V1_SYNTHETIC_UNEXPECTED_REQUEST');
    const response = new Response(JSON.stringify({ synthetic: marker, header: { id: game.gameId, competitions: [{ id: game.gameId,
      date: game.scheduledStart, status: { type: { completed: true, state: 'post', name: 'STATUS_FINAL' } }, competitors: [
        { homeAway: 'home', team: { id: '1', displayName: game.home } },
        { homeAway: 'away', team: { id: '2', displayName: game.away } }] }] },
    boxscore: { players: [{ team: { id: '1', displayName: game.home }, statistics: [{ labels: ['MIN', 'PTS'], athletes: [
      { athlete: { id: '10', displayName: 'Synthetic Player' }, didNotPlay: false, stats: ['30', '21'] }] }] }] } }));
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
}

export async function runSyntheticIntegration({ archive, restore, tempBase = tmpdir() }) {
  const root = await mkdtemp(path.join(await realpath(tempBase), 'nba-v1-synthetic-'));
  const OriginalDate = globalThis.Date;
  try {
    const now = OriginalDate.now();
    const { captured, game } = await syntheticCapture(root, now);
    const captureManifest = JSON.parse(await readFile(path.join(captured.directory, 'manifest.json'), 'utf8'));
    const types = name => name === 'plan.json' ? 'plan' : name === 'records.jsonl.gz' ? 'records'
      : name === 'public-sources.json' ? 'sources' : name === 'manifest.json' ? 'report' : 'receipts';
    const inputs = await Promise.all(['manifest.json', ...captureManifest.files.map(file => file.name)]
      .map(name => fileInput(captured.directory, name, types(name))));
    const expected = inputs.map(({ name, type, sha256, size }) => ({ name, type, sha256, size }));
    const saved = await archive.save(inputs);
    const restored = path.join(root, 'restored');
    await restore(saved.sha256, restored, expected);
    globalThis.Date = class extends OriginalDate {
      constructor(...args) { super(...(args.length ? args : [now + 120000])); }
      static now() { return now + 120000; }
    };
    const outcomeDirectory = path.join(root, 'outcomes');
    const result = await processNBAV1Outcomes({ runDirectory: restored, outcomeDirectory, fetcher: finalFetcher(game) });
    globalThis.Date = OriginalDate;
    if (result.status !== 'CREATED' || result.report.considered !== 1 || result.report.prospective !== 1
      || result.report.reviewEligible !== 1 || result.report.graded !== 1 || result.report.wins !== 1) {
      throw new Error('NBA_V1_SYNTHETIC_GRADING_FAILED');
    }
    const reportPath = path.join(root, 'synthetic-report.json');
    await writeFile(reportPath, JSON.stringify({ synthetic: marker, captureArchiveSha256: saved.sha256,
      revisionSha256: result.revisionSha256, report: result.report }), { mode: 0o600 });
    const outputInputs = [await fileInput(outcomeDirectory, '0000000000000000.json', 'outcome'),
      await fileInput(root, 'synthetic-report.json', 'report')];
    if (outputInputs[0].sha256 !== result.revisionSha256) throw new Error('NBA_V1_SYNTHETIC_REVISION_MISMATCH');
    const output = await archive.save(outputInputs);
    const outputManifest = await archive.loadManifest(output.sha256);
    for (const item of outputInputs) {
      const entry = outputManifest.artifacts.find(artifact => artifact.name === item.name);
      if (!entry || entry.sha256 !== item.sha256 || entry.size !== item.size) throw new Error('NBA_V1_SYNTHETIC_ARCHIVE_MISMATCH');
      for await (const unused of archive.readArtifactUnverifiedUntilComplete(outputManifest, item.name)) void unused;
    }
    return { synthetic: true, captureArchiveSha256: saved.sha256, resultArchiveSha256: output.sha256, report: result.report };
  } finally {
    globalThis.Date = OriginalDate;
    await rm(root, { recursive: true, force: true });
  }
}

export function restoreInChild(reference, destination, expected, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = fork(script, ['--restore-child'], { env: safeEnvironment(env), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child.once('error', () => reject(new Error('NBA_V1_SYNTHETIC_RESTORE_FAILED')));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('NBA_V1_SYNTHETIC_RESTORE_FAILED')));
    child.send({ reference, destination, expected });
  });
}

async function main() {
  requirePreviewOptIn(process.env);
  const env = safeEnvironment(process.env);
  for (const key of Object.keys(process.env)) if (!Object.hasOwn(env, key)) delete process.env[key];
  const { createNBAV1PrivateStreamingArchive } = await import('../lib/nba/prediction/v1PrivateArchive.mjs');
  const archive = createNBAV1PrivateStreamingArchive();
  if (process.argv[2] === '--restore-child' && process.send) {
    const input = await new Promise(resolve => process.once('message', resolve));
    await restoreSyntheticCapture(archive, input.reference, input.destination, input.expected);
    process.disconnect();
  } else {
    if (process.argv.length !== 2) throw new Error('NBA_V1_SYNTHETIC_ARGUMENT_INVALID');
    await runSyntheticIntegration({ archive, restore: (reference, destination, expected) => restoreInChild(reference, destination, expected, env) });
    console.log('SYNTHETIC ONLY: private archive round trip and fixture grading passed; not prospective results.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === script) {
  main().catch(() => { console.error('SYNTHETIC ONLY: probe failed.'); process.exitCode = 1; });
}