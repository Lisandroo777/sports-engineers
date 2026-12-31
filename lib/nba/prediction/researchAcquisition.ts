import { assertNotCacheOnlyOddsRequest, isPaidRefreshAllowed, withBoundedOddsRequest,
  withOneRunPaidRefresh, OddsRefreshNotAuthorizedError } from '../../odds/client';
import type { OddsEvent } from '../../odds/types';
import { NBA_VERIFIED_RESEARCH_MARKETS, loadNBAResearchReceipt, nbaResearchMarketCoverage, storeNBAResearchReceipt, validResearchReceipt, type NBAResearchReceipt } from './researchReceipt';
import { kvEval } from '../../storage/kv';
import { previewStoragePrefix } from '../../storage/previewNamespace';
import { requirePreviewPointsCharge } from './previewPointsAccounting';
import { hasPreviewNBAPropsAuthority } from './previewPropsAuthority';
import { captureV1HostedReceipt, V1ReceiptCaptureError, type V1ReceiptArchive, type V1ReceiptIdentity } from './v1HostedReceiptCapture';

export class V1AcquisitionCustody {
  private claimed = false;
  readonly approved: V1ReceiptIdentity;
  constructor(approved: V1ReceiptIdentity, readonly archive: V1ReceiptArchive) {
    this.approved = Object.freeze({ ...approved });
  }
  get consumed(): boolean { return this.claimed; }
  claim(): void {
    if (this.claimed) throw new OddsRefreshNotAuthorizedError('NBA V1 custody already consumed; no retry.');
    this.claimed = true;
  }
}

export async function acquireNBAResearchReceipt(event: OddsEvent, requested: string[], beforeProviderRequest?: () => Promise<void>, custody?: V1AcquisitionCustody): Promise<void> {
  if (custody) {
    if (process.env.VERCEL_ENV === 'preview') throw new OddsRefreshNotAuthorizedError('NBA V1 custody is not enabled for preview; no request made.');
    throw new OddsRefreshNotAuthorizedError('NBA V1 custody is not integrated with verified authorization and settlement; stop with no retry.');
  }
  if (process.env.VERCEL_ENV === 'preview' && !hasPreviewNBAPropsAuthority()
    && requested.length === 1 && requested[0] === 'player_points') {
    return acquirePreviewNBAPlayerPointsReceipt(event, beforeProviderRequest);
  }
  try { return await acquireReceipt(event, requested, beforeProviderRequest, false, custody); }
  catch (error) {
    if (custody) throw new OddsRefreshNotAuthorizedError('NBA V1 receipt custody uncertain; stop with no retry.');
    throw error;
  }
}

export async function acquirePreviewNBAPlayerPointsReceipt(event: OddsEvent, beforeProviderRequest?: () => Promise<void>): Promise<void> {
  if (process.env.VERCEL_ENV !== 'preview' || previewStoragePrefix() !== 'preview:deepside-nba-research-v1:') {
    throw new Error('NBA_PREVIEW_POINTS_SCOPE_REJECTED');
  }
  return acquireReceipt(event, ['player_points'], async () => {
    await beforeProviderRequest?.();
    const result = await kvEval<string>("return redis.call('SET', KEYS[1], ARGV[1], 'NX') or ''",
      [`nba-preview-points-dispatch:v1:${event.id}`], ['DISPATCH_CLAIMED_NO_RETRY']);
    if (result !== 'OK') throw new Error('NBA_PREVIEW_POINTS_DISPATCH_CONSUMED_NO_RETRY');
  }, true);
}

async function acquireReceipt(event: OddsEvent, requested: string[], beforeProviderRequest?: () => Promise<void>, strictPointsAccounting = false, custody?: V1AcquisitionCustody): Promise<void> {
  const strictPropsAccounting = hasPreviewNBAPropsAuthority();
  const selected = NBA_VERIFIED_RESEARCH_MARKETS.filter(key => requested.includes(key));
  if (!selected.length) return;
  const expected = { id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam };
  const cached = await loadNBAResearchReceipt(event.id);
  const markets = nbaResearchMarketCoverage(cached, expected, selected).filter(market => market.needsRefresh).map(market => market.id);
  if (custody && markets.length !== selected.length) throw new OddsRefreshNotAuthorizedError('NBA V1 cached receipt custody is unverified; no request made.');
  if (!markets.length) return;
  if (!isPaidRefreshAllowed('nba')) throw new OddsRefreshNotAuthorizedError('NBA live research is disabled; cache-only research remains available.');
  if (!/^[a-f0-9]{32}$/.test(event.id) || !event.homeTeam || !event.awayTeam || event.homeTeam === event.awayTeam
    || !Number.isFinite(Date.parse(event.commenceTime)) || Date.parse(event.commenceTime) <= Date.now()) throw new Error('Exact upcoming NBA event required.');
  const path = `/sports/basketball_nba/events/${event.id}/odds`;
  const params = { regions: 'us,us2', markets: markets.join(','), oddsFormat: 'american' };
  const key = new URL(`https://api.the-odds-api.com/v4${path}`);
  Object.entries(params).forEach(([name, value]) => key.searchParams.set(name, value));
  const data = await withOneRunPaidRefresh(() => withBoundedOddsRequest<NBAResearchReceipt['data'] | { previewPointsFailure: Error } | { custodyFailure: true }>(path, params, async () => {
    const afterLock = await loadNBAResearchReceipt(event.id);
    const outstanding = nbaResearchMarketCoverage(afterLock, expected, markets).filter(market => market.needsRefresh).map(market => market.id);
    if (custody && outstanding.length !== markets.length) throw new OddsRefreshNotAuthorizedError('NBA V1 cached receipt custody is unverified; no request made.');
    if (!outstanding.length && afterLock) return { data: afterLock.data, credits: '0', remaining: null };
    const apiKey = process.env.THE_ODDS_API_KEY?.trim();
    if (!apiKey) throw new Error('Odds provider credential unavailable.');
    const url = new URL(key);
    url.searchParams.set('markets', outstanding.join(','));
    url.searchParams.set('apiKey', apiKey);
    if (custody) {
      let credits: string | null = null;
      let remaining: string | null = null;
      try {
        custody.claim();
        await beforeProviderRequest?.();
        const captured = await captureV1HostedReceipt({ approved: custody.approved, eventId: event.id,
          planHash: custody.approved.planHash, url: url.toString(), archive: custody.archive,
          dispatch: request => {
            assertNotCacheOnlyOddsRequest();
            return fetch(request, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(45000) });
          } });
        credits = captured.cost.headers['x-requests-last'] ?? null;
        remaining = captured.cost.headers['x-requests-remaining'] ?? null;
        if (captured.cost.status == null || captured.cost.status < 200 || captured.cost.status >= 300
          || credits == null || !Number.isSafeInteger(Number(credits)) || Number(credits) > outstanding.length * 2
          || captured.cost.invalidHeaders.length) throw new Error('CUSTODY_RESPONSE_UNCERTAIN');
        const capturedData = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(captured.body)) as NBAResearchReceipt['data'];
        const receipt: NBAResearchReceipt = { data: capturedData, observedAt: captured.bodyCompletedAt, requestedMarkets: outstanding, regions: ['us', 'us2'] };
        if (!validResearchReceipt(receipt, expected)) throw new Error('CUSTODY_RECEIPT_IDENTITY');
        await storeNBAResearchReceipt(receipt);
        return { data: capturedData, credits, remaining };
      } catch (error) {
        if (error instanceof V1ReceiptCaptureError) {
          credits = error.cost.headers['x-requests-last'] ?? null;
          remaining = error.cost.headers['x-requests-remaining'] ?? null;
        }
        return { data: { custodyFailure: true as const }, credits, remaining, retainLock: true };
      }
    }
    let response: Response;
    await beforeProviderRequest?.();
    assertNotCacheOnlyOddsRequest();
    try { response = await fetch(url, { headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(45000) }); }
    catch {
      if (strictPropsAccounting) throw new OddsRefreshNotAuthorizedError('NBA Preview quote transport failure; stop with no retry.');
      throw new Error('NBA research quote transport failure; no automatic retry.');
    }
    const credits = response.headers.get('x-requests-last');
    const remaining = response.headers.get('x-requests-remaining');
    if (strictPropsAccounting && (credits == null || !/^\d+$/.test(credits)
      || !Number.isSafeInteger(Number(credits)) || Number(credits) > outstanding.length * 2 || !response.ok)) {
      await response.body?.cancel().catch(() => {});
      return { data: { previewPointsFailure: new OddsRefreshNotAuthorizedError('NBA Preview provider cost or response is uncertain; stop with no retry.') }, credits, remaining };
    }
    if (strictPointsAccounting) {
      try {
        requirePreviewPointsCharge(credits);
        if (!response.ok) throw new Error(`NBA research quotes unavailable (HTTP ${response.status}); no retry.`);
        const data = await response.json() as NBAResearchReceipt['data'];
        await storeNBAResearchReceipt({ data, observedAt: new Date().toISOString(), requestedMarkets: outstanding, regions: ['us', 'us2'] });
        return { data, credits, remaining };
      } catch (error) {
        await response.body?.cancel().catch(() => {});
        return { data: { previewPointsFailure: error instanceof Error ? error : new Error('NBA_PREVIEW_POINTS_RESPONSE_UNCERTAIN_NO_RETRY') }, credits, remaining };
      }
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`NBA research quotes unavailable (HTTP ${response.status}).`); }
    const data = await response.json() as NBAResearchReceipt['data'];
    await storeNBAResearchReceipt({ data, observedAt: new Date().toISOString(), requestedMarkets: outstanding, regions: ['us', 'us2'] });
    return { data, credits, remaining };
  }, { read: async () => {
    const current = await loadNBAResearchReceipt(event.id);
    const coverage = nbaResearchMarketCoverage(current, expected, markets);
    if (custody && coverage.some(market => !market.needsRefresh)) throw new OddsRefreshNotAuthorizedError('NBA V1 cached receipt custody is unverified; no request made.');
    return current && coverage.every(market => !market.needsRefresh) ? current.data : null;
  }, waitForShared: true }), { forceFresh: true, maxRequests: 1, maxCredits: markets.length * 2, allowedRequestKeys: [key.toString()], sport: 'nba' });
  if ('custodyFailure' in data) throw new OddsRefreshNotAuthorizedError('NBA V1 receipt custody uncertain; stop with no retry.');
  if ((strictPointsAccounting || strictPropsAccounting) && 'previewPointsFailure' in data) throw data.previewPointsFailure;
}