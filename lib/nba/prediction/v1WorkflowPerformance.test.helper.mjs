import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { Socket } from 'node:net';

export const sha256 = value => createHash('sha256').update(value).digest('hex');

export function createMeasurements() {
  const operations = [];
  const origin = performance.now();
  async function measure(name, operation, details = {}) {
    const started = performance.now();
    let outcome = 'ok';
    try { return await operation(); }
    catch (error) { outcome = 'error'; throw error; }
    finally { operations.push({ name, startMs: started - origin, durationMs: performance.now() - started, outcome, ...details }); }
  }
  function measureSync(name, operation, details = {}) {
    const started = performance.now();
    let outcome = 'ok';
    try { return operation(); }
    catch (error) { outcome = 'error'; throw error; }
    finally { operations.push({ name, startMs: started - origin, durationMs: performance.now() - started, outcome, ...details }); }
  }
  function summary() {
    const groups = new Map();
    for (const entry of operations) {
      const group = groups.get(entry.name) ?? { name: entry.name, count: 0, errors: 0, totalMs: 0, maxMs: 0 };
      group.count++;
      group.errors += Number(entry.outcome === 'error');
      group.totalMs += entry.durationMs;
      group.maxMs = Math.max(group.maxMs, entry.durationMs);
      groups.set(entry.name, group);
    }
    return [...groups.values()].sort((first, second) => second.totalMs - first.totalMs);
  }
  return { measure, measureSync, operations, summary };
}

export function diagnosticTimings(events) {
  const starts = new Map();
  const stages = [];
  for (const event of events) {
    if (event.state === 'unknown') starts.set(event.attemptId, event);
    else {
      const start = starts.get(event.attemptId);
      stages.push({ stage: event.stage, state: event.state, productionDurationMs: event.durationMs,
        observedDurationMs: start ? event.monotonicMs - start.monotonicMs : null });
      starts.delete(event.attemptId);
    }
  }
  return { stages, incomplete: [...starts.values()].map(event => event.stage) };
}

export function blockTCP() {
  const original = Socket.prototype.connect;
  const attempts = [];
  Socket.prototype.connect = function (...args) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (options && typeof options === 'object' && typeof options.path === 'string') return original.apply(this, args);
    attempts.push('TCP_BLOCKED');
    throw new Error('WORKFLOW_TEST_TCP_FORBIDDEN');
  };
  return { attempts, restore: () => { Socket.prototype.connect = original; } };
}

export function privateResults() {
  return mkdtempSync('/private/tmp/deepside-v1-workflow-performance-');
}

export function preserveResult(directory, name, value) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const path = join(directory, name);
  writeFileSync(path, bytes, { mode: 0o600 });
  const hash = sha256(bytes);
  writeFileSync(`${path}.sha256`, `${hash}  ${name}\n`, { mode: 0o600 });
  return { path, sha256: hash, bytes: bytes.length };
}

export function diskTransport(directory, measurements) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const paths = new Map();
  const counts = new Map();
  async function write(key, input) {
    return measurements.measure('storage.archive.write', async () => {
      const chunks = [];
      if (input instanceof Uint8Array) chunks.push(Buffer.from(input));
      else for await (const chunk of input) chunks.push(Buffer.from(chunk));
      const bytes = Buffer.concat(chunks);
      const path = join(directory, sha256(key));
      writeFileSync(path, bytes, { mode: 0o600 });
      paths.set(key, path);
      return true;
    });
  }
  async function read(key) {
    return measurements.measure('storage.archive.read', async () => {
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const path = paths.get(key);
      return path ? readFileSync(path) : null;
    });
  }
  return { write, read, paths, counts };
}

export async function isolatedRedis(binaryDirectory, directory, measurements) {
  const environment = { PATH: '/usr/bin:/bin', LC_ALL: 'C', NODE_ENV: 'test' };
  const socket = join(directory, 'redis.sock');
  let server;
  let connection;
  let buffer = Buffer.alloc(0);
  const pending = [];
  function parse(offset = 0) {
    const end = buffer.indexOf('\r\n', offset);
    if (end === -1) return null;
    const type = buffer[offset];
    const header = buffer.toString('utf8', offset + 1, end);
    const next = end + 2;
    if (type === 43) return { value: header, next };
    if (type === 45) return { value: new Error(header), next };
    if (type === 58) return { value: Number(header), next };
    if (type === 36) {
      const length = Number(header);
      if (length === -1) return { value: null, next };
      if (!Number.isSafeInteger(length) || length < 0 || length > 64 * 1024 * 1024) throw new Error('REDIS_RESPONSE_INVALID');
      if (buffer.length < next + length + 2) return null;
      if (buffer.toString('ascii', next + length, next + length + 2) !== '\r\n') throw new Error('REDIS_RESPONSE_INVALID');
      return { value: buffer.toString('utf8', next, next + length), next: next + length + 2 };
    }
    if (type === 42) {
      const length = Number(header);
      if (length === -1) return { value: null, next };
      if (!Number.isSafeInteger(length) || length < 0 || length > 1_000_000) throw new Error('REDIS_RESPONSE_INVALID');
      const value = [];
      let position = next;
      for (let index = 0; index < length; index++) {
        const item = parse(position);
        if (!item) return null;
        value.push(item.value);
        position = item.next;
      }
      return { value, next: position };
    }
    throw new Error('REDIS_RESPONSE_INVALID');
  }
  function failPending(error) {
    for (const request of pending.splice(0)) {
      clearTimeout(request.timer);
      request.reject(error);
    }
  }
  async function connect() {
    const client = new Socket();
    await new Promise((resolve, reject) => {
      client.once('error', reject);
      client.connect({ path: socket }, () => {
        client.removeListener('error', reject);
        resolve();
      });
    });
    connection = client;
    client.on('data', chunk => {
      if (connection !== client) return;
      try {
        buffer = Buffer.concat([buffer, chunk]);
        if (buffer.length > 64 * 1024 * 1024) throw new Error('REDIS_RESPONSE_TOO_LARGE');
        for (;;) {
          const response = parse();
          if (!response) break;
          const request = pending.shift();
          if (!request) throw new Error('REDIS_UNEXPECTED_RESPONSE');
          buffer = buffer.subarray(response.next);
          clearTimeout(request.timer);
          if (response.value instanceof Error) request.reject(response.value);
          else request.resolve(response.value);
        }
      } catch (error) { client.destroy(error); }
    });
    client.on('error', error => { if (connection === client) failPending(error); });
    client.on('close', () => { if (connection === client) failPending(new Error('REDIS_CONNECTION_CLOSED')); });
  }
  async function command(...args) {
    return measurements.measure(`redis.${args[0].toLowerCase()}`, async () => {
      if (!connection || connection.destroyed) throw new Error('REDIS_CONNECTION_CLOSED');
      const parts = args.map(value => Buffer.from(String(value)));
      const request = Buffer.concat([Buffer.from(`*${parts.length}\r\n`), ...parts.flatMap(part =>
        [Buffer.from(`$${part.length}\r\n`), part, Buffer.from('\r\n')])]);
      const client = connection;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => client.destroy(new Error('REDIS_COMMAND_TIMEOUT')), 10000);
        pending.push({ resolve, reject, timer });
        client.write(request);
      });
    });
  }
  async function start() {
    await measurements.measure('redis.start', () => new Promise((resolve, reject) => {
      server = spawn(join(binaryDirectory, 'redis-server'), ['--port', '0', '--unixsocket', socket,
        '--unixsocketperm', '700', '--save', '', '--appendonly', 'yes', '--appendfsync', 'always', '--dir', directory],
      { env: environment });
      const timer = setTimeout(() => { server.kill('SIGKILL'); reject(new Error('REDIS_START_TIMEOUT')); }, 10000);
      server.once('error', error => { clearTimeout(timer); reject(error); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error(`REDIS_EXIT_BEFORE_READY:${code}`)); });
      server.stdout.on('data', bytes => {
        if (String(bytes).toLowerCase().includes('ready to accept connections')) { clearTimeout(timer); resolve(); }
      });
      server.stderr.on('data', () => {});
    }));
    buffer = Buffer.alloc(0);
    await connect();
  }
  async function stop(signal = 'SIGTERM') {
    await measurements.measure('redis.stop', async () => {
      if (!server || server.exitCode !== null || server.signalCode !== null) return;
      const exited = new Promise(resolve => server.once('exit', resolve));
      connection?.destroy();
      connection = undefined;
      failPending(new Error('REDIS_CONNECTION_CLOSED'));
      server.kill(signal);
      await exited;
    });
  }
  await start();
  return { command, start, stop, socket };
}