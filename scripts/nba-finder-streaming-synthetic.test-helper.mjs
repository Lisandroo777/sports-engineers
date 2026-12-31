import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createNBAV1PrivateStreamingArchive } from '../lib/nba/prediction/v1PrivateArchive.mjs';
import { captureNBAV1Run } from './nba-v1-durable-capture.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export async function verifySyntheticFinderStreaming({ planPath, executionDirectory, finderDirectory, redisCommand }) {
  const hook = installLocalTypeScriptLoader();
  const workDirectory = mkdtempSync(path.join(finderDirectory, 'streaming-synthetic-'));
  const originalFetch = globalThis.fetch;
  let unexpectedRequests = 0;
  globalThis.fetch = async () => { unexpectedRequests += 1; throw new Error('SYNTHETIC_NETWORK_DENIED'); };
  try {
    const { V1HostedRegistry } = await import('../lib/nba/prediction/v1HostedRegistry.ts');
    const { V1HostedStreamingCoordinator } = await import('../lib/nba/prediction/v1HostedStreamingCoordinator.ts');
    const planBytes = readFileSync(planPath);
    const plan = JSON.parse(planBytes);
    const receipts = plan.games.map(game => ({ game, bytes: readFileSync(path.join(executionDirectory, `${game.eventId}.provider-response.json`)) }));
    const receiptTimes = receipts.map(({ bytes }) => Date.parse(JSON.parse(bytes).observedAt));
    assert.ok(receiptTimes.every(Number.isFinite));
    const descriptor = (type, name, bytes) => ({ type, name, size: bytes.length, sha256: digest(bytes),
      bytes: async function* () { yield bytes; } });
    const captureArtifacts = [
      descriptor('report', 'synthetic-classification.json', Buffer.from(JSON.stringify({ classification: 'SYNTHETIC_TEST_ONLY', prospective: false }))),
      descriptor('plan', 'plan.json', planBytes),
      ...receipts.map(({ game, bytes }) => descriptor('receipts', `${game.eventId}.provider-response.json`, bytes)),
    ];
    let finderResult;
    const runFinder = async () => {
      if (finderResult) return finderResult;
      const scripts = path.dirname(fileURLToPath(import.meta.url));
      const snapshotPath = path.join(workDirectory, 'snapshot.json');
      const resultPath = path.join(workDirectory, 'result.json');
      const result = spawnSync(process.execPath, ['--import', path.join(scripts, 'nba-finder-synthetic-client.test-helper.mjs'),
        path.join(scripts, 'run-nba-offline-finder.mjs'), path.dirname(planPath), executionDirectory, '', snapshotPath, resultPath],
      { encoding: 'utf8', env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', NBA_SYNTHETIC_FINDER_FIXTURE: '1' } });
      assert.equal(result.status, 0, result.stderr);
      const summary = JSON.parse(readFileSync(resultPath, 'utf8'));
      const sources = readFileSync(path.join(workDirectory, 'finder-public-sources.json'));
      const publicFixtures = readFileSync(path.join(workDirectory, 'finder-synthetic-public-fixtures.jsonl'));
      const fixtures = publicFixtures.toString('utf8').trim().split('\n').map(JSON.parse);
      assert.ok(fixtures.length > 0);
      assert.ok(fixtures.every(row => row.classification === 'SYNTHETIC_TEST_FIXTURE' && row.data));
      assert.ok(fixtures.some(row => row.endpoint.startsWith('site/')));
      assert.ok(fixtures.some(row => row.endpoint.startsWith('web/')));
      const records = readFileSync(path.join(workDirectory, 'finder-original-records.jsonl.gz'));
      const [header, ...rows] = gunzipSync(records).toString('utf8').trim().split('\n').map(JSON.parse);
      assert.equal(digest(records), summary.recordsSha256);
      assert.equal(digest(sources), summary.sourcesSha256);
      assert.equal(header.sourcesSha256, summary.sourcesSha256);
      assert.equal(rows.length, summary.candidates);
      assert.ok(summary.predictions > 0 && summary.probabilityCandidates > 0 && summary.evCandidates > 0);
      assert.ok(rows.length > 0);
      assert.ok(rows.some(({ candidate }) => candidate.nbaProjectionInput && candidate.nbaPrediction?.probabilities
        && Number.isFinite(candidate.nbaPrediction.expectedValuePercent)));
      assert.deepEqual(header.reviewEligibleCandidateIds,
        rows.filter(({ candidate }) => candidate.nbaPrediction?.eligibleForReview === true).map(({ candidate }) => candidate.id));
      const capture = await captureNBAV1Run({ directory: path.join(workDirectory, 'capture'), planPath, executionDir: executionDirectory,
        recordsPath: path.join(workDirectory, 'finder-original-records.jsonl.gz'),
        sourcesPath: path.join(workDirectory, 'finder-public-sources.json'),
        recordsSha256: summary.recordsSha256, sourcesSha256: summary.sourcesSha256 });
      assert.equal(capture.receipts, receipts.length);
      assert.deepEqual(readFileSync(path.join(capture.directory, 'records.jsonl.gz')), records);
      assert.deepEqual(readFileSync(path.join(capture.directory, 'public-sources.json')), sources);
      for (const { game, bytes } of receipts) {
        assert.deepEqual(readFileSync(path.join(capture.directory, `${game.eventId}.receipt.json`)), bytes);
      }
      const times = fixtures.map(row => Date.parse(row.observedAt));
      assert.ok(times.every(Number.isFinite));
      finderResult = { records, times, artifacts: [descriptor('sources', 'finder-synthetic-public-fixtures.jsonl', publicFixtures),
        descriptor('sources', 'finder-public-sources.json', sources), descriptor('records', 'finder-original-records.jsonl.gz', records)] };
      return finderResult;
    };
    const registry = new V1HostedRegistry({ execute: async (script, keys, args) =>
      redisCommand('EVAL', script, String(keys.length), ...keys, ...args.map(String)) });
    const setup = evaluationTime => {
      const objects = new Map();
      const published = new Map();
      const archive = createNBAV1PrivateStreamingArchive({
        write: async (name, input) => {
          if (objects.has(name)) throw new Error('SYNTHETIC_OBJECT_EXISTS');
          const parts = [];
          if (input instanceof Uint8Array) parts.push(Buffer.from(input));
          else for await (const part of input) parts.push(Buffer.from(part));
          objects.set(name, Buffer.concat(parts));
        },
        read: async name => {
          const bytes = objects.get(name);
          return bytes ? { statusCode: 200, stream: new Blob([bytes]).stream() } : null;
        },
      });
      const coordinator = new V1HostedStreamingCoordinator({ archive, registry,
        capture: async () => ({ value: { classification: 'SYNTHETIC_TEST_ONLY', times: receiptTimes }, artifacts: captureArtifacts }),
        finder: async capture => {
          assert.equal(capture.classification, 'SYNTHETIC_TEST_ONLY');
          const output = await runFinder();
          return { value: { recordsSha256: digest(output.records), times: output.times }, artifacts: output.artifacts };
        },
        fresh: async (_evidence, capture, finder) => finder.recordsSha256 === digest(finderResult.records)
          && [...capture.times, ...finder.times].every(time => evaluationTime() >= time && evaluationTime() - time < 300000),
        publish: async ({ artifacts }) => {
          for (const artifact of artifacts) {
            const parts = [];
            for await (const part of artifact.bytes()) parts.push(Buffer.from(part));
            published.set(artifact.name, Buffer.concat(parts));
          }
        },
      });
      return { coordinator, archive, objects, published };
    };
    const good = setup(() => Date.now());
    const run = randomUUID();
    const prepared = await good.coordinator.prepareCapture(run, { classification: 'SYNTHETIC_TEST_ONLY' });
    assert.equal(prepared.status, 'PREPARED');
    const expected = new Map([...captureArtifacts, ...finderResult.artifacts].map(artifact => [artifact.name, artifact]));
    assert.deepEqual(await good.coordinator.inspectManifest(prepared.manifestHash), { status: 'VERIFIED', manifestHash: prepared.manifestHash });
    const manifest = await good.archive.loadManifest(prepared.manifestHash);
    assert.equal(manifest.artifacts.length, expected.size);
    for (const entry of manifest.artifacts) {
      const parts = [];
      for await (const part of good.archive.readArtifactUnverifiedUntilComplete(manifest, entry.name)) parts.push(Buffer.from(part));
      const artifact = expected.get(entry.name);
      assert.ok(artifact);
      assert.equal(digest(Buffer.concat(parts)), artifact.sha256);
      assert.deepEqual(Buffer.concat(parts), await collect(artifact));
    }
    assert.deepEqual(await good.coordinator.publishPrepared(run, prepared.manifestHash), { status: 'PUBLISHED', manifestHash: prepared.manifestHash });
    assert.deepEqual(await registry.read(run), { manifestHash: prepared.manifestHash, headHash: null });
    assert.equal(good.published.size, expected.size);
    for (const [name, artifact] of expected) assert.deepEqual(good.published.get(name), await collect(artifact));
    assert.deepEqual(gunzipSync(good.published.get('finder-original-records.jsonl.gz')), gunzipSync(finderResult.records));

    const corrupt = setup(() => Date.now());
    const corruptRun = randomUUID();
    const corruptPrepared = await corrupt.coordinator.prepareCapture(corruptRun, { classification: 'SYNTHETIC_TEST_ONLY' });
    assert.equal(corruptPrepared.status, 'PREPARED');
    const corruptManifest = await corrupt.archive.loadManifest(corruptPrepared.manifestHash);
    const recordChunk = corruptManifest.artifacts.find(entry => entry.name === 'finder-original-records.jsonl.gz').chunks[0];
    corrupt.objects.set(`nba-v1-preview/objects/${recordChunk.sha256}`, Buffer.from('synthetic corruption'));
    assert.deepEqual(await corrupt.coordinator.inspectManifest(corruptPrepared.manifestHash), { status: 'FAILED' });
    assert.deepEqual(await corrupt.coordinator.publishPrepared(corruptRun, corruptPrepared.manifestHash),
      { status: 'NO_PUBLISH', reason: 'FAILED', stage: 'ARCHIVE_READBACK' });
    assert.equal(corrupt.published.size, 0);
    assert.equal(await registry.read(corruptRun), null);

    const stale = setup(() => Math.max(...receiptTimes, ...finderResult.times) + 300001);
    const staleRun = randomUUID();
    assert.deepEqual(await stale.coordinator.captureAndPublish(staleRun, { classification: 'SYNTHETIC_TEST_ONLY' }),
      { status: 'NO_PUBLISH', reason: 'NOT_FRESH', stage: 'FRESHNESS' });
    assert.equal(stale.published.size, 0);
    assert.equal(unexpectedRequests, 0);
  } finally {
    globalThis.fetch = originalFetch;
    hook.deregister();
    rmSync(workDirectory, { recursive: true, force: true });
  }
}

async function collect(artifact) {
  const parts = [];
  for await (const part of artifact.bytes()) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}