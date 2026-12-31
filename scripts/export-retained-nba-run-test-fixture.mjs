import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runId = process.argv[2];
const output = process.argv[3];
const expectedEventId = process.argv[4] ?? 'e8c2d04da871e5407475648c46072552';
const includeCheckpoints = process.argv[5] === '--include-checkpoints';
const expectedOriginHash = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
assert(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId ?? ''), 'INVALID_RUN_ID');
assert(typeof output === 'string' && output.startsWith('/private/tmp/') && !output.includes('..'), 'UNSAFE_OUTPUT_PATH');
assert(/^[a-f0-9]{32}$/.test(expectedEventId) && (process.argv.length <= 5
  || process.argv.length === 6 && includeCheckpoints), 'INVALID_EVENT_ID');
const secret = service => execFileSync('/usr/bin/security',
  ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
  .trim().replace(/^['"]|['"]$/g, '');
const url = new URL(secret('deepside-preview-ledger-url'));
if (url.protocol !== 'https:' || hash(url.origin) !== expectedOriginHash) throw new Error('PREVIEW_ENDPOINT_MISMATCH');
Object.assign(process.env, { VERCEL_ENV: 'preview', DEEPSIDE_PREVIEW_STORAGE_NAMESPACE: 'deepside-nba-research-v1',
  DEEPSIDE2_ACQUISITION_LEDGER: 'isolated-v1', KV_REST_API_URL: url.origin,
  KV_REST_API_TOKEN: secret('deepside-preview-ledger-token') });
const swift = `import Foundation
import Security
let attrs: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "deepside-preview-blob-token", kSecAttrAccount as String: CommandLine.arguments[1], kSecReturnData as String: true, kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]
var value: CFTypeRef?
let result = SecItemCopyMatching(attrs as CFDictionary, &value)
if result == errSecSuccess, let bytes = value as? Data { FileHandle.standardOutput.write(bytes) } else { exit(2) }`;
process.env.BLOB_READ_WRITE_TOKEN = execFileSync('/usr/bin/swift', ['-e', swift, process.env.USER],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 });
const isWorkspaceFile = path => path.startsWith(`${root}/`);
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const parent = fileURLToPath(context.parentURL);
      const candidate = fileURLToPath(new URL(specifier, context.parentURL));
      if (isWorkspaceFile(parent) && isWorkspaceFile(candidate) && !dirname(candidate).endsWith('node_modules')
        && !candidate.endsWith('.mjs') && !candidate.endsWith('.js')) {
        if (awaitableFile(`${candidate}.ts`)) return next(pathToFileURL(`${candidate}.ts`).href, context);
        if (awaitableFile(`${candidate}/index.ts`)) return next(pathToFileURL(`${candidate}/index.ts`).href, context);
      }
    }
    return next(specifier, context);
  },
  load(urlValue, context, next) {
    if (urlValue.startsWith('file:')) {
      const filename = fileURLToPath(urlValue);
      if (isWorkspaceFile(filename) && filename.endsWith('.ts')) {
        return { format: 'module', source: ts.transpileModule(awaitableRead(filename), {
          fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText, shortCircuit: true };
      }
    }
    return next(urlValue, context);
  },
});

function awaitableFile(path) { return existsSync(path); }
function awaitableRead(path) { return readFileSync(path, 'utf8'); }

const { kvEval } = await import('../lib/storage/kv.ts');
const { createNBAV1PrivateBlob } = await import('../lib/nba/prediction/v1PrivateBlob.mjs');
const { createV1ReceiptBlobAdapter } = await import('../lib/nba/prediction/v1ReceiptBlobAdapter.ts');
const { resolveV1RunReceipt } = await import('../lib/nba/prediction/v1RunReceiptReference.ts');
const { verifyV1LedgerSettlement } = await import('../lib/odds/autoRefreshLedger.ts');
const { readPermanentPurchasedResearch } = await import('../lib/nba/prediction/purchasedResearchIndexStore.ts');
const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
const reference = await resolveV1RunReceipt({ execute: kvEval }, archive, runId);
assert(reference?.status === 'SETTLED', 'RETAINED_RUN_NOT_SETTLED');
const bindingRaw = await kvEval("return redis.call('GET', KEYS[1])", [`deepside:odds:coordinator:v1:v1:run:${runId}`], []);
assert(typeof bindingRaw === 'string', 'ISOLATED_LEDGER_BINDING_MISSING');
const binding = JSON.parse(bindingRaw);
assert(await verifyV1LedgerSettlement({ ...binding, receiptKey: reference.receiptKey, cost: reference.cost },
  'deepside:odds:coordinator:v1:'), 'ISOLATED_SETTLEMENT_INVALID');
const [plan, receipt, evidence, index] = await Promise.all([
  archive.read(reference.planKey), archive.read(reference.receiptKey),
  (async () => {
    const manifestRaw = await kvEval("return redis.call('GET', KEYS[1])", [`nba:prediction:v1:hosted-acquisition:${runId}`], []);
    assert(typeof manifestRaw === 'string', 'ACQUISITION_MANIFEST_MISSING');
    const manifest = JSON.parse(manifestRaw);
    assert(manifest.runId === runId && manifest.planKey === reference.planKey
      && manifest.eventId === expectedEventId,
      'ACQUISITION_MANIFEST_MISMATCH');
    assert(typeof manifest.preparedEvidenceKey === 'string' && /^[a-f0-9]{64}$/.test(manifest.preparedEvidenceKey),
      'PREPARED_EVIDENCE_KEY_MISSING');
    return archive.read(manifest.preparedEvidenceKey);
  })(), readPermanentPurchasedResearch(runId),
]);
assert(plan instanceof Uint8Array && hash(plan) === reference.planKey, 'PLAN_HASH_INVALID');
assert(receipt instanceof Uint8Array && hash(receipt) === reference.receiptKey, 'RECEIPT_HASH_INVALID');
assert(evidence instanceof Uint8Array && evidence.byteLength <= 64 * 1024 * 1024, 'EVIDENCE_ARCHIVE_INVALID');
assert(index?.runId === runId && index.planKey === reference.planKey && index.receiptKey === reference.receiptKey
  && index.cost === reference.cost, 'PURCHASE_INDEX_MISMATCH');
mkdirSync(output, { recursive: false, mode: 0o700 });
writeFileSync(`${output}/plan.json`, plan, { flag: 'wx', mode: 0o600 });
writeFileSync(`${output}/receipt.json`, receipt, { flag: 'wx', mode: 0o600 });
writeFileSync(`${output}/evidence-${index.publicEvidenceKey}.json`, evidence, { flag: 'wx', mode: 0o600 });
const planValue = JSON.parse(Buffer.from(plan).toString('utf8'));
const receiptValue = JSON.parse(Buffer.from(receipt).toString('utf8'));
const evidenceValue = JSON.parse(Buffer.from(evidence).toString('utf8'));
writeFileSync(`${output}/retained-run.json`, `${JSON.stringify({ runId, planKey: reference.planKey,
  receiptKey: reference.receiptKey, evidenceKey: index.publicEvidenceKey, gameId: index.gameId, eventId: index.eventId,
  slateDate: planValue.slateDate, scheduledStart: planValue.games?.[0]?.scheduledStart,
  receiptObservedAt: receiptValue.bodyCompletedAt, evidenceObservedAt: new Date(evidenceValue.snapshot.observedAt).toISOString(),
  actualCredits: reference.cost, researchStatus: index.researchStatus }, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
if (includeCheckpoints) {
  const { V1ArchivedBatchCheckpoint } = await import('../lib/nba/prediction/v1ArchivedBatchCheckpoint.ts');
  const { readV1EvidenceRefreshRevisions } = await import('../lib/nba/prediction/v1EvidenceRefreshCheckpoint.ts');
  const { readV1FinderProgress } = await import('../lib/nba/prediction/v1FinderProgress.ts');
  const checkpoint = new V1ArchivedBatchCheckpoint(archive, kvEval);
  const scope = { runId, gameId: index.gameId, eventId: index.eventId, planKey: reference.planKey,
    receiptKey: reference.receiptKey, originalEvidenceKey: index.publicEvidenceKey };
  const revisions = await readV1EvidenceRefreshRevisions(scope, checkpoint);
  const sources = [...new Set([scope.originalEvidenceKey, ...revisions.map(revision => revision.evidenceKey)])];
  const progress = [];
  for (const evidenceKey of sources) {
    if (evidenceKey !== scope.originalEvidenceKey) {
      const bytes = await archive.read(evidenceKey);
      assert(bytes instanceof Uint8Array && hash(bytes) === evidenceKey, 'REFRESH_EVIDENCE_INVALID');
      writeFileSync(`${output}/evidence-${evidenceKey}.json`, bytes, { flag: 'wx', mode: 0o600 });
    }
    const input = { runId, gameId: index.gameId, eventId: index.eventId,
      planKey: reference.planKey, receiptKey: reference.receiptKey, evidenceKey };
    const verified = await readV1FinderProgress(input, checkpoint);
    let batches = 0;
    while (batches < 1250) {
      const batchScope = { runId, planKey: reference.planKey, receiptKey: reference.receiptKey, evidenceKey,
        player: `__FINDER_PROGRESS_${batches}__`, modelVersion: 'strict-finder-progress-v1' };
      const bytes = await checkpoint.read(batchScope);
      if (!bytes) break;
      writeFileSync(`${output}/progress-${evidenceKey}-${batches}.bin`, bytes, { flag: 'wx', mode: 0o600 });
      batches += 1;
    }
    progress.push({ evidenceKey, candidates: verified.candidates.length, batches });
  }
  writeFileSync(`${output}/checkpoints.json`, `${JSON.stringify({ scope, revisions, progress }, null, 2)}\n`,
    { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'READ_ONLY_CHECKPOINTS_EXPORTED', revisions: revisions.length, progress,
    redisWrites: 0, providerRequests: 0 }));
}
console.log(JSON.stringify({ status: 'READ_ONLY_FIXTURE_EXPORTED', runId, gameId: index.gameId,
  actualCredits: reference.cost, researchStatus: index.researchStatus, planBytes: plan.byteLength,
  receiptBytes: receipt.byteLength, evidenceBytes: evidence.byteLength, output,
  redisWrites: 0, providerRequests: 0 }));