import { createHash } from 'node:crypto';
import { reserveV1DailyCredits, settleV1DailyCredits,
  createV1RunSettlementVerifier, recordProviderRemaining } from '../../odds/autoRefreshLedger';
import { assertNotCacheOnlyOddsRequest } from '../../odds/client';
import { kvEval, kvEvalReadOnly } from '../../storage/kv';
import { createV1SingleGamePreflight } from './v1SingleGamePreflight';
import { archiveV1CanonicalPlanBundle, claimV1CanonicalPlanDispatch, signV1CanonicalPlanBundle, verifyV1CanonicalPlanBundle } from './v1CanonicalPlanBundle';
import { produceV1DiscoveryEvidence } from './v1DiscoveryProducer';
import { captureV1HostedReceipt, type V1ReceiptArchive } from './v1HostedReceiptCapture';
import { beginV1RunReceipt, captureV1RunReference, createV1DiscoverableReceiptArchive, settleV1RunReference } from './v1RunReceiptReference';
import { readV1AcquisitionReceipt } from './v1SingleGameReceipt';
import { NBA_RESEARCH_MINIMUM_QUOTE_VALIDITY_MS, nbaResearchReceiptKey, type NBAResearchReceipt } from './researchReceipt';
import { createManualRunStageTracker, recordManualRunFailure, type ManualRunStage } from '../manualRunDiagnostics';
import { savePermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { nbaFullSlatePlanToken } from './researchPreflight';
import { v1AcquisitionDateKey } from './v1AcquisitionRecovery';
import { readV1AcquisitionHistory, readV1RetainedReceipts } from './v1RetainedReceipts';
import { assertV1BoundedFreshAcquisitionScope, resolveV1BoundedFreshCapture } from './v1BoundedFreshCapture';
import { assertV1AcquisitionConsistencyProven } from './v1AcquisitionConsistencyGate';

type PreflightDependencies = Parameters<typeof createV1SingleGamePreflight>[0];
type PreflightInput = Parameters<ReturnType<typeof createV1SingleGamePreflight>>[0];
type Preflight = Awaited<ReturnType<ReturnType<typeof createV1SingleGamePreflight>>>;

async function prepareV1HostedAcquisition(input: PreflightInput, dependencies: PreflightDependencies,
  secret: string, authorize: (preflight: Readonly<Preflight>) => Promise<string>) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  const request = structuredClone(input);
  const preflight = createV1SingleGamePreflight(dependencies);
  const first = await preflight(request);
  const grant = await authorize(structuredClone(first));
  const current = await preflight(request);
  if (JSON.stringify(first.preflight) !== JSON.stringify(current.preflight)
    || JSON.stringify(first.schedule) !== JSON.stringify(current.schedule)
    || JSON.stringify(first.sourceEvent) !== JSON.stringify(current.sourceEvent)
    || first.requestPath !== current.requestPath || first.cost !== current.cost
    || first.conservativeCutoff !== current.conservativeCutoff) throw new Error('V1_HOSTED_PREFLIGHT_CHANGED');
  const bundle = signV1CanonicalPlanBundle({ ...current, grantToken: grant, secret });
  return { current, bundle };
}

type DiscoveryAuthorization = Parameters<typeof produceV1DiscoveryEvidence>[0];
type Dependencies = Readonly<{
  archive: V1ReceiptArchive;
  discoveryOperatorSecret: string;
  discoverySecret: string;
  operatorSecret: string;
  apiKey: string;
  authorize: (preflight: Readonly<Preflight>) => Promise<string>;
  discoveryDispatch: (request: Request) => Promise<Response>;
  dispatch: (request: Request) => Promise<Response>;
  prepareResearch?: (preflight: Readonly<Preflight>) => Promise<string | void>;
  preparedPreflight?: (input: PreflightInput) => Promise<{ current: Preflight; discoveryKey: string; sourceHash: string; expiresAt: number }>;
  diagnostics?: boolean;
}>;

const manifestScript = `-- nba-v1-hosted-acquisition-manifest
if redis.call('EXISTS', KEYS[1]) ~= 0 then return 'CONFLICT' end
local kind = redis.call('TYPE', KEYS[2]).ok
if kind ~= 'none' and (kind ~= 'set' or redis.call('PTTL', KEYS[2]) ~= -1) then return 'INVALID_INDEX' end
if kind == 'set' and redis.call('SISMEMBER', KEYS[2], ARGV[2]) ~= 0 then return 'CONFLICT' end
if not redis.call('SET', KEYS[1], ARGV[1], 'NX') then return 'CONFLICT' end
redis.call('SADD', KEYS[2], ARGV[2])
return 'CREATED'`;

export async function readV1CachedResearchReceipt(eventId: string): Promise<{ status: 'found'; receipt: NBAResearchReceipt } | { status: 'missing' }> {
  const key = nbaResearchReceiptKey(eventId);
  const cacheKey = `odds-cache:${createHash('sha1').update(key).digest('hex')}`;
  const raw = await kvEvalReadOnly<unknown>(`local value = redis.call('GET', KEYS[1])
if not value then return false end
if redis.call('PTTL', KEYS[1]) ~= -1 then return redis.error_reply('V1_CACHE_EXPIRING') end
return value`, [cacheKey], []);
  if (raw === null || raw === false) return { status: 'missing' };
  if (typeof raw !== 'string' || raw.length > 2_000_000) throw new Error('V1_CACHE_INVALID');
  let entry: { key?: unknown; data?: NBAResearchReceipt; cachedAt?: unknown; expiresAt?: unknown };
  try { entry = JSON.parse(raw); } catch { throw new Error('V1_CACHE_INVALID'); }
  if (!entry || entry.key !== key || !entry.data || typeof entry.data !== 'object'
    || !Number.isSafeInteger(entry.cachedAt) || !Number.isSafeInteger(entry.expiresAt)) throw new Error('V1_CACHE_INVALID');
  return { status: 'found', receipt: entry.data };
}

function containsSecret(value: unknown, secrets: string[]): boolean {
  if (typeof value === 'string') {
    let decoded = value;
    try { decoded = decodeURIComponent(value); } catch { }
    return secrets.some(secret => value.includes(secret) || decoded.includes(secret)
      || value.includes(Buffer.from(secret).toString('base64')) || decoded.includes(Buffer.from(secret).toString('base64')));
  }
  if (Array.isArray(value)) return value.some(item => containsSecret(item, secrets));
  if (value && typeof value === 'object') return Object.entries(value).some(([key, item]) =>
    /^(api[_-]?key|authorization|access[_-]?token|password|secret)$/i.test(key)
    || containsSecret(key, secrets) || containsSecret(item, secrets));
  return false;
}

function capturesAllMarkets(refreshMarkets: readonly string[], markets: readonly string[]): boolean {
  const captured = new Set(refreshMarkets);
  return captured.size === markets.length && markets.every(market => captured.has(market));
}

export function createV1HostedAcquisition(dependencies: Dependencies) {
  if (typeof window !== 'undefined') throw new Error('V1_HOSTED_SERVER_ONLY');
  const { archive, discoveryOperatorSecret, discoverySecret, operatorSecret, apiKey,
    authorize, discoveryDispatch, dispatch } = dependencies;
  const redis = { execute: (script: string, keys: string[], args: string[]) => kvEval(script, keys, args) };
  return async (input: PreflightInput & { runId: string; discoveryAuthorization: DiscoveryAuthorization }) => {
    let stage = 'INPUT';
    let diagnostics: ReturnType<typeof createManualRunStageTracker> | null = null;
    async function enter(next: ManualRunStage) {
      stage = next;
      await diagnostics?.enter(next);
    }
    try {
      assertNotCacheOnlyOddsRequest();
      // Hosted acquisition has its own transport and does not go through the
      // general odds client. Do not consume grants, write diagnostics, or claim
      // discovery/credits while independent writers lack a universal fence.
      assertV1AcquisitionConsistencyProven();
      diagnostics = dependencies.diagnostics ? createManualRunStageTracker(input?.runId) : null;
      resolveV1BoundedFreshCapture();
      if (!input || Object.keys(input).some(key => !['runId', 'discoveryAuthorization', 'date', 'gameId', 'markets', 'refreshPreviouslyPurchasedMarkets'].includes(key))) throw new Error('INVALID');
      const { runId, discoveryAuthorization, date, gameId, markets, refreshPreviouslyPurchasedMarkets } = structuredClone(input);
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(runId)
        || !/^[a-zA-Z0-9_-]{16,256}$/.test(apiKey)) throw new Error('INVALID');
      assertV1BoundedFreshAcquisitionScope(date, gameId);
      await enter('DISCOVERY');
      const prepared = await dependencies.preparedPreflight?.({ date, gameId, markets });
      const selectedGames = prepared?.current.preflight.games.filter(game => game.gameId === gameId);
      if (prepared && (!Number.isFinite(prepared.expiresAt) || Date.now() >= prepared.expiresAt
        || prepared.current.preflight.date !== date || selectedGames?.length !== 1
        || selectedGames[0].eventId !== prepared.current.eventId
        || nbaFullSlatePlanToken(prepared.current.preflight) !== prepared.current.planToken
        || JSON.stringify([...prepared.current.preflight.markets].sort()) !== JSON.stringify([...markets].sort())
        || !/^[a-f0-9]{64}$/.test(prepared.sourceHash) || !/^[a-f0-9]{64}$/.test(prepared.discoveryKey))) {
        throw new Error('PREPARATION_SCOPE_INVALID');
      }
      const preparedGame = selectedGames?.[0];
      if (prepared && preparedGame && !capturesAllMarkets(preparedGame.refreshMarkets, prepared.current.preflight.markets)
        && (!('custodyDigest' in preparedGame) || typeof preparedGame.custodyDigest !== 'string'
          || !/^[a-f0-9]{64}$/.test(preparedGame.custodyDigest))) {
        throw new Error('V1_PREFLIGHT_RETAINED_MARKETS_UNSUPPORTED');
      }
      const discovery = prepared ? { key: prepared.discoveryKey } : await produceV1DiscoveryEvidence(discoveryAuthorization, { operatorSecret: discoveryOperatorSecret,
        evidenceSecret: discoverySecret, apiKey, redis, archive, dispatch: discoveryDispatch });
      await enter('PROVIDER_OBSERVATION');
      if (!prepared) {
        const remaining = 'providerRemaining' in discovery ? discovery.providerRemaining : undefined;
        if (remaining === undefined) throw new Error('BALANCE_UNAVAILABLE');
        await recordProviderRemaining(remaining);
      }
      await enter('PREFLIGHT');
      const { current, bundle } = prepared ? { current: prepared.current,
        bundle: signV1CanonicalPlanBundle({ ...prepared.current, grantToken: await authorize(structuredClone(prepared.current)), secret: operatorSecret }) }
        : await prepareV1HostedAcquisition({ date, gameId, markets, ...(refreshPreviouslyPurchasedMarkets === undefined ? {} : { refreshPreviouslyPurchasedMarkets }) },
        { evidenceArchive: archive, discoveryKey: discovery.key, discoverySecret, readReceipt: readV1CachedResearchReceipt,
          readRetained: scope => readV1RetainedReceipts({ ...scope, archive }),
          readHistory: scope => readV1AcquisitionHistory({ ...scope, archive }) }, operatorSecret, authorize);
      const selected = current.preflight.games.find(game => game.gameId === gameId && game.eventId === current.eventId);
      if (!selected || prepared && !capturesAllMarkets(selected.refreshMarkets, current.preflight.markets)
        && (!('custodyDigest' in selected) || typeof selected.custodyDigest !== 'string'
          || !/^[a-f0-9]{64}$/.test(selected.custodyDigest))) {
        throw new Error('V1_PREFLIGHT_RETAINED_MARKETS_UNSUPPORTED');
      }
      if (prepared) {
        const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(current.planBytes));
        if (JSON.stringify([...(refreshPreviouslyPurchasedMarkets ?? [])].sort())
          !== JSON.stringify(plan.custody?.refreshPreviouslyPurchasedMarkets ?? [])) throw new Error('PREPARATION_SCOPE_INVALID');
      }
      await enter('PUBLIC_RESEARCH_PREPARATION');
      const preparedEvidenceKey = prepared ? prepared.sourceHash : await dependencies.prepareResearch?.(current);
      if (typeof preparedEvidenceKey !== 'string' || !/^[a-f0-9]{64}$/.test(preparedEvidenceKey)) throw new Error('PREPARED_EVIDENCE_HASH_INVALID');
      const bytes = await archive.read(preparedEvidenceKey);
      if (!(bytes instanceof Uint8Array) || createHash('sha256').update(bytes).digest('hex') !== preparedEvidenceKey) {
        throw new Error('PREPARED_EVIDENCE_READBACK_FAILED');
      }
      await enter('ARCHIVE');
      const stored = await archiveV1CanonicalPlanBundle(archive, bundle, operatorSecret, current);
      assertV1AcquisitionConsistencyProven(stored.eventId);
      const testAuthorization = stored.authorization.testAuthorization;
      if (!testAuthorization) throw new Error('V1_TEST_AUTHORIZATION_REQUIRED');
      const approved = { runId, planKey: stored.planKey, planHash: stored.planHash,
        eventId: stored.eventId, requestPath: stored.requestPath };
      const binding = { runId, reservationId: runId, planHash: stored.planHash, eventId: stored.eventId,
        pathHash: createHash('sha256').update(stored.requestPath).digest('hex') };
      await enter('MANIFEST');
      const manifest = JSON.stringify({ version: 1, runId, slateDate: date, gameId, bundleKey: stored.bundleKey, discoveryKey: discovery.key,
        planKey: stored.planKey, planHash: stored.planHash, eventId: stored.eventId, pathHash: binding.pathHash,
        ...(preparedEvidenceKey ? { preparedEvidenceKey } : {}) });
      if (await redis.execute(manifestScript,
        [`nba:prediction:v1:hosted-acquisition:${runId}`, v1AcquisitionDateKey(date)], [manifest, runId]) !== 'CREATED') throw new Error('CONFLICT');
      await enter('REFERENCE');
      await beginV1RunReceipt(redis, archive, approved);
      await enter('RESERVE');
      if (prepared && Date.now() >= prepared.expiresAt) throw new Error('PREPARATION_EXPIRED');
      let previousSettlement;
      if (stored.plan.custody !== undefined) {
        const custody = stored.plan.custody as { previous: Awaited<ReturnType<typeof readV1AcquisitionHistory>>['previous'];
          purchasedMarkets: string[]; runIds: string[]; retainedReceipts: Array<{ runId: string; planKey: string; receiptKey: string; markets: string[] }> };
        const history = await readV1AcquisitionHistory({ date, gameId, eventId: stored.eventId, archive });
        if (!custody || JSON.stringify(history.previous) !== JSON.stringify(custody.previous)
          || JSON.stringify(history.purchasedMarkets) !== JSON.stringify(custody.purchasedMarkets)
          || JSON.stringify(history.runIds) !== JSON.stringify(custody.runIds)) {
          throw new Error('V1_ACQUISITION_HISTORY_CHANGED');
        }
        if (custody.retainedReceipts.length) {
          const retained = await readV1RetainedReceipts({ date, gameId, eventId: stored.eventId, markets, archive });
          if (JSON.stringify(retained.sources) !== JSON.stringify(custody.retainedReceipts)) {
            throw new Error('V1_RETAINED_RECEIPT_CHANGED');
          }
        }
        previousSettlement = history.previous ?? undefined;
      }
      const reserved = await reserveV1DailyCredits(stored.cost, binding, { previousSettlement,
        localScope: { scopeSha256: stored.planToken, eventId: stored.eventId,
          maxCredits: stored.authorization.maxCredits, maxRequests: stored.authorization.maxRequests, parallelV1: true,
          testAuthorization } });
      if (reserved.state !== 'CREATED') throw new Error('EXISTING');
      await enter('CLAIM');
      await claimV1CanonicalPlanDispatch({ archive, redis, bundleKey: stored.bundleKey, secret: operatorSecret, current });
      await enter('CAPTURE');
      const url = new URL(`https://api.the-odds-api.com${stored.requestPath}`);
      url.searchParams.set('apiKey', apiKey);
      const discoverable = createV1DiscoverableReceiptArchive(redis, archive, approved);
      const receiptArchive: V1ReceiptArchive = { ...discoverable, async save(key, bytes) {
        const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        const body = Buffer.from(envelope.bodyBase64, 'base64').toString('utf8');
        const secrets = [apiKey, operatorSecret, discoveryOperatorSecret, discoverySecret];
        if (containsSecret(body, secrets)) throw new Error('SECRET');
        let parsed: unknown;
        try { parsed = JSON.parse(body); } catch { parsed = null; }
        if (containsSecret(parsed, secrets)) throw new Error('SECRET');
        return discoverable.save(key, bytes);
      } };
      async function verifyRetainedSources() {
        if (stored.plan.custody === undefined) return;
        const custody = stored.plan.custody as { retainedReceipts: Array<{ runId: string; planKey: string; receiptKey: string; markets: string[] }> };
        if (!custody.retainedReceipts.length) return;
        const retained = await readV1RetainedReceipts({ date, gameId, eventId: stored.eventId, markets, archive });
        if (JSON.stringify(retained.sources) !== JSON.stringify(custody.retainedReceipts)) throw new Error('V1_RETAINED_RECEIPT_CHANGED');
      }
      const captured = await captureV1HostedReceipt({ approved, eventId: stored.eventId, planHash: stored.planHash,
        url: url.toString(), archive: receiptArchive,
        dispatch: async request => {
          assertNotCacheOnlyOddsRequest();
          verifyV1CanonicalPlanBundle(bundle, operatorSecret, current);
          await verifyRetainedSources();
          if (prepared && Date.now() >= prepared.expiresAt) throw new Error('PREPARATION_EXPIRED');
          if (Date.now() >= Date.parse(current.conservativeCutoff)) throw new Error('CUTOFF');
          assertV1AcquisitionConsistencyProven(stored.eventId);
          return dispatch(new Request(request, { signal: AbortSignal.timeout(45000) }));
        } });
      await enter('REFERENCE_CAPTURE');
      await captureV1RunReference(redis, archive, approved, captured.key);
      const last = captured.cost.headers['x-requests-last'];
      const actual = last != null && !captured.cost.invalidHeaders.length && Number.isSafeInteger(Number(last)) ? Number(last) : null;
      await enter('SETTLEMENT');
      await settleV1DailyCredits(reserved.reservation, binding, captured.key, actual);
      if (actual === null) throw new Error('UNKNOWN_COST');
      if (actual > stored.cost) throw new Error('COST_EXCEEDED');
      await settleV1RunReference(redis, archive, approved, captured.key, createV1RunSettlementVerifier(binding));
      await enter('RECEIPT');
      await savePermanentPurchasedResearch({
        version: 1,
        runId,
        gameId,
        eventId: stored.eventId,
        acquisitionDate: date,
        planKey: stored.planKey,
        receiptKey: captured.key,
        cost: actual,
        capturedAt: captured.bodyCompletedAt,
        publicEvidenceKey: preparedEvidenceKey ?? null,
        researchStatus: 'INCOMPLETE',
      });
      await readV1AcquisitionReceipt(archive, captured.key, stored.plan, NBA_RESEARCH_MINIMUM_QUOTE_VALIDITY_MS);
      await diagnostics?.finish(true);
      return Object.freeze({ runId, planKey: stored.planKey, receiptKey: captured.key, cost: actual, noRetry: true as const });
    } catch (error) {
      await diagnostics?.finish(false);
      if (diagnostics) await recordManualRunFailure(input?.runId, stage, error);
      if (error instanceof Error && ['V1_RECEIPT_EXPIRED', 'V1_RECEIPT_QUOTES_EXPIRED',
        'V1_RECEIPT_GAME_QUOTES_EXPIRED'].includes(error.message)) {
        throw Object.assign(new Error(error.message, { cause: error }), { noRetry: true });
      }
      throw Object.assign(new Error(`V1_HOSTED_ACQUISITION_FAILED:${stage}`, { cause: error }), { noRetry: true });
    }
  };
}