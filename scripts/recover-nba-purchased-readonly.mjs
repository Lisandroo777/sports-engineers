import { createHash } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNBAV1PrivateBlob } from '../lib/nba/prediction/v1PrivateBlob.mjs';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const runId = '34c68ca4-6eb6-4592-923c-b901b6f75315';
const expectedPlan = '20a0a48e9d8639d4dc5573d4afeb84fe040836cd862cd8a65bd02bbf35afb6a2';
const expectedReceipt = '941105e882aa5e7f41fe187723b81839d78d5d876774d538f2c0395edc448007';
const endpointHash = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const prefix = 'preview:deepside-nba-research-v1:';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function verifyArtifacts(planBytes, receiptBytes, expected = { plan: expectedPlan, receipt: expectedReceipt }) {
  if (hash(planBytes) !== expected.plan || hash(receiptBytes) !== expected.receipt) throw new Error('PURCHASE_HASH_MISMATCH');
  const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes));
  const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(receiptBytes));
  const { planSha256, ...unsigned } = plan;
  if (typeof planSha256 !== 'string' || hash(Buffer.from(JSON.stringify(unsigned))) !== planSha256
    || !Array.isArray(plan.games) || plan.games.length !== 1 || receipt.planHash !== planSha256
    || receipt.eventId !== plan.games[0].eventId || receipt.httpStatus !== 200 || receipt.version !== 1
    || typeof receipt.bodyBase64 !== 'string') throw new Error('PURCHASE_BINDING_INVALID');
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  if (body.toString('base64') !== receipt.bodyBase64 || hash(body) !== receipt.bodySha256) throw new Error('PURCHASE_BODY_INVALID');
  const event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (event.id !== receipt.eventId || event.sport_key !== 'basketball_nba') throw new Error('PURCHASE_EVENT_INVALID');
  return { eventId: event.id, gameId: plan.games[0].gameId, observedAt: receipt.bodyCompletedAt };
}

async function redisGet(credentials, key) {
  const response = await fetch(credentials.url, { method: 'POST', headers: { authorization: `Bearer ${credentials.token}`,
    'content-type': 'application/json' }, body: JSON.stringify(['GET', prefix + key]), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`REDIS_READ_FAILED_${response.status}`);
  const payload = await response.json();
  if (payload.error || payload.result != null && typeof payload.result !== 'string') throw new Error('REDIS_READ_FAILED');
  return payload.result == null ? null : { raw: payload.result, value: JSON.parse(payload.result) };
}

export async function recover({ credentials, blob, directory, scope = { runId, plan: expectedPlan, receipt: expectedReceipt } }) {
  if (!scope || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(scope.runId)
    || !/^[a-f0-9]{64}$/.test(scope.plan) || !/^[a-f0-9]{64}$/.test(scope.receipt)) throw new Error('PURCHASE_SCOPE_INVALID');
  const manifestRecord = await redisGet(credentials, `nba:prediction:v1:hosted-acquisition:${scope.runId}`);
  const indexRecord = await redisGet(credentials, `nba:purchased-research:run:${scope.runId}`);
  const manifest = manifestRecord?.value;
  const index = indexRecord?.value;
  if (manifest && (manifest.runId !== scope.runId || manifest.planKey !== scope.plan)) throw new Error('MANIFEST_SCOPE_MISMATCH');
  if (index && (index.runId !== scope.runId || index.planKey !== scope.plan || index.receiptKey !== scope.receipt)) throw new Error('INDEX_SCOPE_MISMATCH');
  const evidenceKeys = [...new Set([manifest?.preparedEvidenceKey, index?.publicEvidenceKey].filter(value => value != null))];
  if (evidenceKeys.some(value => typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value))) throw new Error('EVIDENCE_KEY_INVALID');
  const [plan, receipt, ...evidence] = await Promise.all([scope.plan, scope.receipt, ...evidenceKeys].map(key => blob.load(key)));
  const verified = verifyArtifacts(plan, receipt, scope);
  if (evidence.some((bytes, index) => hash(bytes) !== evidenceKeys[index])) throw new Error('EVIDENCE_HASH_MISMATCH');
  await writeFile(join(directory, 'plan.json'), plan, { flag: 'wx', mode: 0o600 });
  await writeFile(join(directory, 'receipt.json'), receipt, { flag: 'wx', mode: 0o600 });
  if (manifestRecord) await writeFile(join(directory, 'manifest.json'), manifestRecord.raw, { flag: 'wx', mode: 0o600 });
  if (indexRecord) await writeFile(join(directory, 'index.json'), indexRecord.raw, { flag: 'wx', mode: 0o600 });
  for (const [index, bytes] of evidence.entries()) await writeFile(join(directory, `evidence-${evidenceKeys[index]}.json`), bytes, { flag: 'wx', mode: 0o600 });
  return { runId: scope.runId, ...verified, planHashVerified: true, receiptHashVerified: true, manifestPresent: Boolean(manifest),
    indexPresent: Boolean(index), manifestSha256: manifestRecord ? hash(Buffer.from(manifestRecord.raw)) : null,
    indexSha256: indexRecord ? hash(Buffer.from(indexRecord.raw)) : null, evidenceKeys, evidenceHashVerified: evidenceKeys.length, directory };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    const credentials = resolvePreviewLedgerCredentials(process.env, endpointHash);
    if (!credentials.ready) throw new Error('PREVIEW_REDIS_CREDENTIALS_UNAVAILABLE');
    const token = process.env.BLOB_READ_WRITE_TOKEN;
    if (!token || token === '[SENSITIVE]' || token === '[REDACTED]') throw new Error('PREVIEW_BLOB_CREDENTIAL_UNAVAILABLE');
    const directory = await mkdtemp(join(tmpdir(), 'deepside-purchased-recovery-'));
    console.log(JSON.stringify(await recover({ credentials, blob: createNBAV1PrivateBlob(), directory })));
  } catch (error) {
    console.error(JSON.stringify({ status: 'BLOCKED', code: error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'RECOVERY_READ_FAILED' }));
    process.exitCode = 1;
  }
}