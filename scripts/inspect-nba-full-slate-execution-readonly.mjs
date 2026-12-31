import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import ts from 'typescript';

const root = process.cwd();
const executionId = process.argv[2];
const expectedOriginHash = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const ledgerPrefix = 'deepside:odds:coordinator:v1:';
const digest = value => createHash('sha256').update(value).digest('hex');
if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(executionId ?? '')) {
  throw new Error('EXECUTION_ID_INVALID');
}
const secret = service => execFileSync('/usr/bin/security',
  ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
  .trim().replace(/^['"]|['"]$/g, '');
const url = new URL(secret('deepside-preview-ledger-url'));
if (url.protocol !== 'https:' || digest(url.origin) !== expectedOriginHash) throw new Error('PREVIEW_ENDPOINT_MISMATCH');
Object.assign(process.env, {
  VERCEL_ENV: 'preview', DEEPSIDE_PREVIEW_STORAGE_NAMESPACE: 'deepside-nba-research-v1',
  DEEPSIDE2_ACQUISITION_LEDGER: 'isolated-v1', KV_REST_API_URL: url.origin,
  KV_REST_API_TOKEN: secret('deepside-preview-ledger-token'),
  PAID_RESEARCH_OPERATOR_SECRET: secret('deepside-preview-operator-prj_2CRnpPDWhD11h4qCPxVZKECqkoZX'),
});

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
      if (isWorkspaceFile(parent) && isWorkspaceFile(candidate) && !extname(candidate)
        && existsSync(`${candidate}.ts`)) return next(pathToFileURL(`${candidate}.ts`).href, context);
      if (isWorkspaceFile(parent) && isWorkspaceFile(candidate) && !extname(candidate)
        && existsSync(`${candidate}/index.ts`)) return next(pathToFileURL(`${candidate}/index.ts`).href, context);
    }
    return next(specifier, context);
  },
  load(urlValue, context, next) {
    if (urlValue.startsWith('file:')) {
      const filename = fileURLToPath(urlValue);
      if (isWorkspaceFile(filename) && filename.endsWith('.ts')) {
        return { format: 'module', source: ts.transpileModule(readFileSync(filename, 'utf8'), {
          fileName: filename,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
        }).outputText, shortCircuit: true };
      }
    }
    return next(urlValue, context);
  },
});

const { kvEval } = await import('../lib/storage/kv.ts');
const { readV1FullSlateJob } = await import('../lib/nba/prediction/v1FullSlateWorker.ts');
const { readV1FullSlateReceiptRuns } = await import('../lib/nba/prediction/v1FullSlateExecutionCoordinator.ts');
const { createV1ReceiptBlobAdapter } = await import('../lib/nba/prediction/v1ReceiptBlobAdapter.ts');
const { createNBAV1PrivateBlob } = await import('../lib/nba/prediction/v1PrivateBlob.mjs');
const { resolveV1RunReceipt } = await import('../lib/nba/prediction/v1RunReceiptReference.ts');
const { verifyV1LedgerSettlement } = await import('../lib/odds/autoRefreshLedger.ts');
const { readPermanentPurchasedResearch } = await import('../lib/nba/prediction/purchasedResearchIndexStore.ts');
const { createV1CaptureCheckpoint, createV1CompletedCheckpoint } = await import('../lib/nba/prediction/v1CaptureCheckpoint.ts');
const { createV1HostedRegistry } = await import('../lib/nba/prediction/v1HostedRegistry.ts');
const { V1ArchivedBatchCheckpoint } = await import('../lib/nba/prediction/v1ArchivedBatchCheckpoint.ts');
const { readV1EvidenceRefreshRevisions } = await import('../lib/nba/prediction/v1EvidenceRefreshCheckpoint.ts');
const { readManualRunDiagnostics } = await import('../lib/nba/manualRunDiagnostics.ts');
const { getResearchSession } = await import('../lib/ai/agent/sessionStore.ts');

const job = await readV1FullSlateJob(executionId);
if (!job) {
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), executionId, jobFound: false,
    paidRequestsByInspection: 0 }));
  process.exit(0);
}
const runs = await readV1FullSlateReceiptRuns(executionId, job.progress.date);
const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
const refreshCheckpoint = new V1ArchivedBatchCheckpoint(archive, kvEval);
const workerStatusKey = `nba:prediction:v1:slate-worker:job:${executionId}:status`;
const workerQueueKey = 'nba:prediction:v1:slate-worker:queue';
const queueScore = await kvEval("return redis.call('ZSCORE', KEYS[1], ARGV[1])",
  [workerQueueKey], [executionId]);
const workerStatus = await kvEval("return redis.call('HGETALL', KEYS[1])", [workerStatusKey], []);
const workerFields = Array.isArray(workerStatus)
  ? Object.fromEntries(Array.from({ length: workerStatus.length / 2 }, (_, index) =>
    [workerStatus[index * 2], workerStatus[index * 2 + 1]])) : {};
const session = await getResearchSession(executionId);
const gameResults = [];
for (let index = 0; index < runs.length; index++) {
  const run = runs[index];
  const progress = job.progress.games.find(game => game.gameId === run.gameId);
  const reference = await resolveV1RunReceipt({ execute: kvEval }, archive, run.runId);
  const rawBinding = await kvEval("return redis.call('GET', KEYS[1])",
    [`${ledgerPrefix}v1:run:${run.runId}`], []);
  let ledgerSettlementVerified = false;
  if (reference?.status === 'SETTLED' && typeof rawBinding === 'string') {
    ledgerSettlementVerified = await verifyV1LedgerSettlement({ ...JSON.parse(rawBinding),
      receiptKey: reference.receiptKey, cost: reference.cost }, ledgerPrefix);
  }
  const purchased = await readPermanentPurchasedResearch(run.runId);
  const rawManifest = await kvEval("return redis.call('GET', KEYS[1])",
    [`nba:prediction:v1:hosted-acquisition:${run.runId}`], []);
  const manifest = typeof rawManifest === 'string' ? JSON.parse(rawManifest) : null;
  const evidenceKey = typeof manifest?.preparedEvidenceKey === 'string' ? manifest.preparedEvidenceKey : null;
  let preparedEvidenceAgeMs = null;
  let preparedEvidenceReadable = false;
  if (evidenceKey && /^[a-f0-9]{64}$/.test(evidenceKey)) {
    try {
      const evidenceBytes = await archive.read(evidenceKey);
      const evidence = JSON.parse(Buffer.from(evidenceBytes).toString('utf8'));
      const observedAt = evidence?.snapshot?.observedAt;
      if (Number.isSafeInteger(observedAt) && observedAt > 0) {
        preparedEvidenceReadable = true;
        preparedEvidenceAgeMs = Date.now() - observedAt;
      }
    } catch {}
  }
  const captureCheckpoint = await createV1CaptureCheckpoint().read(run.runId);
  const completedCheckpoint = await createV1CompletedCheckpoint().read(run.runId);
  const registry = await createV1HostedRegistry().read(run.runId);
  const revisions = evidenceKey ? await readV1EvidenceRefreshRevisions({ runId: run.runId,
    gameId: run.gameId, eventId: run.eventId, planKey: reference?.planKey,
    receiptKey: reference?.receiptKey, originalEvidenceKey: evidenceKey }, refreshCheckpoint) : [];
  const publicationRaw = await kvEval("return redis.call('GET', KEYS[1])",
    [`nba:prediction:v1:durable-publication:run:${run.runId}`], []);
  const snapshotRaw = await kvEval("return redis.call('GET', KEYS[1])",
    [`nba:prediction:v1:ranking-snapshot:v2:run:${run.runId}`], []);
  gameResults.push({ gameId: run.gameId, eventId: run.eventId, runId: run.runId,
    progressState: progress?.state ?? null, failureCode: job.failures?.[run.gameId] ?? null,
    receiptStatus: reference?.status ?? null, settledCredits: reference?.cost ?? null,
    ledgerSettlementVerified, purchasedResearchStatus: purchased?.researchStatus ?? null,
    preparedEvidenceAttached: Boolean(evidenceKey), preparedEvidenceReadable,
    preparedEvidenceAgeMs, publicEvidenceIndexed: Boolean(purchased?.publicEvidenceKey),
    evidenceRefreshRevisionCount: revisions.length,
    evidenceRefreshes: revisions.map(revision => ({ previousAsOf: revision.previousAsOf,
      refreshedAt: revision.refreshedAt })),
    captureCheckpoint: Boolean(captureCheckpoint), completedCheckpoint: Boolean(completedCheckpoint),
    registryPresent: Boolean(registry), registryHeadPresent: Boolean(registry?.headHash),
    publicationPresent: typeof publicationRaw === 'string', rankingSnapshotPresent: typeof snapshotRaw === 'string' });
}
const counts = {};
if (session) {
  for (const candidate of session.candidates ?? []) {
    const key = String(candidate.gameId ?? 'unknown');
    counts[key] = (counts[key] ?? 0) + 1;
  }
}
const diagnostics = await readManualRunDiagnostics(runs[0]?.runId ?? executionId);
console.log(JSON.stringify({ checkedAt: new Date().toISOString(), executionId,
  jobFound: true, date: job.scope.date, status: job.status, error: job.error,
  failures: job.failures, interruptions: job.interruptions, queueMember: queueScore !== null,
  workerStatus: workerFields.status ?? null, workerError: workerFields.error || null,
  workerFailureMap: workerFields.failures ? JSON.parse(workerFields.failures) : {},
  progress: job.progress, games: gameResults,
  diagnostics: diagnostics.map(event => ({ stage: event.stage, state: event.state,
    at: new Date(event.timestampMs).toISOString(), durationMs: event.durationMs,
    failureCode: event.failureCode ?? null })),
  researchSessionFound: Boolean(session), researchSessionId: session?.id ?? null,
  researchCandidateCountsByGame: counts, paidRequestsByInspection: 0 }));