import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getResearchSession, saveResearchSession } from '../../../../../lib/ai/agent/sessionStore';
import { v1WebsiteSessionFromPublication, publishV1WebsiteResearch, createV1CompletedHistoricalSession } from '../../../../../lib/nba/prediction/v1WebsiteResearch';
import { NBA_FULL_SLATE_MARKETS, NBA_PRIORITY_ACQUISITION_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../../../../../lib/nba/fullSlateScope';
import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';
import { verifyNBAOperatorGrant, NBA_OPERATOR_GRANT_REGIONS } from '../../../../../lib/nba/operatorGrant';
import { authorizeV1DiscoveryForServerOperator, runV1DiscoveryForServerOperator } from '../../../../../lib/nba/prediction/v1DiscoveryProducerServer';
import { createV1HostedAcquisition, readV1CachedResearchReceipt } from '../../../../../lib/nba/prediction/v1HostedAcquisition';
import { assertV1AcquisitionConsistencyProven } from '../../../../../lib/nba/prediction/v1AcquisitionConsistencyGate';
import { createV1SingleGamePreflight } from '../../../../../lib/nba/prediction/v1SingleGamePreflight';
import { inspectNBALocalScopeClaims, NBA_HISTORICAL_ACQUISITION_QUARANTINE, readSharedNBAAcquisitionAuthority, recordProviderRemaining,
  verifyV1LedgerSettlement } from '../../../../../lib/odds/autoRefreshLedger';
import { createNBAV1PrivateBlob } from '../../../../../lib/nba/prediction/v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from '../../../../../lib/nba/prediction/v1ReceiptBlobAdapter';
import { isValidSlateDate } from '../../../../../lib/dateModel';
import { kvEval } from '../../../../../lib/storage/kv';
import { ISOLATED_ACQUISITION_NAMESPACE } from '../../../../../lib/storage/acquisitionNamespace';
import { issueSavedResearchAccess, savedResearchReadCookie } from '../../../../../lib/nba/savedResearchAccess';
import { readManualRunDiagnostics, withManualRunStage, manualRunFailureStage, recordManualRunFailure } from '../../../../../lib/nba/manualRunDiagnostics';
import { prepareNBAStrictPublicEvidence, serializeNBAStrictPublicEvidence, type NBAPreparedPublicEvidence } from '../../../../../lib/finder/nbaPreparedPublicEvidence';
import { requirePreparedAcquisitionReadiness } from '../../../../../lib/nba/prediction/v1PreparedAcquisitionReadiness';
import { createV1ManualPreparationStore } from '../../../../../lib/nba/prediction/v1ManualPreparation';
import { signV1CanonicalPlanBundle } from '../../../../../lib/nba/prediction/v1CanonicalPlanBundle';
import { createManualPreparationProbeStore } from '../../../../../lib/nba/manualPreparationProbe';
import { requireNBAManualAcquisitionOpen } from '../../../../../lib/nba/manualAcquisitionDeadline';
import { resolveV1RunReceipt } from '../../../../../lib/nba/prediction/v1RunReceiptReference';
import { attachPermanentPurchasedEvidence, markPermanentPurchasedPublished, readPermanentPurchasedResearch, savePermanentPurchasedResearch } from '../../../../../lib/nba/prediction/purchasedResearchIndexStore';
import { runPurchasedHistoricalReplay } from '../../../../../lib/nba/prediction/purchasedHistoricalReplay';
import { buildResearchSessionFromCandidates } from '../../../../../lib/ai/agent/session';
import { nbaFinderCandidateToGeneric } from '../../../../../lib/ai/agent/tools';
import { inspectV1ArchivedResearch, resumeV1ArchivedResearch } from '../../../../../lib/nba/prediction/v1ArchivedResearch';
import { readV1FullSlateReceiptRuns } from '../../../../../lib/nba/prediction/v1FullSlateExecutionCoordinator';
import { readV1FullSlateJob } from '../../../../../lib/nba/prediction/v1FullSlateWorker';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const headers = { 'cache-control': 'private, no-store' };
const runIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const claimScript = `-- nba-manual-single-game-claim
if redis.call('EXISTS', KEYS[1]) ~= 0 or redis.call('EXISTS', KEYS[2]) ~= 0
  or redis.call('EXISTS', KEYS[3]) ~= 0 then return 'CONFLICT' end
redis.call('SET', KEYS[1], ARGV[1])
redis.call('SET', KEYS[2], ARGV[1])
redis.call('SET', KEYS[3], ARGV[1])
return 'CLAIMED'`;
const completedSessionReadScript = `-- nba-manual-completed-session-read
return redis.call('GET', KEYS[1]) or 'NOT_FOUND'`;
const completedSessionClaimScript = `-- nba-manual-completed-session-claim
local current = redis.call('GET', KEYS[1])
if current and current ~= ARGV[3] then return current end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return ARGV[1]`;

function response(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers });
}

function publishedResponse(body: Awaited<ReturnType<typeof publishSavedRun>>, date: string, cost?: number) {
  const result = response({ ...body, ...(cost !== undefined ? { cost } : {}), noRetry: true });
  result.headers.append('Set-Cookie', savedResearchReadCookie(body.researchSessionId, date));
  return result;
}

function validMarkets(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 3
    && new Set(value).size === value.length
    && value.every(market => (NBA_PRIORITY_ACQUISITION_MARKETS as readonly string[]).includes(market));
}

function validReadinessMarkets(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0
    && new Set(value).size === value.length
    && value.every(market => (NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market)
      && (NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market));
}

async function readSettledRunRecovery(runId: string) {
  const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  const reference = await resolveV1RunReceipt({ execute: (script: string, keys: string[], args: Array<string | number>) => kvEval(script, keys, args) }, archive, runId);
  if (!reference) return null;
  const planBytes = await archive.read(reference.planKey);
  const receiptBytes = await archive.read(reference.receiptKey);
  if (!(planBytes instanceof Uint8Array) || !(receiptBytes instanceof Uint8Array)) throw new Error('RUN_RECEIPT_ARCHIVE_MISSING');
  const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as Record<string, unknown>;
  const game = Array.isArray(plan.games) && plan.games.length === 1
    ? plan.games[0] as Record<string, unknown> : null;
  if (typeof plan.slateDate !== 'string' || typeof plan.planSha256 !== 'string'
    || !game || typeof game.gameId !== 'string' || typeof game.eventId !== 'string'
    || !/^[a-f0-9]{32}$/.test(game.eventId)) throw new Error('RUN_RECEIPT_PLAN_INVALID');
  const rawBinding = await kvEval<unknown>("return redis.call('GET', KEYS[1])",
    [`${ISOLATED_ACQUISITION_NAMESPACE}v1:run:${runId}`], []);
  if (typeof rawBinding !== 'string') throw new Error('RUN_LEDGER_BINDING_MISSING');
  const binding = JSON.parse(rawBinding) as Record<string, unknown>;
  if (binding.runId !== runId || binding.reservationId !== runId
    || binding.planHash !== plan.planSha256 || binding.eventId !== game.eventId) {
    throw new Error('RUN_LEDGER_BINDING_MISMATCH');
  }
  const ledgerSettlementVerified = await verifyV1LedgerSettlement({ ...binding,
    receiptKey: reference.receiptKey, cost: reference.cost } as Parameters<typeof verifyV1LedgerSettlement>[0],
  ISOLATED_ACQUISITION_NAMESPACE);
  if (!ledgerSettlementVerified) throw new Error('RUN_LEDGER_SETTLEMENT_UNVERIFIED');
  return { runId, status: reference.status, cost: reference.cost,
    planKey: reference.planKey, receiptKey: reference.receiptKey,
    date: plan.slateDate, gameId: game.gameId, eventId: game.eventId, ledgerSettlementVerified,
    planBytes: planBytes.length, receiptBytes: receiptBytes.length,
    paidRequestsMade: true, noRetry: true };
}

async function publishSavedRun(runId: string, date: string, evidence?: NBAPreparedPublicEvidence) {
  const publication = evidence ? await publishV1WebsiteResearch(runId, date, false, evidence)
    : await publishV1WebsiteResearch(runId, date);
  if (publication.slateDate !== date || publication.synthetic) throw new Error('MANUAL_PUBLICATION_SCOPE_MISMATCH');
  const query = `NBA player prop research ${date}`;
  const session = v1WebsiteSessionFromPublication(publication, query);
  const researchSessionId = await saveResearchSession(session);
  await markPermanentPurchasedPublished(runId, publication);
  return { runId, researchSessionId, publication: session.nbaV1Publication,
    status: 'PUBLISHED_RESEARCH_ONLY', validatedRecommendations: 0,
    candidates: session.nbaPresentationResearch?.length ?? 0, staleQuoteOmissions: publication.result.staleQuoteOmissions ?? 0 };
}

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') {
    return response({ error: 'Manual single-game NBA acquisition is disabled. No provider request was made.',
      code: 'MANUAL_NBA_ACQUISITION_DISABLED' }, 503);
  }
  if (!await readNBAOperatorSession(request)) return response({ error: 'An active NBA operator session is required.' }, 403);

  let body: Record<string, unknown>;
  try { body = await request.json() as Record<string, unknown>; }
  catch { return response({ error: 'Invalid manual research request.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return response({ error: 'Invalid manual research request.' }, 400);

  if (body.action !== 'deliver-completed' && process.env.NBA_MANUAL_SINGLE_GAME_RESEARCH !== 'true') {
    return response({ error: 'Manual single-game NBA acquisition is disabled. No provider request was made.',
      code: 'MANUAL_NBA_ACQUISITION_DISABLED' }, 503);
  }

  if (body.action === 'deliver-completed') {
    if (Object.keys(body).sort().join(',') !== 'action,date,runId'
      || typeof body.date !== 'string' || !isValidSlateDate(body.date)
      || typeof body.runId !== 'string' || !runIdPattern.test(body.runId)) {
      return response({ error: 'A completed run ID and exact slate date are required.' }, 400);
    }
    let deliveryStage = 'REFERENCE_READ';
    try {
      const sessionKey = `nba:manual:{nba-manual-acquisition}:completed-session:${body.runId}`;
      const existingId = await kvEval<string>(completedSessionReadScript, [sessionKey], []);
      if (typeof existingId !== 'string' || (existingId !== 'NOT_FOUND' && !runIdPattern.test(existingId))) {
        throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
      }
      let researchSessionId: string;
      deliveryStage = 'SESSION_READ';
      let session = existingId !== 'NOT_FOUND'
        ? await getResearchSession(existingId) : null;
      if (session) {
        if (session.date !== body.date || session.nbaHistoricalCapture?.runId !== body.runId) {
          throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
        }
        researchSessionId = existingId;
      } else {
        deliveryStage = 'ARCHIVE_RECOVERY';
        const completed = await createV1CompletedHistoricalSession(body.runId, body.date);
        if (!completed) return response({ code: 'COMPLETED_RESEARCH_NOT_FOUND', runId: body.runId, noRetry: true,
          paidRequestsMade: false }, 404);
        session = completed.session;
        deliveryStage = 'SESSION_SAVE';
        const createdId = await saveResearchSession(session);
        deliveryStage = 'REFERENCE_CLAIM';
        const selectedId = await kvEval<string>(completedSessionClaimScript, [sessionKey],
          [createdId, 86_400, existingId === 'NOT_FOUND' ? '' : existingId]);
        researchSessionId = selectedId;
        if (researchSessionId !== createdId) {
          const existing = await getResearchSession(researchSessionId);
          if (!existing || existing.date !== body.date || existing.nbaHistoricalCapture?.runId !== body.runId) {
            throw new Error('COMPLETED_SESSION_REFERENCE_INVALID');
          }
          session = existing;
        }
      }
      deliveryStage = 'SESSION_VALIDATE';
      const metadata = session.nbaHistoricalCapture;
      if (!metadata || metadata.runId !== body.runId || metadata.candidateCount !== session.candidates.length) {
        throw new Error('COMPLETED_SESSION_INVALID');
      }
      deliveryStage = 'ACCESS_GRANT';
      const saved = response({ status: 'SAVED_HISTORICAL_RESEARCH', runId: body.runId, date: body.date, researchSessionId,
        candidates: metadata.candidateCount, analyzedAt: metadata.analyzedAt, receiptObservedAt: metadata.receiptObservedAt,
        freshQuoteCandidatesAtAnalysis: metadata.freshQuoteCandidatesAtAnalysis,
        expiredQuoteCandidatesAtAnalysis: metadata.expiredQuoteCandidatesAtAnalysis,
        researchAccess: issueSavedResearchAccess({ sessionId: researchSessionId, date: body.date, expiresAt: Date.now() + 86_400_000 },
          process.env.PAID_RESEARCH_OPERATOR_SECRET ?? ''),
        historical: true, fresh: false, validatedRecommendations: 0, paidRequestsMade: false, noRetry: true });
      saved.headers.append('Set-Cookie', savedResearchReadCookie(researchSessionId, body.date));
      return saved;
    } catch {
      console.error('Completed NBA research delivery failed', { runId: body.runId, stage: deliveryStage });
      return response({ code: 'COMPLETED_RESEARCH_DELIVERY_FAILED', runId: body.runId,
        historical: true, fresh: false, paidRequestsMade: false, noRetry: true }, 503);
    }
  }

  if (body.action === 'readiness') {
    if (Object.keys(body).sort().join(',') !== 'action,date,gameId,markets'
      || typeof body.date !== 'string' || !isValidSlateDate(body.date)
      || typeof body.gameId !== 'string' || !/^\d{1,20}$/.test(body.gameId) || !validReadinessMarkets(body.markets)) {
      return response({ error: 'One game and exact supported player markets are required.', paidRequests: 0 }, 400);
    }
    const startedAt = Date.now();
    const probe = await createManualPreparationProbeStore().start({ action: 'readiness', date: body.date,
      gameId: body.gameId, markets: body.markets });
    let sourceHash: string | undefined;
    try {
      await probe.stage('PUBLIC_PREPARATION');
      const token = await prepareNBAStrictPublicEvidence(body.date, {}, [body.gameId], true);
      await probe.stage('SOURCE_VERIFICATION');
      sourceHash = createHash('sha256').update(serializeNBAStrictPublicEvidence(token, body.date)).digest('hex');
      await probe.stage('READINESS');
      const readiness = requirePreparedAcquisitionReadiness(token, body.date, body.gameId, body.markets);
      await probe.finish(undefined, { ...readiness, sourceHash, expiresAt: readiness.deadlineMs });
      return response({ status: 'PUBLIC_EVIDENCE_READY', date: body.date, gameId: body.gameId, markets: body.markets,
        ...readiness, evaluatedAt: new Date().toISOString(), elapsedMs: Date.now() - startedAt,
        ...probe.fields, sourceHash, paidRequests: 0, approvalGranted: false });
    } catch (error) {
      const diagnostic = await probe.finish(error ?? new Error('PROBE_OPERATION_FAILED'), { sourceHash });
      return response({ status: 'PUBLIC_EVIDENCE_NOT_READY', code: 'V1_PUBLIC_RESEARCH_NOT_READY',
        ...probe.fields, failedStage: diagnostic.failedStage, diagnosticCode: diagnostic.code,
        elapsedMs: Date.now() - startedAt, paidRequests: 0, approvalGranted: false }, 503);
    }
  }

  if (body.action === 'prepare') {
    if (Object.keys(body).sort().join(',') !== 'action,date,gameId,markets'
      || typeof body.date !== 'string' || !isValidSlateDate(body.date)
      || typeof body.gameId !== 'string' || !/^\d{1,20}$/.test(body.gameId) || !validMarkets(body.markets)) {
      return response({ error: 'One scheduled NBA game and exact priority markets are required.' }, 400);
    }
    const probe = await createManualPreparationProbeStore().start({ action: 'prepare', date: body.date,
      gameId: body.gameId, markets: body.markets });
    let summary: Parameters<typeof probe.finish>[1] = {};
    try {
      await probe.stage('AUTHORITY');
      const authority = await readSharedNBAAcquisitionAuthority();
      if (!authority.bindingMatches || !authority.providerCredential.runtimeIdentity
        || authority.providerCredential.storedIdentity !== null && !authority.providerCredential.matches
        || authority.allowance.pendingCredits !== 0 || authority.allowance.monthlyPendingCredits !== 0) {
        throw new Error('AUTHORITY_NOT_READY');
      }
      await probe.stage('DISCOVERY');
      const discovery = await runV1DiscoveryForServerOperator(authorizeV1DiscoveryForServerOperator());
      if (discovery.providerRemaining === undefined) throw new Error('BALANCE_UNAVAILABLE');
      await recordProviderRemaining(discovery.providerRemaining);
      await probe.stage('SOURCE_VERIFICATION');
      const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
      const prepared = await createV1SingleGamePreflight({ evidenceArchive: archive, discoveryKey: discovery.key,
        discoverySecret: process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '', readReceipt: readV1CachedResearchReceipt })(
        { date: body.date, gameId: body.gameId, markets: body.markets });
      requireNBAManualAcquisitionOpen(Date.parse(prepared.schedule.gameTime), Date.now());
      await probe.stage('SCOPE_VERIFICATION');
      const claims = await inspectNBALocalScopeClaims(prepared.planToken, [prepared.eventId]);
      const current = await readSharedNBAAcquisitionAuthority();
      const budget = current.allowance;
      if (NBA_HISTORICAL_ACQUISITION_QUARANTINE.includes(prepared.eventId) || claims.claimedEventIds.length
        || claims.monthlyUnknownCredits !== 0 || !current.accountingReady || prepared.cost > 6
        || prepared.cost > budget.dailyAvailable || prepared.cost > budget.monthlyAvailable
        || budget.providerAvailable == null || prepared.cost > budget.providerAvailable) throw new Error('SCOPE_NOT_READY');
      await probe.stage('PUBLIC_PREPARATION');
      const evidence = await prepareNBAStrictPublicEvidence(body.date, {}, [body.gameId], true);
      await probe.stage('SOURCE_VERIFICATION');
      const sourceHash = createHash('sha256').update(serializeNBAStrictPublicEvidence(evidence, body.date)).digest('hex');
      summary = { sourceHash };
      await probe.stage('READINESS');
      const readiness = requirePreparedAcquisitionReadiness(evidence, body.date, body.gameId, body.markets);
      summary = { ...readiness, sourceHash, expiresAt: readiness.deadlineMs };
      await probe.stage('SNAPSHOT_ARCHIVE');
      const preparation = await createV1ManualPreparationStore(archive, process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '')
        .save(prepared, evidence, discovery.key, process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '', readV1CachedResearchReceipt);
      await probe.finish(undefined, { ...summary, sourceHash: preparation.sourceHash,
        preparationId: preparation.preparationId, expiresAt: preparation.expiresAt });
      return response({ ...preparation, ...probe.fields, regions: [...NBA_OPERATOR_GRANT_REGIONS],
        estimatedCredits: prepared.cost, estimatedRequests: 1, blockReason: null, budget,
        games: [{ gameId: body.gameId, eventId: prepared.eventId,
          matchup: `${prepared.sourceEvent.awayTeam} at ${prepared.sourceEvent.homeTeam}`,
          commenceTime: prepared.schedule.gameTime, refreshMarkets: prepared.preflight.games[0].refreshMarkets,
          estimatedCredits: prepared.cost }], paidRequests: 0, approvalGranted: false });
    } catch (error) {
      const diagnostic = await probe.finish(error ?? new Error('PROBE_OPERATION_FAILED'), summary);
      return response({ error: 'The exact free preflight is unavailable or blocked. No paid odds request was made.',
        code: 'MANUAL_NBA_PREFLIGHT_BLOCKED', ...probe.fields, failedStage: diagnostic.failedStage,
        diagnosticCode: diagnostic.code, paidRequests: 0, approvalGranted: false }, 503);
    }
  }

  if (body.action === 'publish' && Object.keys(body).sort().join(',') === 'action,date,runId'
    && typeof body.date === 'string' && isValidSlateDate(body.date)
    && typeof body.runId === 'string' && runIdPattern.test(body.runId)) {
    try { return publishedResponse(await withManualRunStage(body.runId, 'publication', () =>
      publishSavedRun(body.runId as string, body.date as string)), body.date); }
    catch (error) {
      return response({ error: 'The settled run is not yet publishable. Reconcile this run ID; do not start a new acquisition.',
        code: 'ACQUISITION_PUBLICATION_PENDING', runId: body.runId, failedStage: manualRunFailureStage(error), noRetry: true }, 503);
    }
  }

  if (body.action === 'resume' && Object.keys(body).sort().join(',') === 'action,date,runId'
    && typeof body.date === 'string' && isValidSlateDate(body.date)
    && typeof body.runId === 'string' && runIdPattern.test(body.runId)) {
    try {
      const publication = await publishSavedRun(body.runId as string, body.date as string);
      return publishedResponse(publication, body.date);
    } catch (error) {
      return response({ error: 'Stored research could not resume without a new purchase.', code: 'ACQUISITION_RESEARCH_RESUME_PENDING',
        runId: body.runId, failedStage: manualRunFailureStage(error), noRetry: true, paidRequestsMade: true }, 503);
    }
  }

  if (body.action === 'archived-research' && Object.keys(body).sort().join(',') === 'action,date,runId'
    && typeof body.date === 'string' && isValidSlateDate(body.date)
    && typeof body.runId === 'string' && runIdPattern.test(body.runId)) {
    try {
      const result = await resumeV1ArchivedResearch(body.runId, body.date, 2);
      return response({ runId: result.runId, status: result.status, totalPlayers: result.totalPlayers,
        completedPlayers: result.completedPlayers, processedPlayers: result.processedPlayers,
        reusedPlayers: result.reusedPlayers, candidates: result.candidateCount,
        historical: true, fresh: false, paidRequestsMade: false, noRetry: true });
    } catch (error) {
      await recordManualRunFailure(body.runId, 'ARCHIVED_RESEARCH', error);
      return response({ runId: body.runId, status: 'RECOVERY_BLOCKED',
        code: error instanceof Error && error.message === 'V1_RECOVERY_BUSY' ? 'RECOVERY_BUSY' : 'ARCHIVED_RESEARCH_UNAVAILABLE',
        historical: true, fresh: false, paidRequestsMade: false, noRetry: true }, 503);
    }
  }

  if (body.action === 'historical-replay' && Object.keys(body).sort().join(',') === 'action,date,runId'
    && typeof body.date === 'string' && isValidSlateDate(body.date)
    && typeof body.runId === 'string' && runIdPattern.test(body.runId)) {
    try {
      const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
      const reference = await resolveV1RunReceipt({ execute: (script: string, keys: string[], args: Array<string | number>) => kvEval(script, keys, args) }, archive, body.runId);
      if (!reference || reference.status !== 'SETTLED') return response({ code: 'PURCHASED_RUN_NOT_SETTLED', runId: body.runId, noRetry: true }, 409);
      const replay = await runPurchasedHistoricalReplay({ runId: body.runId, planKey: reference.planKey, receiptKey: reference.receiptKey, archive });
      const session = buildResearchSessionFromCandidates({ sport: 'nba', date: replay.plan.slateDate,
        queryIntent: `Historical purchased research ${replay.runId}`,
        candidates: replay.result.nbaCandidates.filter(candidate => candidate.playerMatch === 'MATCHED' && candidate.eliteAnalysis != null)
          .map(nbaFinderCandidateToGeneric),
        toolMeta: { gamesFound: replay.result.gamesAnalyzed, gamesScheduled: replay.result.gamesScheduled,
          propsFound: replay.result.propsAnalyzed, booksFound: replay.result.booksAnalyzed,
          candidatesFound: replay.result.nbaCandidates.length, cached: true,
          dataFreshnessSeconds: null, budgetLimited: false },
      });
      const researchSessionId = await saveResearchSession(session);
      return response({ historical: true, status: 'HISTORICAL_REPLAY_COMPLETE', runId: replay.runId,
        researchSessionId,
        planKey: replay.planKey, receiptKey: replay.receiptKey, planHash: replay.planHash, receiptHash: replay.receiptHash,
        candidateCount: replay.result.nbaCandidates?.length ?? 0, noRetry: true, paidRequestsMade: true, fresh: false });
    } catch (error) {
      const replayStage = error instanceof Error && /^PURCHASED_(PLAN|RECEIPT|GAME|RUN)_/.test(error.message)
        ? error.message.split('_').slice(0, 3).join('_') : 'CAPTURE';
      return response({ code: 'PURCHASED_HISTORICAL_REPLAY_FAILED', runId: body.runId,
        failedStage: replayStage, noRetry: true, paidRequestsMade: true }, 503);
    }
  }

  if (body.action === 'backfill-purchase' && Object.keys(body).sort().join(',') === 'action,date,runId'
    && typeof body.date === 'string' && isValidSlateDate(body.date)
    && typeof body.runId === 'string' && runIdPattern.test(body.runId)) {
    try {
      const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
      const redis = { execute: (script: string, keys: string[], args: Array<string | number>) => kvEval(script, keys, args) };
      const reference = await resolveV1RunReceipt(redis, archive, body.runId);
      if (!reference || reference.status !== 'SETTLED' || reference.cost !== 6) return response({ code: 'PURCHASED_RUN_NOT_SETTLED', runId: body.runId, noRetry: true }, 409);
      const planBytes = await archive.read(reference.planKey);
      const receiptBytes = await archive.read(reference.receiptKey);
      if (!(planBytes instanceof Uint8Array) || !(receiptBytes instanceof Uint8Array)) return response({ code: 'PURCHASED_RECEIPT_ARCHIVE_MISSING', runId: body.runId, noRetry: true }, 503);
      const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)) as Record<string, unknown>;
      const game = Array.isArray(plan.games) ? plan.games[0] as Record<string, unknown> : null;
      if (!game || plan.slateDate !== body.date || typeof game.gameId !== 'string' || typeof game.eventId !== 'string') return response({ code: 'PURCHASED_RUN_METADATA_INVALID', runId: body.runId, noRetry: true }, 503);
      const rawManifest = await kvEval<unknown>("return redis.call('GET', KEYS[1])", [`nba:prediction:v1:hosted-acquisition:${body.runId}`], []);
      let evidenceKey: string | null = null;
      if (rawManifest != null && rawManifest !== false) {
        if (typeof rawManifest !== 'string' || rawManifest.length > 4096) throw new Error('PURCHASED_MANIFEST_INVALID');
        const manifest = JSON.parse(rawManifest);
        if (manifest.runId !== body.runId || manifest.planKey !== reference.planKey
          || manifest.planHash !== plan.planSha256 || manifest.eventId !== game.eventId) throw new Error('PURCHASED_MANIFEST_INVALID');
        if (manifest.preparedEvidenceKey !== undefined) {
          if (typeof manifest.preparedEvidenceKey !== 'string' || !/^[a-f0-9]{64}$/.test(manifest.preparedEvidenceKey)) throw new Error('PURCHASED_MANIFEST_INVALID');
          evidenceKey = manifest.preparedEvidenceKey;
        }
      }
      let index = await savePermanentPurchasedResearch({ version: 1, runId: body.runId,
        gameId: game.gameId, eventId: game.eventId, acquisitionDate: body.date,
        planKey: reference.planKey, receiptKey: reference.receiptKey, cost: reference.cost,
        capturedAt: new Date().toISOString(), publicEvidenceKey: null, researchStatus: 'INCOMPLETE' });
      if (evidenceKey) index = await attachPermanentPurchasedEvidence(body.runId, evidenceKey, archive);
      return response({ status: 'BACKFILLED', index, paidRequestsMade: true, noRetry: true });
    } catch { return response({ code: 'PURCHASED_INDEX_BACKFILL_FAILED', runId: body.runId, noRetry: true, paidRequestsMade: true }, 503); }
  }

  if (body.action !== 'acquire' || !['action,date,gameId,markets,planToken,runId', 'action,date,gameId,markets,planToken,preparationId,runId'].includes(Object.keys(body).sort().join(','))
    || typeof body.date !== 'string' || !isValidSlateDate(body.date)
    || typeof body.gameId !== 'string' || !/^\d{1,20}$/.test(body.gameId)
    || !validMarkets(body.markets) || typeof body.planToken !== 'string' || !/^[a-f0-9]{64}$/.test(body.planToken)
    || typeof body.runId !== 'string' || !runIdPattern.test(body.runId)) {
    return response({ error: 'A unique run ID, one scheduled NBA game, supported markets, date and plan token are required.' }, 400);
  }

  const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  const grantToken = request.headers.get('x-deepside-nba-operator-grant');
  const initialGrant = verifyNBAOperatorGrant(grantToken, secret, { date: body.date, gameId: body.gameId,
    planToken: body.planToken, markets: body.markets, regions: [...NBA_OPERATOR_GRANT_REGIONS], maxRequests: 1 });
  if (!initialGrant || !initialGrant.testAuthorization || initialGrant.maxCredits > body.markets.length * 2) {
    return response({ error: 'The signed one-run grant does not match this single-game plan.', code: 'INVALID_MANUAL_NBA_GRANT' }, 403);
  }

  try {
    assertV1AcquisitionConsistencyProven();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'V1_ACQUISITION_CONSISTENCY_UNPROVEN') throw error;
    return response({ error: 'Sportsbook acquisition is unavailable until writer consistency is verified. No run was claimed or paid request made.',
      code: 'V1_ACQUISITION_CONSISTENCY_UNPROVEN', paidRequests: 0 }, 503);
  }

  const archive = createV1ReceiptBlobAdapter(createNBAV1PrivateBlob());
  let preparation: Awaited<ReturnType<ReturnType<typeof createV1ManualPreparationStore>['resolve']>>;
  try {
    if (typeof body.preparationId !== 'string' || !runIdPattern.test(body.preparationId)) throw new Error('PREPARATION_REQUIRED');
    const store = createV1ManualPreparationStore(archive, secret ?? '');
    preparation = await store.resolve(body.preparationId, { date: body.date, gameId: body.gameId,
      markets: body.markets, planToken: body.planToken }, process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '', readV1CachedResearchReceipt);
    const claims = await inspectNBALocalScopeClaims(body.planToken, [preparation.current.eventId]);
    const authority = await readSharedNBAAcquisitionAuthority();
    const budget = authority.allowance;
    if (!verifyNBAOperatorGrant(grantToken, secret, { date: body.date, planToken: body.planToken,
      gameId: body.gameId, eventId: preparation.current.eventId, markets: preparation.current.preflight.markets,
      refreshMarkets: preparation.current.preflight.games[0].refreshMarkets,
      regions: [...NBA_OPERATOR_GRANT_REGIONS], maxCredits: preparation.current.cost, maxRequests: 1 })
      || preparation.current.eventId !== initialGrant.eventId || !authority.bindingMatches || !authority.accountingReady
      || !authority.providerCredential.runtimeIdentity || !authority.providerCredential.matches
      || budget.pendingCredits !== 0 || budget.monthlyPendingCredits !== 0 || !budget.balanceCurrent
      || budget.providerAvailable == null || preparation.current.cost > budget.providerAvailable
      || preparation.current.cost > budget.dailyAvailable || preparation.current.cost > budget.monthlyAvailable
      || claims.claimedEventIds.length || claims.monthlyUnknownCredits !== 0
      || NBA_HISTORICAL_ACQUISITION_QUARANTINE.includes(initialGrant.eventId)
      || Date.now() >= preparation.expiresAt) throw new Error('PREPARATION_BLOCKED');
    signV1CanonicalPlanBundle({ ...preparation.current, grantToken: grantToken!, secret: secret! });
  } catch {
    return response({ error: 'Fresh durable preparation is required. No run was claimed or paid request made.',
      code: 'MANUAL_NBA_PREPARATION_BLOCKED', paidRequests: 0, approvalGranted: false }, 503);
  }

  try {
    const claimed = await kvEval<string>(claimScript,
      [`nba:manual:{nba-manual-acquisition}:run:${body.runId}`,
        `nba:manual:{nba-manual-acquisition}:event:${initialGrant.eventId}`,
        `nba:manual:{nba-manual-acquisition}:grant:${initialGrant.nonce}`], [body.runId]);
    if (claimed !== 'CLAIMED') return response({ error: 'This run, grant, or event has already been claimed. Reconcile before any further acquisition.',
      code: 'MANUAL_NBA_ALREADY_CLAIMED', runId: body.runId, noRetry: true }, 409);
    const evidence: NBAPreparedPublicEvidence = preparation.evidence;
    const acquired = await withManualRunStage(body.runId, 'acquire', async () => {
      const discoveryAuthorization = authorizeV1DiscoveryForServerOperator();
      const apiKey = process.env.THE_ODDS_API_KEY ?? '';
      const operatorSecret = process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '';
      const discoveryOperatorSecret = process.env.V1_DISCOVERY_OPERATOR_SECRET ?? '';
      const discoverySecret = process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '';
      const acquire = createV1HostedAcquisition({ archive, discoveryOperatorSecret, discoverySecret,
        diagnostics: true,
        preparedPreflight: async () => {
          if (Date.now() >= preparation.expiresAt) throw new Error('PREPARATION_EXPIRED');
          requirePreparedAcquisitionReadiness(evidence, body.date as string, body.gameId as string, body.markets as string[]);
          return preparation;
        },
        operatorSecret, apiKey, discoveryDispatch: request => fetch(request), dispatch: request => {
          requireNBAManualAcquisitionOpen(Date.parse(preparation.current.schedule.gameTime), Date.now());
          if (!verifyNBAOperatorGrant(grantToken, operatorSecret, { date: body.date as string,
            planToken: body.planToken as string, gameId: body.gameId as string, eventId: initialGrant.eventId,
            markets: body.markets as string[], refreshMarkets: initialGrant.refreshMarkets,
            regions: [...NBA_OPERATOR_GRANT_REGIONS], maxCredits: initialGrant.maxCredits, maxRequests: 1 })) {
            throw new Error('V1_MANUAL_GRANT_EXPIRED');
          }
          if (!evidence) throw new Error('V1_PUBLIC_RESEARCH_NOT_READY');
          requirePreparedAcquisitionReadiness(evidence, body.date as string, body.gameId as string, body.markets as string[]);
          return fetch(request);
        },
        authorize: async current => {
          const game = current.preflight.games[0];
          const verified = verifyNBAOperatorGrant(grantToken, operatorSecret, { date: current.preflight.date,
            planToken: current.planToken, gameId: game.gameId, eventId: game.eventId,
            markets: current.preflight.markets, refreshMarkets: game.refreshMarkets,
            regions: [...NBA_OPERATOR_GRANT_REGIONS], maxCredits: current.cost, maxRequests: 1 });
          if (!verified) throw new Error('V1_MANUAL_GRANT_SCOPE_CHANGED');
          return grantToken!;
        } });
      return acquire({ runId: body.runId as string, date: body.date as string, gameId: body.gameId as string,
        markets: body.markets as string[], discoveryAuthorization });
    });
    try { return publishedResponse(await withManualRunStage(body.runId, 'publication', () =>
      publishSavedRun(acquired.runId, body.date as string, evidence)), body.date, acquired.cost); }
    catch (error) {
      return response({ error: 'The quote request settled, but durable publication is pending. Reconcile this run ID; do not retry acquisition.',
        code: 'ACQUISITION_PUBLICATION_PENDING', runId: acquired.runId, cost: acquired.cost, failedStage: manualRunFailureStage(error), noRetry: true }, 503);
    }
  } catch (error) {
    const code = error instanceof Error && /^V1_HOSTED_ACQUISITION_FAILED:[A-Z_]+$/.test(error.message)
      ? error.message : 'MANUAL_NBA_ACQUISITION_FAILED';
    return response({ error: 'Manual single-game research did not complete. Do not retry with a new run ID until the outcome is reconciled.',
      code, runId: body.runId, failedStage: manualRunFailureStage(error), noRetry: true }, 503);
  }
}

export async function GET(request: Request) {
  if (!await readNBAOperatorSession(request)) return response({ error: 'An active NBA operator session is required.' }, 403);
  const params = new URL(request.url).searchParams;
  if (params.has('acknowledgement')) {
    const ids = params.getAll('acknowledgement');
    if (process.env.VERCEL_ENV !== 'preview' || ids.length !== 1 || !runIdPattern.test(ids[0])
      || [...params.keys()].some(key => key !== 'acknowledgement')) {
      return response({ error: 'Invalid acknowledgement scope.' }, 400);
    }
    try {
      const executionId = ids[0];
      const job = await readV1FullSlateJob(executionId);
      if (!job || job.status !== 'FAILED' || job.error !== 'V1_SLATE_WORKER_INCOMPLETE'
        || job.scope.executionId !== executionId || !isValidSlateDate(job.scope.date)
        || job.progress.date !== job.scope.date || job.progress.complete !== false
        || job.progress.failures.length !== 0 || job.progress.games.length !== 1
        || job.scope.selectedGameIds && (job.scope.selectedGameIds.length !== 1
          || job.scope.selectedGameIds[0] !== job.progress.games[0].gameId)) {
        return response({ code: 'ACKNOWLEDGEMENT_NOT_RECONCILED', paidRequestsMade: false }, 409);
      }
      const game = job.progress.games[0];
      const failure = job.failures[game.gameId];
      if (game.state !== 'RESEARCH_READY' || Object.keys(job.failures).length !== 1
        || typeof failure !== 'string' || !/^[A-Z0-9_:]{1,100}$/.test(failure)) {
        return response({ code: 'ACKNOWLEDGEMENT_NOT_RECONCILED', paidRequestsMade: false }, 409);
      }
      const runs = await readV1FullSlateReceiptRuns(executionId, job.scope.date);
      if (runs.length !== 1 || runs[0].gameId !== game.gameId || !runIdPattern.test(runs[0].runId)
        || !/^[a-f0-9]{32}$/.test(runs[0].eventId)) throw new Error('ACKNOWLEDGEMENT_SCOPE_MISMATCH');
      const recovery = await readSettledRunRecovery(runs[0].runId);
      if (!recovery || recovery.status !== 'SETTLED' || !Number.isSafeInteger(recovery.cost)
        || recovery.cost == null || recovery.cost < 0 || recovery.date !== job.scope.date
        || recovery.gameId !== game.gameId || recovery.eventId !== runs[0].eventId
        || recovery.ledgerSettlementVerified !== true) throw new Error('ACKNOWLEDGEMENT_SETTLEMENT_INVALID');
      const [current, currentRuns] = await Promise.all([
        readV1FullSlateJob(executionId), readV1FullSlateReceiptRuns(executionId, job.scope.date),
      ]);
      if (JSON.stringify(current) !== JSON.stringify(job) || JSON.stringify(currentRuns) !== JSON.stringify(runs)) {
        throw new Error('ACKNOWLEDGEMENT_SCOPE_CHANGED');
      }
      return response({ status: 'RECONCILED_FAILURE', executionId, date: job.scope.date, gameId: game.gameId,
        runId: runs[0].runId, eventId: runs[0].eventId, cost: recovery.cost, failure,
        ledgerSettlementVerified: true, researchSessionId: null, paidRequestsMade: false, noRetry: true });
    } catch {
      return response({ code: 'ACKNOWLEDGEMENT_UNAVAILABLE', paidRequestsMade: false }, 503);
    }
  }
  if (params.has('execution-recovery')) {
    const ids = params.getAll('execution-recovery'), dates = params.getAll('date');
    if (process.env.VERCEL_ENV !== 'preview' || ids.length !== 1 || dates.length !== 1
      || !runIdPattern.test(ids[0]) || !isValidSlateDate(dates[0])
      || [...params.keys()].some(key => key !== 'execution-recovery' && key !== 'date')) {
      return response({ error: 'Invalid execution recovery scope.' }, 400);
    }
    try {
      return response({ executionId: ids[0], date: dates[0], runs: await readV1FullSlateReceiptRuns(ids[0], dates[0]),
        paidRequestsMade: false });
    } catch {
      return response({ executionId: ids[0], code: 'EXECUTION_RECOVERY_UNAVAILABLE', paidRequestsMade: false }, 503);
    }
  }
  if (params.has('probe')) {
    const ids = params.getAll('probe');
    if (ids.length !== 1 || [...params.keys()].some(key => key !== 'probe') || !runIdPattern.test(ids[0])) {
      return response({ error: 'Invalid probe ID.' }, 400);
    }
    try {
      const probe = await createManualPreparationProbeStore().read(ids[0]);
      return probe ? response({ ...probe, diagnosticsUnavailable: false })
        : response({ probeId: ids[0], code: 'PROBE_NOT_FOUND', diagnosticsUnavailable: false, approvalGranted: false }, 404);
    } catch {
      return response({ probeId: ids[0], code: 'PROBE_DIAGNOSTICS_UNAVAILABLE', diagnosticsUnavailable: true, approvalGranted: false }, 503);
    }
  }
  if (params.has('preparation')) {
    const ids = params.getAll('preparation');
    if (ids.length !== 1 || [...params.keys()].some(key => key !== 'preparation') || !runIdPattern.test(ids[0])) {
      return response({ error: 'Invalid preparation ID.' }, 400);
    }
    try {
      return response(await createV1ManualPreparationStore(createV1ReceiptBlobAdapter(createNBAV1PrivateBlob()),
        process.env.PAID_RESEARCH_OPERATOR_SECRET ?? '').status(ids[0]));
    } catch { return response({ error: 'Preparation unavailable.' }, 503); }
  }
  if (params.has('diagnostics')) {
    const values = params.getAll('diagnostics');
    if (values.length !== 1 || !runIdPattern.test(values[0])) return response({ error: 'Invalid diagnostic run ID.' }, 400);
    try { return response({ runId: values[0], events: await readManualRunDiagnostics(values[0]) }); }
    catch { return response({ error: 'Diagnostics unavailable.' }, 503); }
  }
  if (params.has('archived-progress')) {
    const ids = params.getAll('archived-progress'), dates = params.getAll('date');
    if (ids.length !== 1 || dates.length !== 1 || !runIdPattern.test(ids[0]) || !isValidSlateDate(dates[0])
      || [...params.keys()].some(key => key !== 'archived-progress' && key !== 'date')) return response({ error: 'Invalid research scope.' }, 400);
    try { return response(await inspectV1ArchivedResearch(ids[0], dates[0])); }
    catch { return response({ runId: ids[0], status: 'RECOVERY_BLOCKED', historical: true, fresh: false, paidRequestsMade: false }, 503); }
  }
  if (params.has('recovery')) {
    const values = params.getAll('recovery');
    if (values.length !== 1 || [...params.keys()].some(key => key !== 'recovery') || !runIdPattern.test(values[0])) {
      return response({ error: 'Invalid recovery run ID.' }, 400);
    }
    try {
      const recovery = await readSettledRunRecovery(values[0]);
      return recovery ? response(recovery)
        : response({ runId: values[0], status: 'NOT_SETTLED', paidRequestsMade: false }, 404);
    } catch {
      return response({ runId: values[0], status: 'RECOVERY_BLOCKED', code: 'RUN_RECEIPT_RECOVERY_FAILED',
        noRetry: true, paidRequestsMade: true }, 503);
    }
  }
  if (params.has('purchased')) {
    const values = params.getAll('purchased');
    if (values.length !== 1 || !runIdPattern.test(values[0])) return response({ error: 'Invalid purchased run ID.' }, 400);
    try {
      const index = await readPermanentPurchasedResearch(values[0]);
      return index ? response({ status: 'FOUND', index, paidRequestsMade: true, noRetry: true })
        : response({ status: 'NOT_FOUND', runId: values[0], paidRequestsMade: false }, 404);
    } catch {
      return response({ status: 'RECOVERY_BLOCKED', runId: values[0], paidRequestsMade: true, noRetry: true }, 503);
    }
  }
  return response({ enabled: process.env.VERCEL_ENV === 'preview' && process.env.NBA_MANUAL_SINGLE_GAME_RESEARCH === 'true',
    automaticAcquisition: false, fullSlateAcquisition: process.env.NBA_FULL_SLATE_PAID_RESEARCH === 'true' });
}