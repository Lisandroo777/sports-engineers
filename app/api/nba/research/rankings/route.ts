import { NextResponse } from 'next/server';
import { getResearchSession } from '../../../../../lib/ai/agent/sessionStore';
import { withCachedOddsOnly } from '../../../../../lib/odds/client';
import { buildNBAResearchPresentation } from '../../../../../lib/nba/prediction/gameLines/presentationBridge';
import { buildNBAReceiptResearchPage, buildNBAResearchRankingPage, NBA_RESEARCH_PAGE_SIZE } from '../../../../../lib/nba/researchDelivery';
import { buildSavedNBAResearchPage } from '../../../../../lib/nba/savedResearchSnapshot';
import { savedResearchReadAuthorized } from '../../../../../lib/nba/savedResearchAccess';
import { loadNBAResearchReceipt } from '../../../../../lib/nba/prediction/researchReceipt';
import { buildPreviewReceiptPresentation } from '../../../../../lib/nba/prediction/previewReceiptPresentation';
import { PREVIEW_POINTS_DATE, PREVIEW_POINTS_EVENT_ID } from '../../../../../lib/nba/prediction/previewPointsScope';
import { kvGetJson } from '../../../../../lib/storage/kv';
import { readV1WebsitePublication, v1WebsiteSessionFromPublication } from '../../../../../lib/nba/prediction/v1WebsiteResearch';
import { scopeNBAResearchMarkets } from '../../../../../lib/nba/researchMarketScope';
import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';
import { restoreDiscoveredCurrentNBAResearch } from '../../../../../lib/nba/discoverSavedResearch';
import { isLowThresholdNBAMarket } from '../../../../../lib/nba/researchMarkets';
import { buildV1SnapshotDelivery } from '../../../../../lib/nba/prediction/v1SnapshotDelivery';
import { getResearchFailureDiagnostic } from '../../../../../lib/reliability/researchFailure';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid body');
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400, headers });
  }
  const { researchSessionId, date, page, pageSize = NBA_RESEARCH_PAGE_SIZE, mode = 'CURRENT', sort,
    lowThreshold = false, straightOnly = false } = body;
  if (typeof researchSessionId !== 'string' || !uuid.test(researchSessionId)
    || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date
    || typeof page !== 'number' || !Number.isSafeInteger(page) || page < 1
    || typeof pageSize !== 'number' || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > NBA_RESEARCH_PAGE_SIZE
    || !Number.isSafeInteger(page * pageSize) || typeof mode !== 'string' || !['CURRENT', 'SAVED_SNAPSHOT'].includes(mode)
    || sort != null && (typeof sort !== 'string' || !['BEST', 'MOST_LIKELY', 'BEST_VALUE'].includes(sort))
    || typeof lowThreshold !== 'boolean' || typeof straightOnly !== 'boolean') {
    return NextResponse.json({ error: 'Valid session UUID, date, positive page and pageSize (1-20) required.' }, { status: 400, headers });
  }
  if (!savedResearchReadAuthorized(request, researchSessionId, date) && !await readNBAOperatorSession(request)) {
    return NextResponse.json({ error: 'Saved research access denied.' }, { status: 403, headers });
  }
  let readStage = 'SESSION_READ';
  try {
    return await withCachedOddsOnly(async () => {
      const sessionStartedAt = performance.now();
      if (process.env.VERCEL_ENV === 'preview' && date === PREVIEW_POINTS_DATE && mode === 'CURRENT'
        && researchSessionId === '710b0349-adef-4e93-9998-3150bfbe6352') {
        readStage = 'SESSION_MANIFEST_READ';
        const manifest = await kvGetJson<{ id: string; savedAt: number; expiresAt: number }>(`ai-session:${researchSessionId}`);
        if (!manifest || manifest.id !== researchSessionId || !Number.isSafeInteger(manifest.savedAt)
          || !Number.isSafeInteger(manifest.expiresAt) || manifest.savedAt > Date.now() || manifest.expiresAt <= Date.now()) {
          return NextResponse.json({ error: 'Saved NBA research session unavailable.', code: 'NBA_SESSION_MANIFEST_INVALID' }, { status: 404, headers });
        }
        readStage = 'RECEIPT_READ';
        const receipt = await loadNBAResearchReceipt(PREVIEW_POINTS_EVENT_ID);
        if (!receipt) return NextResponse.json({ error: 'Saved points receipt unavailable.', code: 'NBA_RECEIPT_NOT_FOUND' }, { status: 404, headers });
        readStage = 'RECEIPT_PRESENTATION';
        const result = buildPreviewReceiptPresentation(receipt);
        return NextResponse.json({ ...buildNBAReceiptResearchPage(result.presentation, researchSessionId, date, page, pageSize),
          receiptCounts: result.counts, receiptObservedAt: receipt.observedAt, recoveryMode: 'ORIGINAL_RECEIPT_ONLY',
          fullSessionDecoded: false }, { headers });
      }
      let session = await getResearchSession(researchSessionId);
      const sessionReadMs = performance.now() - sessionStartedAt;
      if (!session || session.sport !== 'nba' || session.date !== date) {
        return NextResponse.json({ error: 'Saved NBA research session not found.' }, { status: 404, headers });
      }
      if (mode === 'SAVED_SNAPSHOT') {
        readStage = 'SAVED_PRESENTATION';
        if (!session.nbaHistoricalCapture && session.nbaV1Discovery?.snapshotOnly !== true
          && (lowThreshold || straightOnly || sort && sort !== 'BEST')) {
          return NextResponse.json({ error: 'Historical model sorting is unavailable for this snapshot.' }, { status: 400, headers });
        }
        return NextResponse.json(buildSavedNBAResearchPage(session, researchSessionId, date, page, pageSize,
          Date.now(), sort === 'MOST_LIKELY' || sort === 'BEST_VALUE' ? sort : 'BEST', lowThreshold, straightOnly), { headers });
      }
      if (process.env.NBA_V1_VERIFIED_RANKING_SNAPSHOT === 'true' && session.nbaV1Discovery) {
        readStage = 'SNAPSHOT_READ';
        const selectedSort = straightOnly ? 'MOST_LIKELY' : sort === 'MOST_LIKELY' || sort === 'BEST_VALUE' || sort === 'BEST' ? sort
          : /best\s+value|highest\s+ev/i.test(session.queryIntent) ? 'BEST_VALUE'
            : /most\s+likely|safest|highest\s+probability/i.test(session.queryIntent) ? 'MOST_LIKELY' : 'BEST';
        const result = await buildV1SnapshotDelivery(session, selectedSort, lowThreshold, undefined, { includeAllRankings: true });
        const rankingPage = buildNBAResearchRankingPage(result.presentation, researchSessionId, date, page, pageSize, Date.now(), straightOnly);
        await result.verifyCurrent();
        return NextResponse.json({ ...rankingPage, publicationMode: 'VERIFIED_RANKING_SNAPSHOT',
          diagnostics: { ...rankingPage.diagnostics, researchComplete: result.researchComplete,
            currentCoverageComplete: result.currentCoverageComplete, snapshotExclusions: result.exclusions.length,
            quoteRefreshRequired: result.quoteRefreshRequired,
            nbaMarketCoverage: result.marketCoverage,
            incompleteGames: (session.toolMeta.nbaGameCoverage ?? []).filter(game => game.state !== 'RESEARCHED')
              .map(game => ({ gameId: game.gameId, reason: game.reason })) } }, { headers: { ...headers,
                'Server-Timing': `session;dur=${sessionReadMs.toFixed(1)}, reconcile;dur=${result.timings.reconciliationMs.toFixed(1)}, snapshot;dur=${result.timings.snapshotReadMs.toFixed(1)}, evidence;dur=${result.timings.evidenceMs.toFixed(1)}, ranking;dur=${result.timings.rankingMs.toFixed(1)}` } });
      }
      const publicationStartedAt = performance.now();
      if (session.nbaV1Discovery) {
        readStage = 'PUBLICATION_READ';
        session = await restoreDiscoveredCurrentNBAResearch(session);
      } else if (session.nbaV1Publication || session.candidates.some(candidate => candidate.nbaPrediction != null)) {
        const reference = session.nbaV1Publication;
        if (!reference) return NextResponse.json({ error: 'Current NBA model rankings require a verified durable publication.',
          code: 'NBA_V1_DURABLE_CAPTURE_REQUIRED' }, { status: 503, headers });
        readStage = 'PUBLICATION_READ';
        const publication = await readV1WebsitePublication(reference.runId);
        if (!publication || publication.manifestHash !== reference.manifestHash
          || publication.candidateHash !== reference.candidateHash || publication.slateDate !== date
          || publication.game.gameId !== reference.gameId || publication.game.eventId !== reference.eventId) {
          return NextResponse.json({ error: 'Current NBA model rankings do not match their durable publication.',
            code: 'NBA_V1_DURABLE_CAPTURE_REQUIRED' }, { status: 503, headers });
        }
          const filter = session.nbaV1ResearchFilter;
          session = v1WebsiteSessionFromPublication(publication, session.queryIntent);
          if (filter) session = scopeNBAResearchMarkets(session, filter);
      }
      const publicationReadMs = performance.now() - publicationStartedAt;
      readStage = 'MODEL_PRESENTATION';
      const query = straightOnly || sort === 'MOST_LIKELY' ? 'Most likely NBA research' : sort === 'BEST_VALUE' ? 'Best value NBA research'
        : sort === 'BEST' ? 'Best NBA research' : session.queryIntent;
      const presentationStartedAt = performance.now();
      const all = buildNBAResearchPresentation(session, query, [], Date.now(), undefined,
        { summarizeRankings: false, summarizeExclusions: false });
      const presentation = lowThreshold ? { ...all, picks: all.picks.filter(pick =>
        pick.subject.kind === 'PLAYER_PROP' && isLowThresholdNBAMarket(pick.subject.market.key, pick.subject.market.line)) } : all;
      const presentationMs = performance.now() - presentationStartedAt;
      const rankingStartedAt = performance.now();
      const rankingPage = buildNBAResearchRankingPage(presentation, researchSessionId, date, page, pageSize, Date.now(), straightOnly);
      const rankingMs = performance.now() - rankingStartedAt;
      return NextResponse.json({ ...rankingPage,
        diagnostics: { ...rankingPage.diagnostics, incompleteGames: session.nbaV1Discovery
          ? (session.toolMeta.nbaGameCoverage ?? []).filter(game => game.state !== 'RESEARCHED')
            .map(game => ({ gameId: game.gameId, reason: game.reason })) : [] },
        ...(session.nbaV1Publication ? { publicationMode: session.nbaV1Publication.synthetic
          ? 'SYNTHETIC_CURRENT_PUBLICATION' : 'CURRENT_DURABLE_RESEARCH' } : {}) }, { headers: { ...headers,
            'Server-Timing': `session;dur=${sessionReadMs.toFixed(1)}, publication;dur=${publicationReadMs.toFixed(1)}, presentation;dur=${presentationMs.toFixed(1)}, ranking;dur=${rankingMs.toFixed(1)}` } });
    });
  } catch (error) {
    if (readStage === 'SNAPSHOT_READ' && error instanceof Error && error.message === 'V1_SNAPSHOT_QUOTE_EXPIRED') {
      return NextResponse.json({ error: 'NBA quotes expired during ranking; a separately authorized refresh is required.',
        code: 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE' }, { status: 503, headers });
    }
    if (error instanceof Error && ['PUBLICATION_READ', 'SNAPSHOT_READ'].includes(readStage)
      && ['NBA_ACQUISITION_RECONCILIATION_REQUIRED', 'NBA_ACQUISITION_RECONCILIATION_FAILED'].includes(error.message)) {
      return NextResponse.json({ error: error.message === 'NBA_ACQUISITION_RECONCILIATION_REQUIRED'
        ? 'A prior NBA acquisition is awaiting reconciliation. No duplicate purchase was started.'
        : 'A retained NBA acquisition could not be verified. Diagnostics were recorded; no duplicate purchase was started.',
        code: error.message }, { status: 503, headers });
    }
    if (readStage === 'SNAPSHOT_READ') console.error('[nba] snapshot ranking delivery failed', {
      ...getResearchFailureDiagnostic(error),
      code: error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message) ? error.message : 'UNCLASSIFIED',
    });
    return NextResponse.json({ error: 'Saved NBA research rankings are temporarily unavailable.', code: `NBA_${readStage}_FAILED` }, { status: 503, headers });
  }
}