import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const digest = value => createHash('sha256').update(value).digest('hex');
const hashPattern = /^[a-f0-9]{64}$/;
const eventPattern = /^[a-f0-9]{32}$/;
const patterns = ['ledger', 'local-events', 'manual-events', 'preview-points', 'v1-dispatch', 'hosted-manifests',
  'run-receipts', 'receipt-candidates', 'reservations', 'blob-objects', 'provider-history'];

export function verifyNBAReconciliation({ planBytes, inventoryBytes, evidence }, now = Date.now()) {
  const problems = new Set();
  let plan;
  let inventory;
  try { plan = JSON.parse(planBytes.toString('utf8')); inventory = JSON.parse(inventoryBytes.toString('utf8')); }
  catch { throw new Error('RECONCILIATION_JSON_INVALID'); }
  if (!plan || !Array.isArray(plan.games) || !plan.games.length || !hashPattern.test(plan.planSha256 ?? '')
    || !hashPattern.test(plan.approvalScope?.scopeSha256 ?? '')) throw new Error('RECONCILIATION_PLAN_INVALID');
  const { planSha256, ...unsigned } = plan;
  if (digest(JSON.stringify(unsigned)) !== planSha256) throw new Error('RECONCILIATION_PLAN_HASH_MISMATCH');
  const eventIds = plan.games.map(game => game.eventId);
  if (eventIds.some(eventId => !eventPattern.test(eventId)) || new Set(eventIds).size !== eventIds.length) {
    throw new Error('RECONCILIATION_PLAN_INVALID');
  }
  if (!inventory || inventory.schema !== 'deepside-nba-reconciliation-inventory/1'
    || inventory.planSha256 !== planSha256 || inventory.scopeSha256 !== plan.approvalScope.scopeSha256
    || !Array.isArray(inventory.events) || inventory.events.length !== eventIds.length
    || !Array.isArray(inventory.sources) || !inventory.sources.length) throw new Error('RECONCILIATION_SCOPE_MISMATCH');
  const observed = Date.parse(inventory.observedAt);
  if (!Number.isFinite(observed) || observed > now || now - observed > 300000) problems.add('INVENTORY_STALE_OR_FUTURE');
  if (new Set(inventory.events.map(event => event.eventId)).size !== eventIds.length
    || inventory.events.some(event => !eventIds.includes(event.eventId))) throw new Error('RECONCILIATION_EVENT_MISMATCH');
  for (const source of inventory.sources) {
    if (!source || typeof source.id !== 'string' || !source.id || !hashPattern.test(source.sha256 ?? '')) {
      throw new Error('RECONCILIATION_SOURCE_INVALID');
    }
    const bytes = evidence.get(source.id);
    if (!(bytes instanceof Uint8Array) || digest(bytes) !== source.sha256) problems.add('SOURCE_MISSING_OR_HASH_MISMATCH');
    if (source.authenticity !== 'INDEPENDENTLY_VERIFIED') problems.add('SOURCE_AUTHENTICITY_UNVERIFIED');
  }
  if (!Array.isArray(inventory.coverage) || patterns.some(pattern => !inventory.coverage.some(row => row?.kind === pattern
    && row.status === 'COMPLETE' && Array.isArray(row.sourceIds) && row.sourceIds.length
    && row.sourceIds.every(id => inventory.sources.some(source => source.id === id))))) problems.add('COVERAGE_INCOMPLETE');
  if (!Array.isArray(inventory.stores) || !inventory.stores.some(store => store?.role === 'local')
    || !inventory.stores.some(store => store?.role === 'preview')
    || inventory.stores.some(store => !hashPattern.test(store?.endpointSha256 ?? '') || typeof store.namespace !== 'string'
      || store.scan !== 'COMPLETE')) problems.add('STORE_COVERAGE_INCOMPLETE');
  for (const event of inventory.events) {
    if (event.claimStatus !== 'NOT_OBSERVED' || event.pendingCredits !== 0 || event.unknownCredits !== 0
      || event.priorOverlappingRequests !== 0) problems.add('EVENT_HISTORY_UNRESOLVED');
  }
  if (inventory.providerAudit?.coverage !== 'COMPLETE' || inventory.providerAudit?.overlappingRequests !== 0
    || !inventory.sources.some(source => source.id === inventory.providerAudit?.sourceId)) problems.add('PROVIDER_AUDIT_INCOMPLETE');
  problems.add('SOURCE_ATTESTATION_TRUST_NOT_CONFIGURED');
  problems.add('CROSS_PATH_ATOMIC_CLAIM_NOT_ESTABLISHED');
  return { status: 'UNRESOLVED', readyForFreshAcquisition: false, planSha256, scopeSha256: plan.approvalScope.scopeSha256,
    eventIds, inventorySha256: digest(inventoryBytes), evidenceChecks: problems.size, reasons: [...problems].sort() };
}

export function readReconciliationEvidence(inventory, directory) {
  const evidence = new Map();
  if (!Array.isArray(inventory?.sources)) return evidence;
  for (const source of inventory.sources) {
    if (typeof source?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(source.id)
      || evidence.has(source.id)) throw new Error('RECONCILIATION_SOURCE_INVALID');
    try { evidence.set(source.id, readFileSync(path.join(directory, `${source.id}.json`))); } catch { }
  }
  return evidence;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [planFile, inventoryFile, evidenceDirectory] = process.argv.slice(2);
    if (process.argv.length !== 5 || [planFile, inventoryFile, evidenceDirectory].some(value => !path.isAbsolute(value))) {
      throw new Error('RECONCILIATION_ABSOLUTE_PATHS_REQUIRED');
    }
    const planBytes = readFileSync(planFile);
    const inventoryBytes = readFileSync(inventoryFile);
    const inventory = JSON.parse(inventoryBytes.toString('utf8'));
    console.log(JSON.stringify(verifyNBAReconciliation({ planBytes, inventoryBytes,
      evidence: readReconciliationEvidence(inventory, evidenceDirectory) })));
  } catch (error) {
    const code = error instanceof Error && /^RECONCILIATION_[A-Z_]+$/.test(error.message) ? error.message : 'RECONCILIATION_FAILED';
    console.error(JSON.stringify({ status: 'UNRESOLVED', readyForFreshAcquisition: false, code }));
    process.exitCode = 1;
  }
}