import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { get } from '@vercel/blob';
import { decodeFinderArchive } from '../lib/nba/prediction/finderArchiveCodec.ts';

const runId = 'c15fdb23-2a38-45a6-bc98-784a76711d0c';
const prefix = 'preview:deepside-nba-research-v1:';
const fingerprint = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const planKey = 'b5d5c82c7c983b630f66c222b9aa34617e8c52ddee6827b45ff9bb78a0cc010d';
const receiptKey = 'dc062d108c5cc825cfae61b2532dfecbeddb671b8be07a521cc9931fb4ea7883';
const evidenceKey = 'a8c85e04b56147134f9189bbdd1e41578ab55de2cf6349fe76a34a5228fececb';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function keychain(service) {
  return execFileSync('/usr/bin/security', ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).replace(/\r?\n$/, '');
}

async function verify() {
  assert.equal(process.argv.length, 2);
  const raw = keychain('deepside-preview-ledger-url');
  const unwrapped = ['"', "'"].includes(raw[0]) && raw.at(-1) === raw[0] ? raw.slice(1, -1) : raw;
  const url = new URL(unwrapped);
  assert.equal(sha(url.origin), fingerprint);
  assert.ok(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && /^\/?$/.test(url.pathname));
  const redisToken = keychain('deepside-preview-ledger-token');
  const swift = `import Foundation
import Security
let attrs: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "deepside-preview-blob-token", kSecAttrAccount as String: CommandLine.arguments[1], kSecReturnData as String: true, kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]
var value: CFTypeRef?
let result = SecItemCopyMatching(attrs as CFDictionary, &value)
if result == errSecSuccess, let bytes = value as? Data { FileHandle.standardOutput.write(bytes) } else { exit(2) }`;
  const blobToken = execFileSync('/usr/bin/swift', ['-e', swift, process.env.USER],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });
  assert.match(blobToken, /^vercel_blob_rw_[A-Za-z0-9]+_[^\s]+$/);
  async function redis(command) {
    const response = await fetch(url.origin, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { authorization: `Bearer ${redisToken}`, 'content-type': 'application/json' }, body: JSON.stringify(command) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.ok(!result.error);
    return result.result;
  }
  async function object(hash) {
    assert.match(hash, /^[a-f0-9]{64}$/);
    const result = await get(`nba-v1-preview/objects/${hash}`, { access: 'private', useCache: false, token: blobToken });
    assert.equal(result?.statusCode, 200);
    assert.equal(new URL(result.blob.url).hostname, 'jq6ofpuxthrkoxx0.private.blob.vercel-storage.com');
    const chunks = [];
    let length = 0;
    for await (const chunk of result.stream) {
      length += chunk.length;
      assert.ok(length <= 32 * 1024 * 1024);
      chunks.push(Buffer.from(chunk));
    }
    const bytes = Buffer.concat(chunks);
    assert.equal(sha(bytes), hash);
    return bytes;
  }
  const pattern = `${prefix}nba:prediction:v1:archived-batch:run:${runId}:*`;
  const keys = new Set();
  let cursor = '0';
  do {
    const result = await redis(['SCAN', cursor, 'MATCH', pattern, 'COUNT', '100']);
    cursor = String(result[0]);
    for (const key of result[1]) { assert.ok(key.startsWith(pattern.slice(0, -1))); keys.add(key); }
    assert.ok(keys.size <= 100);
  } while (cursor !== '0');
  assert.equal(keys.size, 12);
  const ids = new Set();
  let batches = 0;
  let report;
  let reportSha256;
  for (const key of keys) {
    assert.equal(await redis(['PTTL', key]), -1);
    const hash = await redis(['GET', key]);
    const document = decodeFinderArchive(await object(hash));
    if (document.scope) {
      assert.deepEqual({ runId: document.scope.runId, planKey: document.scope.planKey,
        receiptKey: document.scope.receiptKey, evidenceKey: document.scope.evidenceKey }, { runId, planKey, receiptKey, evidenceKey });
      assert.equal(document.version, 1);
      for (const candidate of document.candidates) {
        assert.equal(candidate.historicalReplay, true);
        assert.equal(candidate.priceFreshness, 'STALE');
        assert.equal(candidate.nbaPrediction?.eligibleForReview, false);
        assert.ok(!ids.has(candidate.id));
        ids.add(candidate.id);
      }
      batches += 1;
    } else {
      assert.equal(document.runId, runId);
      assert.equal(document.receiptSha256, receiptKey);
      assert.equal(document.current, false);
      assert.equal(document.prospectivePrediction, false);
      report = document;
      reportSha256 = hash;
    }
  }
  assert.equal(batches, 11);
  assert.equal(ids.size, 448);
  assert.equal(report?.historicalCandidates.length, 448);
  const baselineHash = 'cfe5ce76f13b52a917dced40f7e2a02060739b5b38e7465b8e183a18a4878250';
  const baselineBytes = readFileSync(join(process.env.HOME, 'Library/Application Support/DeepSide/private-purchases',
    runId, 'original-YtnO9A', `research-${baselineHash}.json`));
  assert.equal(sha(baselineBytes), baselineHash);
  const baseline = JSON.parse(baselineBytes.toString('utf8'));
  const original = new Map(baseline.historicalCandidates.map(candidate => [candidate.id, candidate]));
  for (const candidate of report.historicalCandidates) {
    const expected = original.get(candidate.id);
    assert.ok(expected);
    for (const field of ['playerId', 'playerName', 'line', 'side', 'book', 'oddsAmerican', 'priceTimestamp', 'injuryEvidence']) {
      assert.deepEqual(candidate[field], expected[field]);
    }
    assert.deepEqual(candidate.history, expected.history);
    assert.deepEqual(candidate.howItLoses, expected.howItLoses);
    for (const field of ['expectedStat', 'expectedMinutes', 'minutesUncertainty', 'statUncertainty', 'sampleSize',
      'probabilities', 'reasons', 'contextMissing', 'opportunitiesUsed']) {
      assert.deepEqual(candidate.nbaPrediction?.[field], expected.nbaPrediction?.[field]);
    }
  }
  const receipt = JSON.parse((await object(receiptKey)).toString());
  assert.equal(receipt.costHeaders['x-requests-last'], '6');
  await object(planKey);
  await object(evidenceKey);
  return { status: 'VERIFIED', runId, permanentPlayerBatches: batches, nonExpiringCheckpointCount: keys.size,
    selections: ids.size, reportSha256, originalReceiptCost: 6, originalObjectsVerified: true,
    allArchiveHashesVerified: true, matchesUninterruptedLocalBaseline: true,
    generatedAt: report.generatedAt, receiptObservedAt: report.receiptObservedAt, sportsbookRequests: 0, storageWrites: 0 };
}

try { console.log(JSON.stringify(await verify())); }
catch { console.error(JSON.stringify({ status: 'BLOCKED', code: 'ARCHIVED_RETENTION_VERIFICATION_FAILED' })); process.exitCode = 1; }