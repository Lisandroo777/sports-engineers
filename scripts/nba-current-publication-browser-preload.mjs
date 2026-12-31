import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import https from 'node:https';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { Dispatcher, MockAgent, setGlobalDispatcher } from 'undici';
const fixture = JSON.parse(readFileSync(process.env.NBA_CURRENT_BROWSER_FIXTURE, 'utf8'));
let syntheticClockOffset = 0;
if (fixture.syntheticClockStart !== undefined) {
  const simulatedStart = Date.parse(fixture.syntheticClockStart);
  if (!Number.isFinite(simulatedStart) || !fixture.slateStart) throw new Error('ISOLATED_SYNTHETIC_CLOCK_INVALID');
  const NativeDate = Date;
  const wallNow = NativeDate.now.bind(NativeDate);
  const wallStart = Number(process.env.NBA_SYNTHETIC_CLOCK_WALL_START_MS);
  if (!Number.isSafeInteger(wallStart)) throw new Error('ISOLATED_SYNTHETIC_CLOCK_ANCHOR_INVALID');
  syntheticClockOffset = wallStart - simulatedStart;
  const currentTime = () => simulatedStart + wallNow() - wallStart;
  const SyntheticDate = new Proxy(NativeDate, {
    apply: () => new NativeDate(currentTime()).toString(),
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [currentTime()], newTarget),
  });
  Object.defineProperty(SyntheticDate, 'now', { value: currentTime });
  globalThis.Date = SyntheticDate;
}
const storageNamespace = fixture.storageNamespace ?? 'current-browser-test';
if (typeof storageNamespace !== 'string' || !/^[a-z][a-z0-9-]{7,63}$/.test(storageNamespace)) {
  throw new Error('ISOLATED_CURRENT_STORAGE_NAMESPACE_REQUIRED');
}
const previewPrefix = `preview:${storageNamespace}:`;
if (fixture.slateStart && resolve(fixture.slateStart.archiveDirectory) !== join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'archive')) {
  throw new Error('ISOLATED_CURRENT_ARCHIVE_DIRECTORY_REQUIRED');
}
const execute = promisify(execFile);
const paths = new Map(fixture.objects);
const publicSources = new Map(fixture.responses);
const digest = value => createHash('sha256').update(value).digest('hex');
function validBlobObject(key, bytes) {
  const expected = key.split('/').at(-1);
  if (digest(bytes) === expected) return true;
  const gzipPrefix = Buffer.from('NBA-V1-GZIP\0');
  if (bytes.subarray(0, gzipPrefix.length).equals(gzipPrefix)) {
    try { return digest(gunzipSync(bytes.subarray(gzipPrefix.length), { maxOutputLength: 64 * 1024 * 1024 })) === expected; }
    catch { return false; }
  }
  const chunkedPrefix = Buffer.from('NBA-V1-CHUNKS\0');
  if (!bytes.subarray(0, chunkedPrefix.length).equals(chunkedPrefix)) return false;
  try {
    const manifest = JSON.parse(bytes.subarray(chunkedPrefix.length).toString('utf8'));
    return manifest && typeof manifest === 'object' && !Array.isArray(manifest)
      && Object.keys(manifest).length === 4 && manifest.version === 1 && manifest.sha256 === expected
      && Number.isSafeInteger(manifest.size) && manifest.size > 0 && manifest.size <= 64 * 1024 * 1024
      && Array.isArray(manifest.chunks) && manifest.chunks.length > 1
      && manifest.chunks.every(chunk => chunk && typeof chunk === 'object' && !Array.isArray(chunk)
        && Object.keys(chunk).length === 2 && /^[a-f0-9]{64}$/.test(chunk.sha256)
        && Number.isSafeInteger(chunk.size) && chunk.size > 0 && chunk.size <= 8 * 1024 * 1024)
      && manifest.chunks.reduce((size, chunk) => size + chunk.size, 0) === manifest.size;
  } catch {
    return false;
  }
}
function publicSource(url) {
  const overridesPath = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-public-overrides.json');
  const overrides = fixture.slateStart && existsSync(overridesPath) ? JSON.parse(readFileSync(overridesPath, 'utf8')) : {};
  return overrides[url] ?? publicSources.get(url);
}
function objectPath(key) {
  return paths.get(key) ?? (fixture.slateStart ? join(fixture.slateStart.archiveDirectory, digest(key)) : null);
}
if (fixture.slateStart) {
  https.request = (options, ...args) => {
    const url = typeof options === 'string' || options instanceof URL ? String(options)
      : `https://${options.hostname}${options.path}`;
    const bytes = publicSources.has(url) ? publicSource(url) : undefined;
    if (!bytes) {
      if (fixture.syntheticClockStart) console.error('ISOLATED_CURRENT_HTTPS_SOURCE_MISSING', url);
      throw new Error('ISOLATED_CURRENT_HTTPS_SOURCE_FORBIDDEN');
    }
    const callback = args.at(-1);
    const request = new EventEmitter();
    request.end = () => callback(Object.assign(Readable.from([Buffer.from(bytes, 'base64')]), {
      statusCode: 200, complete: true, socket: { encrypted: true, authorized: true },
      headers: { 'content-type': url.endsWith('.pdf') ? 'application/pdf' : url.includes('/roster') ? 'application/json' : 'text/html',
        'content-length': String(Buffer.byteLength(bytes, 'base64')) },
    }));
    return request;
  };
  https.get = (...args) => {
    const request = https.request(...args);
    request.end();
    return request;
  };
  http.request = http.get = () => { throw new Error('ISOLATED_CURRENT_HTTP_SOURCE_FORBIDDEN'); };
  syncBuiltinESMExports();
}
const dispatcher = new MockAgent();
dispatcher.disableNetConnect();
dispatcher.get('https://localtest.private.blob.vercel-storage.com')
  .intercept({ method: 'GET', path: () => true })
  .reply(({ path }) => {
    const object = objectPath(new URL(path, 'https://localtest.private.blob.vercel-storage.com').pathname.slice(1));
    if (!object || !existsSync(object)) return { statusCode: 404, data: '' };
    const bytes = readFileSync(object);
    return { statusCode: 200, data: bytes, responseOptions: { headers: {
      'content-length': String(bytes.length), 'content-type': 'application/octet-stream',
    } } };
  }).persist();
async function saveBlob(path, body) {
  const key = new URL(path, 'https://isolated-current-blob.test').searchParams.get('pathname');
  if (!key || !/^nba-v1-preview\/objects\/[a-f0-9]{64}$/.test(key)) throw new Error('ISOLATED_CURRENT_BLOB_KEY_FORBIDDEN');
  const chunks = [];
  if (body instanceof Uint8Array) chunks.push(Buffer.from(body));
  else for await (const chunk of body) chunks.push(Buffer.from(chunk));
  const bytes = Buffer.concat(chunks);
  if (!validBlobObject(key, bytes)) throw new Error('ISOLATED_CURRENT_BLOB_HASH_INVALID');
  writeFileSync(objectPath(key), bytes, { mode: 0o600 });
  const blobUrl = `https://localtest.private.blob.vercel-storage.com/${key}`;
  return { url: blobUrl, downloadUrl: `${blobUrl}?download=1`, pathname: key,
    contentType: 'application/octet-stream', contentDisposition: 'inline' };
}
class IsolatedDispatcher extends Dispatcher {
  dispatch(options, handler) {
    if (fixture.slateStart && options.origin === 'https://isolated-current-blob.test' && options.method === 'PUT') {
      handler.onConnect(() => {});
      void saveBlob(options.path, options.body).then(result => {
        handler.onHeaders(200, [Buffer.from('content-type'), Buffer.from('application/json')], () => {}, 'OK');
        handler.onData(Buffer.from(JSON.stringify(result)));
        handler.onComplete([]);
      }, error => handler.onError(error));
      return true;
    }
    return dispatcher.dispatch(options, handler);
  }
}
setGlobalDispatcher(new IsolatedDispatcher());

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const method = (init.method || (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (url.origin === 'https://isolated-current-kv.test' && method === 'POST') {
    const command = JSON.parse(init.body);
    if (!Array.isArray(command) || !['EVAL', 'GET', 'SET', 'DEL'].includes(command[0])) {
      throw new Error('ISOLATED_CURRENT_REDIS_COMMAND_FORBIDDEN');
    }
    const firstKey = command[0] === 'EVAL' ? 3 : 1;
    const count = command[0] === 'EVAL' ? Number(command[2]) : command[0] === 'DEL' ? command.length - 1 : 1;
    if (fixture.syntheticClockStart && command[0] === 'EVAL'
      && command[1].includes('nba-v1-discovery-dispatch-claim')) {
      for (let index = firstKey + count; index < command.length; index += 1) {
        const timestamp = Number(command[index]);
        if (!Number.isSafeInteger(timestamp)) throw new Error('ISOLATED_SYNTHETIC_DISCOVERY_TIME_INVALID');
        command[index] = String(timestamp + syntheticClockOffset);
      }
    }
    if (fixture.syntheticClockStart && command[0] === 'EVAL'
      && command[1].startsWith('-- nba-v1-slate-execution-authorization\n')) {
      const expiryIndex = firstKey + count + 1;
      const expiry = Number(command[expiryIndex]);
      if (!Number.isSafeInteger(expiry)) throw new Error('ISOLATED_SYNTHETIC_SLATE_AUTHORIZATION_TIME_INVALID');
      command[expiryIndex] = String(expiry + syntheticClockOffset);
    }
    if (fixture.syntheticClockStart && command[0] === 'EVAL'
      && command[1].startsWith('-- nba-v1-acquisition-dispatch-claim\n')) {
      const expiryIndex = firstKey + count + 1;
      const expiry = Number(command[expiryIndex]);
      if (!Number.isSafeInteger(expiry)) throw new Error('ISOLATED_SYNTHETIC_ACQUISITION_TIME_INVALID');
      command[expiryIndex] = String(expiry + syntheticClockOffset);
    }
    for (let index = firstKey; index < firstKey + count; index++) {
      if (fixture.slateStart && typeof command[index] === 'string'
        && command[index].startsWith('deepside:odds:auto:v2:')) continue;
      if (typeof command[index] !== 'string' || !command[index].startsWith(previewPrefix)) {
        throw new Error('ISOLATED_CURRENT_REDIS_NAMESPACE_REQUIRED');
      }
      command[index] = command[index].slice(previewPrefix.length);
    }
    const scriptName = command[0] === 'EVAL' ? command[1].split('\n', 1)[0].slice(3) : String(command[0]);
    const trace = fixture.slateStart && process.env.NBA_SYNTHETIC_REDIS_TRACE === 'true'
      && (scriptName.includes('slate')
        || command.slice(firstKey, firstKey + count).some(key => String(key).includes('nba:operator')));
    const tracePath = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-redis-trace');
    const startedAt = Date.now();
    if (trace) appendFileSync(tracePath, `${JSON.stringify({ state: 'start', scriptName, at: startedAt })}\n`, { mode: 0o600 });
    let stdout;
    try {
      ({ stdout } = await execute(fixture.redisCli, ['-s', fixture.redisSocket, '--json', ...command.map(String)],
        { timeout: 10000, maxBuffer: 64 * 1024 * 1024, env: { PATH: '/usr/bin:/bin' } }));
    } catch (error) {
      if (trace) appendFileSync(tracePath, `${JSON.stringify({ state: 'error', scriptName, durationMs: Date.now() - startedAt })}\n`);
      throw error;
    }
    if (trace) appendFileSync(tracePath, `${JSON.stringify({ state: 'complete', scriptName, durationMs: Date.now() - startedAt })}\n`);
    if (fixture.slateStart?.checkpointReuse && process.env.DEEPSIDE_LOCAL_NBA_WORKER === 'true'
      && command[0] === 'EVAL' && command[1].includes('nba-v1-archived-batch:save')
      && ['CREATED', 'EXISTS'].includes(JSON.parse(stdout))) {
      const marker = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-interrupted-checkpoint.json');
      if (!existsSync(marker)) {
        const hash = command[firstKey + count];
        const object = objectPath(`nba-v1-preview/objects/${hash}`);
        const { decodeFinderArchive } = await import('../lib/nba/prediction/finderArchiveCodec.ts');
        const document = decodeFinderArchive(readFileSync(object));
        if (document.scope?.player === '__FINDER_PROGRESS_0__' && document.candidates?.length === 8) {
          let pause = false;
          try {
            writeFileSync(marker, JSON.stringify({ key: command[firstKey], scope: document.scope,
              gameId: document.gameId, eventId: document.eventId, savedAt: Date.now() }), { flag: 'wx', mode: 0o600 });
            pause = true;
          } catch (error) { if (error.code !== 'EEXIST') throw error; }
          // Leave the actual save durable but its acknowledgement pending until the harness kills this worker.
          if (pause) await new Promise(resolve => setTimeout(resolve, 180000));
        }
      }
    }
    if (fixture.slateStart?.expireEvidence && process.env.DEEPSIDE_LOCAL_NBA_WORKER === 'true'
      && command[0] === 'EVAL' && command[1].includes('nba-v1-archived-batch:save')) {
      const marker = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-evidence-expiry-delay');
      let delay = false;
      try { writeFileSync(marker, String(Date.now()), { flag: 'wx', mode: 0o600 }); delay = true; }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (delay) await new Promise(resolve => setTimeout(resolve, 305000));
    }
    if (process.env.NBA_SYNTHETIC_WORKER_TRACE === 'true' && command[0] === 'EVAL'
      && command[1].includes('nba-v1-archived-batch:read') && JSON.parse(stdout) !== 'NOT_FOUND') {
      appendFileSync(join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'worker-checkpoint-reads'),
        `${command[3]}\n`, { mode: 0o600 });
      if (fixture.slateStart?.checkpointReuse) {
        const dispatchFile = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-odds-dispatches');
        const dispatches = existsSync(dispatchFile) ? readFileSync(dispatchFile, 'utf8').trim().split('\n') : [];
        appendFileSync(join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'worker-checkpoint-read-details'),
          `${JSON.stringify({ key: command[3], at: Date.now(), dispatches })}\n`, { mode: 0o600 });
      }
    }
    if (command[0] === 'EVAL' && command[1].includes('nba-manual-diagnostic-append')) {
      const event = JSON.parse(command[4]);
      if (event.state === 'failed') console.error('ISOLATED_CURRENT_DIAGNOSTIC', event.stage, event.failureCode || 'UNCLASSIFIED');
    }
    return Response.json({ result: JSON.parse(stdout) });
  }
  if (method === 'GET' && url.origin === 'https://localtest.private.blob.vercel-storage.com') {
    const path = objectPath(url.pathname.slice(1));
    if (!path || !existsSync(path)) return new Response(null, { status: 404 });
    const bytes = readFileSync(path);
    return new Response(bytes, { headers: { 'content-length': String(bytes.length),
      'content-type': 'application/octet-stream' } });
  }
  if (fixture.slateStart && method === 'PUT' && url.origin === 'https://isolated-current-blob.test') {
    return Response.json(await saveBlob(url.pathname + url.search, init.body));
  }
  if (fixture.slateStart && method === 'GET' && url.origin === 'https://api.the-odds-api.com') {
    const { games, players, tipoff } = fixture.slateStart;
    const events = games.map(game => ({ id: game.eventId, sport_key: 'basketball_nba', home_team: game.home.name,
      away_team: game.away.name, commence_time: tipoff }));
    let response;
    if (url.pathname === '/v4/sports/basketball_nba/events') {
      response = Response.json(events, { headers: { 'x-requests-last': '0', 'x-requests-remaining': '20000' } });
    } else {
      const game = games.find(item => url.pathname === `/v4/sports/basketball_nba/events/${item.eventId}/odds`);
      if (!game) throw new Error('ISOLATED_CURRENT_ODDS_PATH_FORBIDDEN');
      const requested = url.searchParams.get('markets')?.split(',') ?? [];
      if (!requested.length || new Set(requested).size !== requested.length
        || requested.some(key => !fixture.slateStart.markets.includes(key))) throw new Error('ISOLATED_CURRENT_ODDS_SCOPE_FORBIDDEN');
      const dispatchFile = join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-odds-dispatches');
      const previous = existsSync(dispatchFile) ? readFileSync(dispatchFile, 'utf8').trim().split('\n') : [];
      const reacquired = previous.includes(game.eventId);
      appendFileSync(dispatchFile,
        `${game.eventId}\n`, { mode: 0o600 });
      const staleInitialQuoteEvents = fixture.slateStart.staleInitialQuoteEvents;
      const agedQuote = fixture.slateStart.refreshLifecycle && !reacquired
        && (!Array.isArray(staleInitialQuoteEvents) || staleInitialQuoteEvents.includes(game.eventId));
      const quoteAt = Date.now() - (agedQuote ? fixture.slateStart.initialQuoteAgeMs ?? 280000 : 0);
      if (fixture.slateStart.checkpointReuse) {
        appendFileSync(join(dirname(process.env.NBA_CURRENT_BROWSER_FIXTURE), 'synthetic-quote-times'),
          `${JSON.stringify({ eventId: game.eventId, quoteAt, reacquired })}\n`, { mode: 0o600 });
      }
      const price = fixture.slateStart.refreshLifecycle && reacquired ? -105 : -110;
      const outcomes = players.filter(player => player.team.id === game.home.id || player.team.id === game.away.id)
        .flatMap(player => ['Over', 'Under'].map(name => ({ name, description: player.fullName,
          point: player.number % 3 === 1 ? 10.5 : 20.5, price })));
      const markets = requested.map(key => ({ key, last_update: new Date(quoteAt).toISOString(),
        outcomes: key === 'h2h' ? [{ name: game.home.name, price }, { name: game.away.name, price }]
          : key === 'spreads' ? [{ name: game.home.name, point: -3.5, price }, { name: game.away.name, point: 3.5, price }]
            : key === 'totals' ? [{ name: 'Over', point: 210.5, price }, { name: 'Under', point: 210.5, price }]
              : key === 'team_totals' ? [game.home, game.away].flatMap(team => ['Over', 'Under'].map(name =>
                ({ name, description: team.name, point: 110.5, price }))) : outcomes }));
      const bookCount = fixture.slateStart.bookCount ?? 1;
      if (![1, 8].includes(bookCount)) throw new Error('ISOLATED_CURRENT_BOOK_COUNT_FORBIDDEN');
      response = Response.json({ ...events.find(event => event.id === game.eventId),
        bookmakers: Array.from({ length: bookCount }, (_, index) => ({
          key: bookCount === 1 ? 'synthetic-book' : `synthetic-book-${index}`,
          title: bookCount === 1 ? 'Synthetic Book' : `Synthetic Book ${index}`, markets,
        })) },
      { headers: { 'x-requests-last': String(requested.length * 2), 'x-requests-remaining': '20000' } });
    }
    Object.defineProperty(response, 'url', { value: url.toString() });
    return response;
  }
  if (method === 'GET' && publicSources.has(url.href)) {
    const response = new Response(Buffer.from(publicSource(url.href), 'base64'), {
      headers: { 'content-type': 'application/json' },
    });
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  }
  console.error('ISOLATED_CURRENT_NETWORK_BLOCKED', createHash('sha256').update(url.origin).digest('hex').slice(0, 12), method);
  throw new Error('ISOLATED_CURRENT_EXTERNAL_NETWORK_FORBIDDEN');
};
