import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { register } from 'node:module';

const endpointHash = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const prefix = 'preview:deepside-nba-research-v1:';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function readKeychain(service) {
  return execFileSync('/usr/bin/security', ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).replace(/\r?\n$/, '');
}

async function main() {
  if (process.argv.length !== 3 || process.argv[2] !== '--isolated-zero-credit') throw new Error('EXPLICIT_TEST_FLAG_REQUIRED');
  const raw = readKeychain('deepside-preview-ledger-url');
  const wrapped = raw.length > 2 && ['"', "'"].includes(raw[0]) && raw.at(-1) === raw[0];
  const url = new URL(wrapped ? raw.slice(1, -1) : raw);
  const token = readKeychain('deepside-preview-ledger-token');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/?$/.test(url.pathname)
    || digest(Buffer.from(url.origin)) !== endpointHash || !token || /[\s"']/.test(token)
    || /^\[(SENSITIVE|REDACTED)\]$/i.test(token)) throw new Error('PREVIEW_REDIS_AUTHORITY_INVALID');
  const network = globalThis.fetch;
  let blockedRequests = 0;
  globalThis.fetch = async (input, init) => {
    if (String(input) !== url.origin) { blockedRequests++; throw new Error('NON_REDIS_NETWORK_FORBIDDEN'); }
    return network(input, init);
  };
  register('./nba-v1-forward-loader.mjs', import.meta.url);
  const { V1RunLease, v1RunLeaseKey } = await import('../lib/nba/prediction/v1RunLease.ts');
  const { V1CaptureCheckpoint } = await import('../lib/nba/prediction/v1CaptureCheckpoint.ts');
  const { V1HostedRegistry } = await import('../lib/nba/prediction/v1HostedRegistry.ts');
  const { V1DurableStreamingPublication } = await import('../lib/nba/prediction/v1DurablePublication.ts');
  const { V1HostedStreamingCoordinator } = await import('../lib/nba/prediction/v1HostedStreamingCoordinator.ts');
  const { createNBAV1PrivateStreamingArchive } = await import('../lib/nba/prediction/v1PrivateArchive.mjs');
  const runId = randomUUID();
  const captureKey = `nba:prediction:v1:capture-checkpoint:run:${runId}`;
  const completedKey = `nba:prediction:v1:completed-checkpoint:run:${runId}`;
  const keys = [v1RunLeaseKey(runId), captureKey, `${captureKey}:candidate`, completedKey, `${completedKey}:candidate`,
    `nba:prediction:v1:hosted-registry:run:${runId}`, `nba:prediction:v1:durable-publication:run:${runId}`];
  const allowed = new Set(keys);
  async function command(command) {
    const response = await fetch(url.origin, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(command) });
    if (!response.ok) throw new Error(`REDIS_HTTP_${response.status}`);
    const result = await response.json();
    if (result.error) throw new Error(/CROSSSLOT/i.test(result.error) ? 'REDIS_CROSSSLOT' : 'REDIS_COMMAND_FAILED');
    return result.result;
  }
  const redis = { execute: async (script, names, args) => {
    if (!names.length || names.some(name => !allowed.has(name))) throw new Error('TEST_SCOPE_INVALID');
    return command(['EVAL', script, names.length, ...names.map(name => prefix + name), ...args.map(String)]);
  } };
  for (const name of keys) if (await command(['EXISTS', prefix + name]) !== 0) throw new Error('TEST_SCOPE_COLLISION');
  let releaseFinder;
  let cleanupVerified = false;
  let failure;
  let result;
  try {
    const objects = new Map();
    const archive = createNBAV1PrivateStreamingArchive({
      write: async (name, input) => {
        if (objects.has(name)) throw new Error('OBJECT_EXISTS');
        const chunks = [];
        if (input instanceof Uint8Array) chunks.push(Buffer.from(input));
        else for await (const chunk of input) chunks.push(Buffer.from(chunk));
        objects.set(name, Buffer.concat(chunks));
      },
      read: async name => {
        const bytes = objects.get(name);
        return bytes ? { statusCode: 200, stream: new Blob([Uint8Array.from(bytes)]).stream() } : null;
      },
    });
    const captureBytes = Buffer.from('synthetic capture; no sportsbook data');
    const finderBytes = Buffer.from(JSON.stringify({ classification: 'RESEARCH_ONLY', validation: 'UNVALIDATED', result: {
      nbaCandidates: [{ id: 'synthetic-only', nbaPrediction: { modelVersion: 'NBA_MODEL_V1',
        probabilities: { over: 0.5, under: 0.5, push: 0 }, expectedValuePercent: 0 } }] } }));
    const artifact = (type, name, bytes) => ({ type, name, size: bytes.length, sha256: digest(bytes),
      bytes: async function* () { yield bytes; } });
    const lease = new V1RunLease(redis);
    const captureCheckpoint = new V1CaptureCheckpoint(redis);
    const completedCheckpoint = new V1CaptureCheckpoint(redis, 'completed');
    const registry = new V1HostedRegistry(redis);
    const deadline = Date.now() + 120000;
    const publication = new V1DurableStreamingPublication({ redis, archive, approveArtifacts: async () => ({ candidateName: 'finder.json',
      quoteExpiresAtMs: deadline, scheduledTipoffMs: deadline, pregameCutoffMs: deadline - 1 }) });
    let started;
    const finderStarted = new Promise(resolve => { started = resolve; });
    const paused = new Promise(resolve => { releaseFinder = resolve; });
    let finderCalls = 0;
    const worker = first => new V1HostedStreamingCoordinator({ archive, checkpoint: captureCheckpoint, completedCheckpoint, registry,
      capture: async () => ({ value: 'synthetic', artifacts: [artifact('plan', 'plan.json', captureBytes)] }),
      reconstructCapture: async () => ({ evidence: {}, capture: 'synthetic' }),
      reconstructFinder: async () => 'synthetic',
      finder: async () => { finderCalls++; if (first) { started(); await paused; } return { value: 'synthetic',
        artifacts: [artifact('records', 'finder.json', finderBytes)] }; },
      fresh: async () => true,
      publish: async ({ runId: id, manifestHash, lease: ownership }) => { await publication.publish(id, manifestHash, ownership); },
    });
    const first = await lease.acquire(runId, 120000);
    assert.ok(first);
    const firstWorker = worker(true);
    const firstResult = firstWorker.prepareCapture(runId, {}, first);
    await Promise.race([finderStarted, firstResult.then(() => { throw new Error('INITIAL_PREPARATION_FAILED'); })]);
    assert.equal(await lease.acquire(runId, 120000), null);
    assert.equal(await lease.renew(runId, first, 120000), true);
    assert.equal(await lease.release(runId, first), true);
    const second = await lease.acquire(runId, 120000);
    assert.ok(second && second.epoch > first.epoch);
    const replacement = worker(false);
    const prepared = await replacement.resumeCapture(runId, second);
    assert.equal(prepared.status, 'PREPARED');
    const restarted = worker(false);
    const reused = await restarted.resumeCapture(runId, second);
    assert.equal(reused.status, 'PREPARED');
    assert.equal(reused.manifestHash, prepared.manifestHash);
    assert.equal(finderCalls, 2);
    const published = await restarted.publishPrepared(runId, reused.manifestHash, second);
    assert.equal(published.status, 'PUBLISHED');
    releaseFinder();
    const old = await firstResult;
    assert.equal(old.status, 'NO_PUBLISH');
    assert.equal(await lease.release(runId, first), false);
    assert.equal(await completedCheckpoint.read(runId), prepared.manifestHash);
    const firstRead = await publication.read(runId);
    const secondRead = await new V1DurableStreamingPublication({ redis, archive, approveArtifacts: async () => ({ candidateName: 'finder.json',
      quoteExpiresAtMs: deadline, scheduledTipoffMs: deadline, pregameCutoffMs: deadline - 1 }) }).read(runId);
    assert.equal(firstRead?.manifestHash, prepared.manifestHash);
    assert.equal(secondRead?.manifestHash, prepared.manifestHash);
    assert.equal(finderCalls, 2);
    assert.equal(blockedRequests, 0);
    assert.equal(await lease.release(runId, second), true);
    const expiring = await lease.acquire(runId, 120000);
    assert.ok(expiring);
    const expire = "local t=redis.call('TIME'); redis.call('HSET',KEYS[1],'expiresAt',string.format('%.0f',tonumber(t[1])*1000-1)); return 'EXPIRED'";
    assert.equal(await redis.execute(expire, [keys[0]], []), 'EXPIRED');
    assert.equal(await lease.renew(runId, expiring, 120000), false);
    const afterExpiry = await lease.acquire(runId, 120000);
    assert.ok(afterExpiry && afterExpiry.epoch > expiring.epoch);
    await assert.rejects(captureCheckpoint.register(runId, 'f'.repeat(64), expiring), /STALE_LEASE/);
    assert.equal(await lease.release(runId, afterExpiry), true);
    result = { status: 'VERIFIED', synthetic: true, runId, endpointSHA256: endpointHash, namespace: prefix,
      concurrentLeaseRejected: true, renewed: true, transferred: true, staleWorkerRejected: true,
      forcedExpiredStateRejected: true,
      capturedCheckpointRecovered: true, completedCheckpointRetained: true, completedCheckpointReused: true, repeatedPublicationRead: true,
      finderCalls, nonRedisRequests: blockedRequests, paidRequests: 0 };
  } catch (error) {
    failure = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'ISOLATED_RECOVERY_FAILED';
  } finally {
    releaseFinder?.();
    try {
      for (const name of keys) await command(['DEL', prefix + name]);
      cleanupVerified = true;
      for (const name of keys) if (await command(['EXISTS', prefix + name]) !== 0) cleanupVerified = false;
    } catch { cleanupVerified = false; }
  }
  if (failure || !cleanupVerified) throw new Error(failure ?? 'ISOLATED_CLEANUP_UNVERIFIED');
  console.log(JSON.stringify({ ...result, cleanupVerified }));
}

try { await main(); }
catch (error) {
  console.error(JSON.stringify({ status: 'BLOCKED', code: error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'ISOLATED_RECOVERY_FAILED' }));
  process.exitCode = 1;
}