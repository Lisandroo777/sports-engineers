import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { inspectAcquisitionInventorySafety } from './nba-acquisition-inventory-safety.mjs';

const families = [
  'deepside:odds:auto:v2:account',
  'deepside:odds:auto:v2:day:*',
  'deepside:odds:auto:v2:month:*',
  'deepside:odds:auto:v2:local-event:*',
  'deepside:odds:auto:v2:local-scope:*',
  'deepside:odds:auto:v2:reservation:*',
  'deepside:odds:auto:v2:canary:*',
  'deepside:odds:auto:v2:v1:run:*',
  'deepside:odds:auto:v2:v1:settlement:*',
  'deepside:odds:auto:v2:recurring-date:*',
  'nba:manual:{nba-manual-acquisition}:event:*',
  'nba:manual:{nba-manual-acquisition}:run:*',
  'nba-preview-points-dispatch:v1:*',
  'nba:prediction:v1:acquisition-dispatch:*',
  'nba:prediction:v1:hosted-acquisition:*',
  'nba:prediction:v1:run-receipt:*',
  'nba:prediction:v1:run-receipt-candidate:*',
  'nba:research-receipt:v1:*',
];
const safeHashFields = new Set(['remaining', 'observed', 'spent', 'actual', 'unknown', 'pending',
  'reserved', 'requests', 'budget', 'maxRequests', 'initialized', 'rateWindow', 'rateCount']);
const safeObjectFields = new Set(['version', 'runId', 'planHash', 'eventId', 'pathHash', 'reservationId',
  'dayKey', 'monthKey', 'credits', 'receiptKey', 'cost', 'claimedAt', 'status']);
const digest = value => createHash('sha256').update(value).digest('hex');

function configuration() {
  const source = process.env.KV_REST_API_URL?.trim() || process.env.KV_REST_API_TOKEN?.trim()
    ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
  const rawUrl = process.env[`${source}_URL`]?.trim();
  const token = process.env[`${source}_TOKEN`]?.trim();
  if (!rawUrl || !token || token === '[SENSITIVE]' || token === '[REDACTED]') throw new Error('DURABLE_KV_UNAVAILABLE');
  const endpoint = new URL(rawUrl);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^\/?$/.test(endpoint.pathname)) throw new Error('DURABLE_KV_CONFIGURATION_INVALID');
  let namespace = '';
  if (process.env.VERCEL_ENV === 'preview') {
    const value = process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE ?? '';
    if (!/^[a-z][a-z0-9-]{7,63}$/.test(value)) throw new Error('PREVIEW_NAMESPACE_INVALID');
    namespace = `preview:${value}:`;
  }
  return { source, token, endpoint: endpoint.origin, endpointSHA256: digest(endpoint.origin), namespace };
}

function previewConfiguration() {
  const rawUrl = process.env.DEEPSIDE_SHARED_ACQUISITION_REDIS_URL?.trim();
  const token = process.env.DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN?.trim();
  const namespaceValue = process.env.DEEPSIDE_SHARED_ACQUISITION_PREVIEW_NAMESPACE?.trim();
  if (!rawUrl || !token || token === '[SENSITIVE]' || token === '[REDACTED]') throw new Error('PREVIEW_REDIS_CREDENTIALS_UNAVAILABLE');
  if (!namespaceValue || !/^[a-z][a-z0-9-]{7,63}$/.test(namespaceValue)) throw new Error('PREVIEW_NAMESPACE_INVALID');
  const endpoint = new URL(rawUrl);
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || !/^\/?$/.test(endpoint.pathname)) throw new Error('PREVIEW_REDIS_CONFIGURATION_INVALID');
  return { source: 'SHARED_ACQUISITION_REDIS', token, endpoint: endpoint.origin,
    endpointSHA256: digest(endpoint.origin), appNamespace: `preview:${namespaceValue}:` };
}

async function command(config, args) {
  const scoped = [...args];
  const op = String(args[0]).toUpperCase();
  if (op === 'SCAN') {
    const match = args.indexOf('MATCH');
    if (match < 0 || typeof args[match + 1] !== 'string') throw new Error('SCOPED_SCAN_REQUIRED');
    scoped[match + 1] = `${config.namespace}${args[match + 1]}`;
  } else if (['GET', 'TYPE', 'PTTL', 'HGETALL'].includes(op)) {
    scoped[1] = `${config.namespace}${args[1]}`;
  } else {
    throw new Error('READ_ONLY_COMMAND_REJECTED');
  }
  const response = await fetch(config.endpoint, { method: 'POST', headers: {
    authorization: `Bearer ${config.token}`, 'content-type': 'application/json' }, body: JSON.stringify(scoped), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`REDIS_HTTP_${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error('REDIS_COMMAND_FAILED');
  return body.result;
}

async function scanPattern(config, pattern) {
  let cursor = '0';
  const keys = new Set();
  do {
    const result = await command(config, ['SCAN', cursor, 'MATCH', pattern, 'COUNT', '100']);
    if (!Array.isArray(result) || result.length !== 2 || !Array.isArray(result[1])) throw new Error('REDIS_SCAN_INVALID');
    cursor = String(result[0]);
    for (const physical of result[1]) {
      if (typeof physical !== 'string' || !physical.startsWith(config.namespace)) throw new Error('REDIS_SCAN_SCOPE_VIOLATION');
      keys.add(physical.slice(config.namespace.length));
    }
  } while (cursor !== '0');
  return [...keys].sort();
}

function safeJson(value) {
  try {
    const parsed = JSON.parse(String(value));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { valueType: typeof parsed };
    return Object.fromEntries(Object.entries(parsed).filter(([key, item]) => safeObjectFields.has(key)
      && (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')));
  } catch { return { parseStatus: 'UNREADABLE_OR_NON_JSON' }; }
}

async function inspectKey(config, key) {
  const type = String(await command(config, ['TYPE', key]));
  const ttl = Number(await command(config, ['PTTL', key]));
  const row = { key, type, ttlMs: Number.isSafeInteger(ttl) ? ttl : null };
  if (type === 'hash') {
    const raw = await command(config, ['HGETALL', key]);
    const values = Array.isArray(raw) ? Object.fromEntries(Array.from({ length: Math.floor(raw.length / 2) }, (_, index) => [raw[index * 2], raw[index * 2 + 1]])) : raw;
    row.fields = Object.fromEntries(Object.entries(values ?? {}).filter(([field]) => safeHashFields.has(field))
      .map(([field, value]) => [field, /^-?\d+$/.test(String(value)) ? Number(value) : 'INVALID_NUMERIC_FIELD']));
  } else if (type === 'string' && key.startsWith('deepside:odds:auto:v2:local-event:')) {
    row.reservationId = String(await command(config, ['GET', key]));
  } else if (type === 'string' && key.startsWith('deepside:odds:auto:v2:reservation:')) {
    const value = await command(config, ['GET', key]);
    row.reservedCredits = /^\d+$/.test(String(value)) ? Number(value) : null;
  } else if (type === 'string' && (key.includes(':v1:run:') || key.includes(':v1:settlement:'))) {
    row.safeRecord = safeJson(await command(config, ['GET', key]));
  }
  return row;
}

function localClaims() {
  const directory = join(homedir(), '.deepside', 'nba-acquisition-claims');
  try {
    const info = lstatSync(directory);
    if (info.isSymbolicLink() || !info.isDirectory() || realpathSync(directory) !== directory) return { status: 'UNSAFE_DIRECTORY', count: null };
    const files = readdirSync(directory).filter(name => /^[a-f0-9]{32}\.claim\.json$/.test(name)
      || /^scope-[a-f0-9]{64}\.claim\.json$/.test(name));
    const entries = [];
    for (const filename of files) {
      try {
        const value = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
        entries.push({ filename, eventId: value.eventId ?? null, scopeSha256: value.scopeSha256 ?? null,
          planSha256: value.planSha256 ?? null, claimedAt: value.claimedAt ?? null });
      } catch { entries.push({ filename, status: 'UNREADABLE' }); }
    }
    return { status: 'COMPLETE_LOCAL_MACHINE_ONLY', count: files.length, entries };
  } catch (error) {
    return error?.code === 'ENOENT' ? { status: 'NOT_PRESENT_LOCAL_MACHINE_ONLY', count: 0, entries: [] }
      : { status: 'UNAVAILABLE', count: null };
  }
}

function walkForLedgers(root, maxDepth = 7) {
  const found = [];
  let realRoot;
  try { realRoot = realpathSync(root); } catch { return found; }
  const visit = (directory, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try { entries = readdirSync(directory, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isFile() && entry.name === 'nba-acquisition-ledger.jsonl') found.push(full);
      else if (entry.isDirectory()) {
        try { if (realpathSync(full).startsWith(realRoot + '/')) visit(full, depth + 1); } catch {}
      }
    }
  };
  visit(realRoot, 0);
  return found;
}

function verifyLocalLedgers(redisEventIds) {
  const roots = ['/private/tmp', join(process.cwd(), 'reports', '.controlled-nba-executions')];
  const files = [...new Set(roots.flatMap(root => walkForLedgers(root)))];
  const ledgers = [];
  for (const file of files) {
    const directory = file.slice(0, -'/nba-acquisition-ledger.jsonl'.length);
    let previousHash = '0'.repeat(64);
    let chainValid = true;
    let plan;
    const events = new Map();
    let recordCount = 0;
    try {
      const text = readFileSync(file, 'utf8');
      if (!text.endsWith('\n')) chainValid = false;
      for (const line of text.trimEnd().split('\n')) {
        recordCount += 1;
        const row = JSON.parse(line);
        const unsigned = { previousHash: row.previousHash, action: row.action };
        if (row.previousHash !== previousHash || row.hash !== digest(JSON.stringify(unsigned))) chainValid = false;
        previousHash = row.hash;
        const action = row.action;
        if (action?.type === 'init') {
          plan = action.plan;
          if (!plan || digest(JSON.stringify((({ planSha256, ...rest }) => rest)(plan))) !== plan.planSha256) chainValid = false;
          for (const game of plan?.games ?? []) events.set(game.eventId, { eventId: game.eventId, gameId: game.gameId,
            expectedCredits: game.expectedCredits, actions: [], receiptFileMatches: false });
        } else if (action?.type === 'stop') {
          chainValid = chainValid && typeof action.reason === 'string';
        } else if (action?.eventId && events.has(action.eventId)) {
          const event = events.get(action.eventId);
          event.actions.push(action.type);
          if (action.type === 'receipt') {
            event.actualCredits = action.actualCredits;
            event.httpStatus = action.httpStatus;
            event.bodySha256 = action.bodySha256;
            try {
              const providerPath = join(directory, `${action.eventId}.provider-response.json`);
              const stored = JSON.parse(readFileSync(providerPath, 'utf8'));
              const body = Buffer.from(stored.bodyBase64, 'base64');
              event.receiptFileMatches = stored.eventId === action.eventId && stored.planSha256 === plan?.planSha256
                && stored.requestPath === action.requestPath && stored.httpStatus === action.httpStatus
                && stored.actualCredits === action.actualCredits && stored.bodySha256 === action.bodySha256
                && digest(body) === action.bodySha256;
            } catch { event.receiptFileMatches = false; }
          }
        }
      }
      ledgers.push({ directoryName: directory.split('/').at(-1), slateDate: plan?.slateDate ?? null,
        planSha256: plan?.planSha256 ?? null, scopeSha256: plan?.approvalScope?.scopeSha256 ?? null,
        chainValid, recordCount, expectedCredits: plan?.expectedCredits ?? null,
        events: [...events.values()], redisClaimedEventIds: [...events.keys()].filter(eventId => redisEventIds.has(eventId)),
        ledgerEventsWithoutRedisClaim: [...events.keys()].filter(eventId => !redisEventIds.has(eventId)) });
    } catch { ledgers.push({ directoryName: directory.split('/').at(-1), status: 'UNREADABLE_OR_INVALID' }); }
  }
  const ledgerEventIds = new Set(ledgers.flatMap(ledger => ledger.events?.map(event => event.eventId) ?? []));
  return { ledgerFilesFound: files.length, ledgers,
    filesystemClaimsWithoutLedger: localClaims().entries?.filter(entry => entry.eventId && !ledgerEventIds.has(entry.eventId)) ?? [] };
}

try {
  const comparePreview = process.argv.includes('--compare-preview');
  if (process.argv.slice(2).some(argument => argument !== '--compare-preview')) throw new Error('INVENTORY_ARGUMENT_INVALID');
  const localConfig = configuration();
  const configs = [{ role: 'local-app-history', ...localConfig }];
  if (comparePreview) {
    const shared = previewConfiguration();
    configs.push({ role: 'local-shared-ledger', ...shared, namespace: '' });
    configs.push({ role: 'preview-shared-ledger', ...shared, namespace: '' });
    configs.push({ role: 'preview-prefixed-history', ...shared, namespace: shared.appNamespace });
  }
  const startedAt = new Date().toISOString();
  const stores = [];
  for (const config of configs) {
    const scanned = {};
    const keys = new Set();
    for (const pattern of families) {
      scanned[pattern] = await scanPattern(config, pattern);
      for (const key of scanned[pattern]) keys.add(key);
    }
    const records = [];
    for (const key of [...keys].sort()) records.push(await inspectKey(config, key));
    const account = records.find(row => row.key === 'deepside:odds:auto:v2:account') ?? null;
    stores.push({ role: config.role, source: config.source, endpointSHA256: config.endpointSHA256,
      namespace: config.namespace, scannedPatterns: Object.fromEntries(Object.entries(scanned)
        .map(([pattern, matches]) => [pattern, { count: matches.length }])), account, records });
  }
  const byRole = Object.fromEntries(stores.map(store => [store.role, store]));
  const eventClaims = store => (store?.records ?? []).filter(record => record.key.startsWith('deepside:odds:auto:v2:local-event:'))
    .map(record => record.key.slice('deepside:odds:auto:v2:local-event:'.length)).sort();
  const localEvents = eventClaims(byRole['local-app-history']);
  const sharedLedgerEvents = eventClaims(byRole['local-shared-ledger']);
  const previewRuntimeEvents = eventClaims(byRole['preview-shared-ledger']);
  const previewLegacyEvents = eventClaims(byRole['preview-prefixed-history']);
  const filesystem = localClaims();
  const localLedgerVerification = verifyLocalLedgers(new Set([...localEvents, ...sharedLedgerEvents]));
  const filesystemEventIds = (filesystem.entries ?? []).map(entry => entry.eventId).filter(Boolean);
  const overlapping = (first, second) => [...new Set(first)].filter(eventId => new Set(second).has(eventId)).sort();
  const localToPreviewLegacyOverlap = overlapping(localEvents, previewLegacyEvents);
  const sharedToPreviewLegacyOverlap = overlapping(sharedLedgerEvents, previewLegacyEvents);
  const combinedEvents = new Set([...localEvents, ...sharedLedgerEvents, ...previewRuntimeEvents, ...previewLegacyEvents]);
  const uniqueStores = [...new Map(stores.map(store => [`${store.endpointSHA256}|${store.namespace}`, store])).values()];
  const pendingCredits = uniqueStores.reduce((sum, store) => sum + (store.account?.fields?.pending ?? 0), 0);
  const unresolvedValues = uniqueStores.reduce((sum, store) => sum + (store.account?.fields?.unknown ?? 0), 0);
  const safety = inspectAcquisitionInventorySafety(stores);
  const reconciliationReasons = [...safety.reasons];
  if (!comparePreview) reconciliationReasons.push('PREVIEW_INVENTORY_NOT_CONFIGURED');
  if (comparePreview && !byRole['local-shared-ledger']?.endpointSHA256) reconciliationReasons.push('LOCAL_SHARED_LEDGER_UNAVAILABLE');
  if (comparePreview && byRole['local-shared-ledger']?.endpointSHA256 !== byRole['preview-shared-ledger']?.endpointSHA256) {
    reconciliationReasons.push('SHARED_LEDGER_ENDPOINT_MISMATCH');
  }
  if (localToPreviewLegacyOverlap.length || sharedToPreviewLegacyOverlap.length) reconciliationReasons.push('CROSS_NAMESPACE_EVENT_OVERLAP');
  if (pendingCredits !== 0 || unresolvedValues !== 0) reconciliationReasons.push('PENDING_OR_UNKNOWN_CREDITS');
  if (localLedgerVerification.filesystemClaimsWithoutLedger.length) reconciliationReasons.push('FILESYSTEM_CLAIMS_WITHOUT_LEDGER');
  reconciliationReasons.push('PROVIDER_BILLING_AUDIT_NOT_INCLUDED');
  console.log(JSON.stringify({ schema: 'deepside-nba-read-only-acquisition-inventory/2',
    observedAt: startedAt, completedAt: new Date().toISOString(), inventoryStatus: 'COMPLETE_FOR_CONFIGURED_STORES',
    reconciliationStatus: reconciliationReasons.length ? 'UNRESOLVED' : 'READY_FOR_OWNER_REVIEW',
    reconciliationReasons: [...new Set(reconciliationReasons)], safety,
    stores, comparison: { localAppEndpointSHA256: byRole['local-app-history']?.endpointSHA256 ?? null,
      sharedLedgerEndpointSHA256: byRole['local-shared-ledger']?.endpointSHA256 ?? null,
      previewRuntimeEndpointSHA256: byRole['preview-shared-ledger']?.endpointSHA256 ?? null,
      localSharedEndpointMatchesPreviewRuntime: Boolean(byRole['local-shared-ledger']
        && byRole['local-shared-ledger'].endpointSHA256 === byRole['preview-shared-ledger']?.endpointSHA256),
      localApplicationEventClaimCount: localEvents.length,
      sharedLedgerEventClaimCount: sharedLedgerEvents.length,
      previewRuntimeLedgerEventClaimCount: previewRuntimeEvents.length,
      previewPrefixedHistoricalEventClaimCount: previewLegacyEvents.length,
      localToPreviewLegacyOverlappingEventClaimCount: localToPreviewLegacyOverlap.length,
      localToPreviewLegacyOverlappingEventIds: localToPreviewLegacyOverlap,
      sharedToPreviewLegacyOverlappingEventClaimCount: sharedToPreviewLegacyOverlap.length,
      sharedToPreviewLegacyOverlappingEventIds: sharedToPreviewLegacyOverlap,
      combinedEventClaimCount: combinedEvents.size, accountPendingCredits: pendingCredits,
      accountUnknownCredits: unresolvedValues,
      filesystemEventClaimsNotInEitherStore: filesystemEventIds.filter(eventId => !combinedEvents.has(eventId)).sort() },
    localFilesystemClaims: filesystem, localLedgerVerification, providerAudit: 'NOT_INCLUDED',
    limitations: ['Inventory is read-only and SCAN is not an atomic snapshot.',
      'Absence is NOT_OBSERVED, not proof of no purchase.', 'Provider account request history and other operators/stores are not included.',
      'Do not merge balances or switch authority until overlapping claims and billing history are reconciled.'] }));
} catch (error) {
  const code = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'INVENTORY_FAILED';
  console.error(JSON.stringify({ schema: 'deepside-nba-read-only-acquisition-inventory/1', status: 'UNRESOLVED', code }));
  process.exitCode = 1;
}
