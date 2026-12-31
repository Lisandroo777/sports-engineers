import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNBAV1PrivateBlob } from '../lib/nba/prediction/v1PrivateBlob.mjs';
import { verifyArtifacts } from './recover-nba-purchased-readonly.mjs';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const runs = ['e20416af-d4d0-4c32-ba83-7fc9fa1f2e50', '7891975b-c971-4147-8976-3f446bdac0e7'];
const fingerprint = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const prefix = 'preview:deepside-nba-research-v1:';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const allowedKeys = new Set(runs.flatMap(id => [
  `nba:purchased-research:run:${id}`, `nba:prediction:v1:hosted-acquisition:${id}`,
  `nba:prediction:v1:run-receipt:${id}`,
]));

// Only these six Redis GETs and private hash-addressed Blob GETs are possible.
// The caller supplies a captured native fetch; global fetch remains forbidden.
export function createReadOnlyPrivateStore(credentials, blobToken, network) {
  assert.ok(credentials?.ready && credentials.actualFingerprint === fingerprint, 'PRIVATE_STORE_BINDING_INVALID');
  const store = /^vercel_blob_rw_([A-Za-z0-9]+)_\S+$/.exec(blobToken)?.[1];
  assert.ok(store, 'PRIVATE_BLOB_BINDING_INVALID');
  const origin = `https://${store.toLowerCase()}.private.blob.vercel-storage.com`;
  const counts = { redisGets: 0, blobGets: 0 };
  async function readRecord(key) {
    assert.ok(allowedKeys.has(key), 'PRIVATE_STORE_READ_SCOPE_INVALID');
    counts.redisGets++;
    const response = await network(credentials.url, { method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(['GET', prefix + key]), signal: AbortSignal.timeout(15000) });
    assert.ok(response.ok, 'PRIVATE_REDIS_READ_HTTP_FAILED');
    const payload = await response.json();
    assert.ok(!payload.error && typeof payload.result === 'string', 'PRIVATE_REDIS_RECORD_UNAVAILABLE');
    return JSON.parse(payload.result);
  }
  const blob = createNBAV1PrivateBlob({
    read: async pathname => {
      assert.match(pathname, /^nba-v1-preview\/objects\/[a-f0-9]{64}$/, 'PRIVATE_BLOB_READ_SCOPE_INVALID');
      const url = new URL(pathname, origin);
      url.searchParams.set('cache', '0');
      counts.blobGets++;
      const response = await network(url.href, { method: 'GET', redirect: 'error',
        headers: { authorization: `Bearer ${blobToken}` }, signal: AbortSignal.timeout(30000) });
      assert.ok(response.status === 200 && response.body, 'PRIVATE_BLOB_READ_UNAVAILABLE');
      return { statusCode: response.status, stream: response.body };
    },
    write: async () => { throw new Error('PRIVATE_STORE_WRITES_FORBIDDEN'); },
  });
  return { readRecord, load: blob.load, counts };
}

function keychain(service) {
  let args;
  let binary;
  if (service === 'deepside-preview-blob-token') {
    // Fail rather than requesting UI authorization or modifying a keychain ACL.
    const swift = `import Foundation
import Security
let attrs: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "deepside-preview-blob-token", kSecAttrAccount as String: CommandLine.arguments[1], kSecReturnData as String: true, kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]
var value: CFTypeRef?
let status = SecItemCopyMatching(attrs as CFDictionary, &value)
if status == errSecSuccess, let bytes = value as? Data { FileHandle.standardOutput.write(bytes) } else { exit(2) }`;
    binary = '/usr/bin/swift';
    args = ['-e', swift, userInfo().username];
  } else {
    binary = '/usr/bin/security';
    args = ['find-generic-password', '-a', userInfo().username, '-s', service, '-w'];
  }
  let value;
  try {
    value = execFileSync(binary, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
      timeout: binary.endsWith('swift') ? 120000 : 15000, maxBuffer: 8192,
      env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' } }).replace(/\r?\n$/, '');
  } catch { throw new Error('PRIVATE_STORE_KEYCHAIN_ACCESS_UNAVAILABLE'); }
  if (service === 'deepside-preview-ledger-url' && value.length > 2
    && ['"', "'"].includes(value[0]) && value.at(-1) === value[0]) value = value.slice(1, -1);
  assert.ok(value && !/[\s\x00-\x1f\x7f"']/.test(value)
    && !/^\[(SENSITIVE|REDACTED)\]$/.test(value), 'PRIVATE_STORE_CREDENTIAL_FORMAT_INVALID');
  return value;
}

async function main() {
  assert.deepEqual(process.argv.slice(2), ['--authorized-read-only'], 'EXPLICIT_READ_ONLY_AUTHORIZATION_REQUIRED');
  let stage = 'KEYCHAIN_LEDGER_URL';
  let root;
  let artifactsVerified = false;
  try {
    const url = keychain('deepside-preview-ledger-url');
    stage = 'KEYCHAIN_LEDGER_TOKEN';
    const token = keychain('deepside-preview-ledger-token');
    const credentials = resolvePreviewLedgerCredentials({
      DEEPSIDE_SHARED_ACQUISITION_REDIS_URL: url, DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN: token,
    }, fingerprint);
    assert.ok(credentials.ready, 'PRIVATE_STORE_BINDING_INVALID');
    stage = 'KEYCHAIN_BLOB_TOKEN';
    const blobToken = keychain('deepside-preview-blob-token');
    const network = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('UNSCOPED_NETWORK_FORBIDDEN'); };
    // Do not carry any provider or unrelated storage credentials to imports/children.
    for (const key of Object.keys(process.env)) if (!['HOME', 'PATH', 'USER', 'TMPDIR'].includes(key)) delete process.env[key];
    const store = createReadOnlyPrivateStore(credentials, blobToken, network);
    const captured = [];
    for (const runId of runs) {
      stage = `READ_REFERENCE_${runId}`;
      const index = await store.readRecord(`nba:purchased-research:run:${runId}`);
      const manifest = await store.readRecord(`nba:prediction:v1:hosted-acquisition:${runId}`);
      const ref = await store.readRecord(`nba:prediction:v1:run-receipt:${runId}`);
      assert.ok(index.runId === runId && manifest.runId === runId && ref.runId === runId
        && ref.status === 'SETTLED' && index.gameId === '401910133'
        && index.eventId === 'a62f407f6e1208dcff81d624346911e9'
        && ref.eventId === index.eventId && index.planKey === ref.planKey
        && index.receiptKey === ref.receiptKey && manifest.planKey === ref.planKey
        && index.publicEvidenceKey === manifest.preparedEvidenceKey
        && [ref.planKey, ref.receiptKey, index.publicEvidenceKey].every(validHash), 'RECEIPT_REFERENCE_BINDING_INVALID');
      stage = `READ_BLOBS_${runId}`;
      const plan = await store.load(ref.planKey);
      const receipt = await store.load(ref.receiptKey);
      const evidence = await store.load(index.publicEvidenceKey);
      const verified = verifyArtifacts(plan, receipt, { plan: ref.planKey, receipt: ref.receiptKey });
      const envelope = JSON.parse(receipt);
      const parsedPlan = JSON.parse(plan);
      assert.ok(verified.gameId === index.gameId && verified.eventId === index.eventId
        && parsedPlan.planSha256 === ref.planHash && envelope.planHash === ref.planHash
        && sha(envelope.requestPath) === ref.pathHash && manifest.pathHash === ref.pathHash
        && sha(evidence) === index.publicEvidenceKey, 'RECEIPT_ARTIFACT_BINDING_INVALID');
      captured.push({ runId, plan, receipt, evidence, planKey: ref.planKey, receiptKey: ref.receiptKey,
        evidenceKey: index.publicEvidenceKey, receiptObservedAt: verified.observedAt,
        receiptLastChargeHeader: envelope.costHeaders?.['x-requests-last'] ?? null,
        settledReferenceCost: ref.cost, indexCost: index.cost,
        referenceSha256: sha(JSON.stringify(ref)), manifestSha256: sha(JSON.stringify(manifest)),
        indexSha256: sha(JSON.stringify(index)) });
    }
    // Network access is closed before any Finder/model execution.
    const privateReadCounts = { ...store.counts };
    root = mkdtempSync('/private/tmp/deepside-okc-receipt-recovery-');
    const results = [];
    for (const capture of captured) {
      const source = join(root, 'Library/Application Support/DeepSide/private-purchases', capture.runId);
      mkdirSync(source, { recursive: true, mode: 0o700 });
      for (const [name, bytes] of [['plan.json', capture.plan], ['receipt.json', capture.receipt],
        [`evidence-${capture.evidenceKey}.json`, capture.evidence]]) {
        writeFileSync(join(source, name), bytes, { mode: 0o600, flag: 'wx' });
      }
    }
    artifactsVerified = true;
    for (const capture of captured) {
      stage = `OFFLINE_REPLAY_${capture.runId}`;
      const source = join(root, 'Library/Application Support/DeepSide/private-purchases', capture.runId);
      const child = spawnSync(process.execPath, [fileURLToPath(new URL('./replay-purchased-props-isolated.mjs', import.meta.url))], {
        env: { HOME: root, PATH: '/usr/bin:/bin', NODE_ENV: 'production',
          DEEPSIDE_REPLAY_SOURCE_DIRECTORY: source, DEEPSIDE_REPLAY_PLAN: capture.planKey,
          DEEPSIDE_REPLAY_RECEIPT: capture.receiptKey, DEEPSIDE_REPLAY_EVIDENCE: capture.evidenceKey },
        encoding: 'utf8', timeout: 1800000, maxBuffer: 1024 * 1024,
      });
      assert.ok(!child.error && child.status === 0, 'CORRECTED_OFFLINE_REPLAY_FAILED');
      const result = JSON.parse(child.stdout.trim().split('\n').at(-1));
      assert.equal(result.gameId, '401910133', 'OFFLINE_REPLAY_GAME_MISMATCH');
      assert.equal(result.eventId, 'a62f407f6e1208dcff81d624346911e9', 'OFFLINE_REPLAY_EVENT_MISMATCH');
      results.push({ runId: capture.runId, sourceDirectory: source,
        settledReferenceCost: capture.settledReferenceCost, indexCost: capture.indexCost,
        ledgerChargeReconciled: false, ...result });
    }
    console.log(JSON.stringify({ status: 'CORRECTED_OKC_HISTORICAL_REPLAYS_VERIFIED',
      privateReadCounts, providerRequests: 0, hostedWrites: 0, credentialValuesDisclosed: false,
      retainedLocalRoot: root, results }));
  } catch (error) {
    if (root && !artifactsVerified) { rmSync(root, { recursive: true, force: true }); root = undefined; }
    console.log(JSON.stringify({ status: 'BLOCKED', stage,
      code: error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'PRIVATE_RECEIPT_RECOVERY_FAILED',
      ...(artifactsVerified ? { retainedLocalRoot: root } : {}),
      providerRequests: 0, hostedWrites: 0, credentialValuesDisclosed: false }));
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
