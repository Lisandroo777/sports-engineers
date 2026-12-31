import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerHooks } from 'node:module';
import ts from 'typescript';

const root = process.cwd();
const executionId = '5bf0d2af-82d7-45c7-8014-eef76f06dd2e';
const expectedRun = '1e62ab67-74dc-45e2-9825-3697ac60f314';
const expectedGame = '401910211';
const expectedEvent = '4e44986e2a5932d1265491ca01915564';
const expectedRedisOrigin = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const digest = value => createHash('sha256').update(value).digest('hex');
const secret = service => execFileSync('/usr/bin/security',
  ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
  .trim().replace(/^['"]|['"]$/g, '');

const url = new URL(secret('deepside-preview-ledger-url'));
if (url.protocol !== 'https:' || digest(url.origin) !== expectedRedisOrigin) {
  throw new Error('PREVIEW_ENDPOINT_MISMATCH');
}
Object.assign(process.env, {
  VERCEL_ENV: 'preview',
  DEEPSIDE_PREVIEW_STORAGE_NAMESPACE: 'deepside-nba-research-v1',
  DEEPSIDE2_ACQUISITION_LEDGER: 'isolated-v1',
  KV_REST_API_URL: url.origin,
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
const { createNBAV1PrivateBlob } = await import('../lib/nba/prediction/v1PrivateBlob.mjs');
const { createV1ReceiptBlobAdapter } = await import('../lib/nba/prediction/v1ReceiptBlobAdapter.ts');
const { resolveV1RunReceipt } = await import('../lib/nba/prediction/v1RunReceiptReference.ts');
const { verifyV1LedgerSettlement } = await import('../lib/odds/autoRefreshLedger.ts');
const { readPermanentPurchasedResearch } = await import('../lib/nba/prediction/purchasedResearchIndexStore.ts');
const { readV1FullSlateJob } = await import('../lib/nba/prediction/v1FullSlateWorker.ts');
const { readV1FullSlateReceiptRuns } = await import('../lib/nba/prediction/v1FullSlateExecutionCoordinator.ts');

const mappings = await readV1FullSlateReceiptRuns(executionId, '2026-12-29');
if (mappings.length !== 1 || mappings[0].runId !== expectedRun
  || mappings[0].gameId !== expectedGame || mappings[0].eventId !== expectedEvent) {
  throw new Error('EXECUTION_MAPPING_MISMATCH');
}
const job = await readV1FullSlateJob(executionId);
if (!job) throw new Error('WORKER_JOB_MISSING');

const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
const reference = await resolveV1RunReceipt({ execute: kvEval }, archive, expectedRun);
const isolatedBindingRaw = await kvEval("return redis.call('GET', KEYS[1])",
  [`deepside:odds:coordinator:v1:v1:run:${expectedRun}`], []);
const legacyBindingRaw = await kvEval("return redis.call('GET', KEYS[1])",
  [`deepside:odds:auto:v2:v1:run:${expectedRun}`], []);
if (!reference || reference.status !== 'SETTLED' || typeof isolatedBindingRaw !== 'string') {
  throw new Error('RECEIPT_NOT_SETTLED');
}
const binding = JSON.parse(isolatedBindingRaw);
const settlementBinding = { ...binding, receiptKey: reference.receiptKey, cost: reference.cost };
const isolatedSettlementVerified = await verifyV1LedgerSettlement(settlementBinding,
  'deepside:odds:coordinator:v1:');
const legacySettlementVerified = await verifyV1LedgerSettlement(settlementBinding,
  'deepside:odds:auto:v2:');
const index = await readPermanentPurchasedResearch(expectedRun);
const [planBytes, receiptBytes] = await Promise.all([
  archive.read(reference.planKey), archive.read(reference.receiptKey),
]);
const archivedPlan = JSON.parse(Buffer.from(planBytes).toString('utf8'));
const receipt = JSON.parse(Buffer.from(receiptBytes).toString('utf8'));
const receiptBody = Buffer.from(receipt.bodyBase64 ?? '', 'base64');
const receiptValid = receiptBody.toString('base64') === receipt.bodyBase64
  && digest(receiptBytes) === reference.receiptKey
  && digest(receiptBody) === receipt.bodySha256
  && receipt.eventId === expectedEvent && receipt.planHash === binding.planHash
  && receipt.httpStatus === 200
  && Number(receipt.costHeaders?.['x-requests-last']) === reference.cost;
const indexValid = Boolean(index && index.runId === expectedRun && index.gameId === expectedGame
  && index.eventId === expectedEvent && index.planKey === reference.planKey
  && index.receiptKey === reference.receiptKey && index.cost === reference.cost);
const progress = job.progress.games.find(game => game.gameId === expectedGame);
const signedPlan = await kvEval("return redis.call('GET', KEYS[1])",
  [`nba:prediction:v1:slate-execution:${executionId}`], []);
const execution = JSON.parse(signedPlan);
const expectedSignature = createHmac('sha256', process.env.PAID_RESEARCH_OPERATOR_SECRET)
  .update(`nba-v1-slate-execution:${executionId}:${execution.payload}`).digest();
const actualSignature = Buffer.from(execution.signature, 'hex');
if (actualSignature.length !== expectedSignature.length
  || !timingSafeEqual(expectedSignature, actualSignature)) throw new Error('PLAN_SIGNATURE_INVALID');
const archivedPlanMatches = archivedPlan.planSha256 === binding.planHash
  && archivedPlan.games?.[0]?.gameId === expectedGame && archivedPlan.games?.[0]?.eventId === expectedEvent;
const output = {
  checkedAt: new Date().toISOString(), executionId, jobStatus: job.status, jobError: job.error,
  jobFailureForGame: job.failures?.[expectedGame] ?? null, gameProgress: progress?.state ?? null,
  mappingVerified: true, runId: expectedRun, receiptStatus: reference.status,
  settledCredits: reference.cost, isolatedBindingPresent: typeof isolatedBindingRaw === 'string',
  legacyBindingPresent: typeof legacyBindingRaw === 'string',
  isolatedSettlementVerified, legacySettlementVerified,
  archivedPlanMatches, receiptValid,
  receiptBookmakers: JSON.parse(receiptBody.toString('utf8'))?.bookmakers?.length ?? null,
  receiptMarkets: [...new Set(JSON.parse(receiptBody.toString('utf8'))?.bookmakers
    ?.flatMap(book => book.markets ?? []).map(market => market.key) ?? [])].length,
  purchasedIndexVerified: indexValid, purchasedResearchStatus: index?.researchStatus ?? null,
  paidRequestsByInspection: 0,
};
console.log(JSON.stringify(output));
if (!isolatedSettlementVerified || !receiptValid || !indexValid || !archivedPlanMatches
  || job.status !== 'FAILED' || job.error !== 'V1_SLATE_WORKER_INCOMPLETE') {
  throw new Error('RECONCILIATION_GATE_FAILED');
}