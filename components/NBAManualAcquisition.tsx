'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { requestNBAOneOffTestAuthorization, requestNBAOneOffTestAuthorizationStatus,
  requestNBAOperatorGrant } from '../lib/nba/operatorBrokerClient';
import { NBA_PRIORITY_ACQUISITION_MARKETS } from '../lib/nba/fullSlateScope';
import { NBA_RESEARCH_MARKETS } from '../lib/nba/researchMarkets';
import { hasCurrentNBAResearchQuote } from '../lib/nba/researchRankings';
import type { PresentedPick } from '../lib/nba/presentation/types';
import { NBAPresentationCards, type NBAClientPresentation } from './NBAPresentationCards';
import { isNBAManualAcquisitionOpen } from '../lib/nba/manualAcquisitionDeadline';

type Game = { id: string; gameTime: string; completed: boolean; homeTeam: { displayName: string }; awayTeam: { displayName: string } };
type ResearchPlan = { date: string; planToken: string; regions: string[]; estimatedCredits: number; estimatedRequests: number;
  preparationId: string; expiresAt: number;
  readiness?: { limitations?: string[]; actionablePlayerCount?: number };
  blockReason: string | null; budget: { dailyAvailable: number; providerAvailable: number | null; balanceCurrent?: boolean } | null;
  games: Array<{ gameId: string; eventId: string; matchup: string; commenceTime: string; refreshMarkets: string[]; estimatedCredits: number }> };
type RankedPick = PresentedPick;

const marketIds = [...NBA_PRIORITY_ACQUISITION_MARKETS];
const pendingKey = 'deepside.nba.manual.pending.v1';
const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type OneOffTestAuthorization = { id: string; maxCredits: number; maxRequests: number; expiresAt: number };

export function readSavedOneOffTestAuthorization(value: unknown): OneOffTestAuthorization | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid saved test authorization');
  const authorization = value as Record<string, unknown>;
  if (Object.keys(authorization).sort().join(',') !== 'expiresAt,id,maxCredits,maxRequests'
    || typeof authorization.id !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(authorization.id)
    || !Number.isSafeInteger(authorization.maxCredits) || (authorization.maxCredits as number) < 1
    || (authorization.maxCredits as number) > 1000
    || !Number.isSafeInteger(authorization.maxRequests) || (authorization.maxRequests as number) < 1
    || (authorization.maxRequests as number) > (authorization.maxCredits as number)
    || !Number.isSafeInteger(authorization.expiresAt) || (authorization.expiresAt as number) <= Date.now()) {
    throw new Error('Invalid saved test authorization');
  }
  return { id: authorization.id,
    maxCredits: authorization.maxCredits as number, maxRequests: authorization.maxRequests as number,
    expiresAt: authorization.expiresAt as number };
}

export function oneOffTestAuthorizationGrantField(authorization: OneOffTestAuthorization | null) {
  if (!authorization) throw new Error('ONE_OFF_TEST_AUTHORIZATION_REQUIRED');
  return { testAuthorizationId: authorization.id };
}

export function isCompletedHistoricalResearchResponse(value: unknown, runId: string, date: string): value is {
  status: 'SAVED_HISTORICAL_RESEARCH'; researchSessionId: string; researchAccess: string; candidates: number;
} {
  if (!value || typeof value !== 'object') return false;
  const result = value as Record<string, unknown>;
  return result.status === 'SAVED_HISTORICAL_RESEARCH' && result.runId === runId && result.date === date
    && typeof result.researchSessionId === 'string' && sessionIdPattern.test(result.researchSessionId)
    && typeof result.researchAccess === 'string' && /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(result.researchAccess)
    && Number.isSafeInteger(result.candidates) && (result.candidates as number) > 0
    && result.historical === true && result.fresh === false && result.validatedRecommendations === 0
    && result.paidRequestsMade === false && result.noRetry === true;
}

export function completedHistoricalSessionHref(date: string, sessionId: string, researchAccess: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !sessionIdPattern.test(sessionId)
    || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(researchAccess)) throw new Error('INVALID_HISTORICAL_SESSION_LINK');
  return `/ai?${new URLSearchParams({ sport: 'nba', date, researchSessionId: sessionId })}`
    + `#${new URLSearchParams({ researchAccess })}`;
}

export function currentManualRankings(picks: RankedPick[], tipoff: string | undefined, now: number): RankedPick[] {
  const startsAt = Date.parse(tipoff ?? '');
  if (!Number.isFinite(now) || !Number.isFinite(startsAt) || now >= startsAt) return [];
  return picks.filter(pick => pick?.pricing && hasCurrentNBAResearchQuote(pick, now));
}

type PurchasedResearchIndex = {
  runId: string;
  acquisitionDate: string;
  publicEvidenceKey: string | null;
  researchStatus: 'INCOMPLETE' | 'PUBLISHED';
};

type PurchasedResearchIndexLookup =
  | { status: 'FOUND'; index: PurchasedResearchIndex }
  | { status: 'NOT_FOUND' }
  | { status: 'UNAVAILABLE' };

export async function lookupHostedPurchasedIndex(
  runId: string,
  fetcher: typeof fetch = fetch,
): Promise<PurchasedResearchIndexLookup> {
  const response = await fetcher(`/api/nba/research/manual-run?purchased=${encodeURIComponent(runId)}`, { cache: 'no-store' });
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { status: 'UNAVAILABLE' };
  const result = value as Record<string, unknown>;
  if (response.status === 404 && result.status === 'NOT_FOUND' && result.runId === runId) return { status: 'NOT_FOUND' };
  const candidate = result.index;
  if (!response.ok || result.status !== 'FOUND' || !candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { status: 'UNAVAILABLE' };
  }
  const index = candidate as Record<string, unknown>;
  const acquisitionDate = index.acquisitionDate;
  const publicEvidenceKey = index.publicEvidenceKey;
  const researchStatus = index.researchStatus;
  if (index.runId !== runId || typeof acquisitionDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(acquisitionDate)
    || !(publicEvidenceKey === null || (typeof publicEvidenceKey === 'string' && /^[a-f0-9]{64}$/.test(publicEvidenceKey)))
    || (researchStatus !== 'INCOMPLETE' && researchStatus !== 'PUBLISHED')) return { status: 'UNAVAILABLE' };
  return { status: 'FOUND', index: { runId, acquisitionDate, publicEvidenceKey, researchStatus } };
}

export function NBAManualAcquisition({ date }: { date: string }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(false);
  const [games, setGames] = useState<Game[]>([]);
  const [gameId, setGameId] = useState('');
  const [markets, setMarkets] = useState<string[]>(['player_points', 'player_rebounds', 'player_assists']);
  const [plan, setPlan] = useState<ResearchPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [rankings, setRankings] = useState<RankedPick[]>([]);
  const [presentation, setPresentation] = useState<NBAClientPresentation | null>(null);
  const [pending, setPending] = useState<{ runId: string; date: string } | null>(null);
  const [pendingLoaded, setPendingLoaded] = useState(false);
  const [pendingUnavailable, setPendingUnavailable] = useState(false);
  const [testAuthorization, setTestAuthorization] = useState<OneOffTestAuthorization | null>(null);
  const [testAuthorizationUnavailable, setTestAuthorizationUnavailable] = useState(true);
  const [testBudgetCredits, setTestBudgetCredits] = useState('6');
  const [testBudgetRequests, setTestBudgetRequests] = useState('1');
  const [now, setNow] = useState(() => Date.now());
  const [purchasedDate, setPurchasedDate] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      try {
        const saved = JSON.parse(localStorage.getItem(pendingKey) ?? 'null');
        if (saved && typeof saved.runId === 'string' && typeof saved.date === 'string') setPending(saved);
        else if (saved !== null) throw new Error('Invalid pending state');
      } catch { setPendingUnavailable(true); setMessage('Local acquisition state is unavailable. Reconcile before starting another run.'); }
      setPendingLoaded(true);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    const updateTestAuthorization = () => {
      void requestNBAOneOffTestAuthorizationStatus()
        .then(value => {
          if (!active) return;
          setTestAuthorization(readSavedOneOffTestAuthorization(value));
          setTestAuthorizationUnavailable(false);
        })
        .catch(() => {
          if (!active) return;
          setTestAuthorizationUnavailable(true);
          setMessage('Passkey authorization status is unavailable. No paid request or new budget approval can proceed.');
        });
    };
    const updateStatus = () => {
      void fetch('/api/nba/research/manual-run', { cache: 'no-store' })
        .then(async response => response.ok ? response.json() : null)
        .then(status => { if (active) setEnabled(status?.enabled === true); })
        .catch(() => { if (active) setEnabled(false); });
    };
    updateStatus();
    updateTestAuthorization();
    window.addEventListener('deepside-nba-operator-session-change', updateStatus);
    window.addEventListener('deepside-nba-operator-session-change', updateTestAuthorization);
    void fetch(`/api/nba/schedule?date=${encodeURIComponent(date)}`, { cache: 'no-store' })
      .then(async response => response.ok ? response.json() : null).then(schedule => {
      if (!active) return;
      const upcoming = (Array.isArray(schedule?.data) ? schedule.data : [])
        .filter((game: Game) => !game.completed && Date.parse(game.gameTime) > Date.now());
      setGames(upcoming);
      setGameId(current => upcoming.some((game: Game) => game.id === current) ? current : upcoming[0]?.id ?? '');
    }).catch(() => { if (active) setMessage('Schedule unavailable. No provider quotes were requested.'); });
    return () => { active = false; window.removeEventListener('deepside-nba-operator-session-change', updateStatus);
      window.removeEventListener('deepside-nba-operator-session-change', updateTestAuthorization); };
  }, [date]);

  const currentRankings = currentManualRankings(rankings, plan?.games[0]?.commenceTime, now);
  const testAuthorizationActive = testAuthorization !== null && !testAuthorizationUnavailable && now < testAuthorization.expiresAt;

  async function approveTestAuthorization() {
    const maxCredits = Number(testBudgetCredits);
    const maxRequests = Number(testBudgetRequests);
    if (!Number.isSafeInteger(maxCredits) || maxCredits < 1 || maxCredits > 1000
      || !Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > maxCredits) {
      setMessage('Choose a cumulative test budget of 1–1,000 credits and 1–credits requests. No paid request was made.');
      return;
    }
    setBusy(true);
    setMessage('Approve the cumulative one-off test budget with your passkey. This does not make an odds request.');
    try {
      const authorization = await requestNBAOneOffTestAuthorization({ maxCredits, maxRequests });
      setTestAuthorization(authorization);
      setTestAuthorizationUnavailable(false);
      setMessage(`One-off test authorization ${authorization.id} saved. It will be reused across plans and recovery; no quote request was made.`);
    } catch (error) {
      setMessage(`${error instanceof Error ? error.message : 'Test authorization was not approved.'} No paid request was made.`);
    } finally { setBusy(false); }
  }

  async function deliverCompletedResearch(runId: string, runDate: string) {
    const response = await fetch('/api/nba/research/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'deliver-completed', runId, date: runDate }), cache: 'no-store' });
    const value: unknown = await response.json();
    if (!response.ok || !isCompletedHistoricalResearchResponse(value, runId, runDate)) return null;
    localStorage.removeItem(pendingKey);
    setPending(null);
    setPlan(null);
    setMessage(`Saved ${value.candidates} completed research candidates as historical results. Quotes are expired, estimates are unvalidated, and no additional quote request was made.`);
    router.replace(completedHistoricalSessionHref(runDate, value.researchSessionId, value.researchAccess), { scroll: false });
    return value;
  }

  async function openCompletedResearch(runId: string, runDate: string) {
    setBusy(true); setMessage('Verifying the completed research archive. No quote request will be made.');
    try {
      const saved = await deliverCompletedResearch(runId, runDate);
      if (!saved) setMessage('Completed research is not yet available as a verified historical snapshot. No new quote request was made. Reconcile this run before another acquisition.');
    } catch { setMessage('Completed research could not be read safely. No new quote request was made. Reconcile this run before another acquisition.'); }
    finally { setBusy(false); }
  }

  async function reviewPlan() {
    setBusy(true); setMessage(''); setPlan(null); setSessionId(''); setRankings([]); setPresentation(null);
    try {
      const response = await fetch('/api/nba/research/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'prepare', date, gameId, markets }), cache: 'no-store' });
      const value = await response.json() as ResearchPlan;
      if (!response.ok || value.games?.length !== 1 || value.games[0].gameId !== gameId
        || !value.preparationId || !Number.isFinite(value.expiresAt) || Date.now() >= value.expiresAt
        || !value.planToken || value.estimatedRequests !== 1 || value.estimatedCredits < 1 || value.estimatedCredits > 6
        || ![null, 'PAID_RESEARCH_DISABLED', 'PAID_RESEARCH_UNAUTHORIZED'].includes(value.blockReason)
        || !value.budget || value.budget.balanceCurrent !== true || value.budget.providerAvailable == null
        || value.estimatedCredits > value.budget.dailyAvailable || value.estimatedCredits > value.budget.providerAvailable
        || !value.games[0].refreshMarkets.length
        || !isNBAManualAcquisitionOpen(Date.parse(value.games[0].commenceTime), Date.now())) {
        setMessage('This exact game and market scope is not currently eligible. No paid quote request was made.');
        return;
      }
      setPlan(value);
    } catch { setMessage('Plan check failed. No paid quote request was made.'); }
    finally { setBusy(false); }
  }

  async function authorizeAndRun() {
    if (!testAuthorization || testAuthorizationUnavailable || Date.now() >= testAuthorization.expiresAt) {
      if (testAuthorization && Date.now() >= testAuthorization.expiresAt) setTestAuthorizationUnavailable(true);
      setPlan(null); setMessage('Create or restore a valid one-off passkey test authorization before approving a paid request. No quote request was made.'); return;
    }
    if (!plan || plan.games.length !== 1 || Date.now() >= plan.expiresAt) {
      setPlan(null); setMessage('Preparation expired. Review the exact scope again before approval.'); return;
    }
    setBusy(true); setMessage('Review the exact request and approve it with your passkey.');
    const runId = crypto.randomUUID();
    try {
      const game = plan.games[0];
      const grant = await requestNBAOperatorGrant({ authorizationWorkflow: 'v1-hosted-test',
        date, planToken: plan.planToken, markets,
        regions: plan.regions, estimatedCredits: plan.estimatedCredits, estimatedRequests: 1,
        ...oneOffTestAuthorizationGrantField(testAuthorization),
        selectedGameIds: [game.gameId], game: { gameId: game.gameId, eventId: game.eventId,
          refreshMarkets: game.refreshMarkets, matchup: game.matchup, commenceTime: game.commenceTime } });
      const pendingRun = { runId, date };
      localStorage.setItem(pendingKey, JSON.stringify(pendingRun));
      setPending(pendingRun);
      setMessage('Approved. Dispatching the single bounded quote request and publishing research.');
      let response = await fetch('/api/nba/research/manual-run', { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-deepside-nba-operator-grant': grant },
        body: JSON.stringify({ action: 'acquire', runId, date, gameId, markets, planToken: plan.planToken,
          preparationId: plan.preparationId }), cache: 'no-store' });
      let value = await response.json();
      if (!response.ok && value.code === 'ACQUISITION_PUBLICATION_PENDING') {
        setMessage('The quote cost settled. Retrying publication only; no quote request will be sent again.');
        response = await fetch('/api/nba/research/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'publish', runId, date }), cache: 'no-store' });
        value = await response.json();
        if (!response.ok && value.code === 'ACQUISITION_PUBLICATION_PENDING') {
          const saved = await deliverCompletedResearch(runId, date).catch(() => null);
          if (saved) return;
        }
      }
      if (!response.ok || typeof value.researchSessionId !== 'string') {
        const failedStage = typeof value.failedStage === 'string' && /^[A-Z_]{1,64}$/.test(value.failedStage)
          ? ` Failed stage: ${value.failedStage}.` : '';
        setMessage(`${value.error ?? 'Research did not complete.'}${failedStage} Run ID: ${runId}. Do not retry until reconciled.`);
        return;
      }
      localStorage.removeItem(pendingKey);
      setPending(null);
      setSessionId(value.researchSessionId);
      setMessage(`Published research-only results.${value.cost != null ? ` Provider cost: ${value.cost} credits.` : ''}${Number.isSafeInteger(value.staleQuoteOmissions) && value.staleQuoteOmissions > 0 ? ` ${value.staleQuoteOmissions} stale-quote selections omitted.` : ''} Validated recommendations: 0.`);
      const ranked = await fetch('/api/nba/research/rankings', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ researchSessionId: value.researchSessionId, date, page: 1, pageSize: 20 }), cache: 'no-store' });
      const rankedValue = await ranked.json();
      if (ranked.ok) {
        setNow(Date.now()); setRankings(rankedValue.nbaPresentation?.picks ?? []);
        setPresentation(rankedValue.nbaPresentation ?? null);
      }
      else setMessage(`Research was saved as session ${value.researchSessionId}; rankings readback failed. ${rankedValue.error ?? ''}`);
    } catch (error) {
      setMessage(`${error instanceof Error ? error.message : 'Manual research failed.'} Run ID: ${runId}. No automatic retry was made; reconcile before another acquisition.`);
    } finally { setBusy(false); }
  }

  return <>{enabled && <section className="space-y-3 border-y border-amber-300/20 py-4" aria-label="Manual NBA acquisition">
    <div>
      <h3 className="text-sm font-semibold text-amber-100">Manual single-game research</h3>
      <p className="mt-1 text-xs text-slate-400">One game, up to three supported markets, one odds request, no retries. Automatic and full-slate acquisition remain separate.</p>
    </div>
    <div className="space-y-2 rounded-md border border-amber-300/20 p-3" aria-label="One-off test authorization">
      <p className="text-xs font-semibold text-amber-100">Cumulative one-off test authorization (required for hosted V1 dispatch)</p>
      {testAuthorizationActive
        ? <p className="break-all text-xs text-slate-300">Stable identity: {testAuthorization.id} · total cap {testAuthorization.maxCredits} credits / {testAuthorization.maxRequests} requests · expires {new Date(testAuthorization.expiresAt).toLocaleString()}. The signed authorization is held in an HttpOnly, SameSite cookie and recovered from the server; replans and recovery reuse it.</p>
        : testAuthorization
          ? <p role="alert" className="text-xs text-rose-200">Saved test authorization expired. It cannot authorize recovery or replan; a new independent identity requires a separate explicit passkey approval.</p>
        : <p className="text-xs text-slate-400">Create the stable identity once with your passkey. Plan grants cannot create or reset this budget. No odds request is made by this approval.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs text-slate-400">Cumulative credits
          <input aria-label="One-off test credit cap" type="number" min={1} max={1000} value={testBudgetCredits}
            onChange={event => setTestBudgetCredits(event.target.value)} disabled={busy || !!pending || testAuthorizationUnavailable}
            className="min-h-9 w-28 rounded-md border border-white/10 bg-[#050b18] px-3 text-white" />
        </label>
        <label className="grid gap-1 text-xs text-slate-400">Cumulative requests
          <input aria-label="One-off test request cap" type="number" min={1} max={1000} value={testBudgetRequests}
            onChange={event => setTestBudgetRequests(event.target.value)} disabled={busy || !!pending || testAuthorizationUnavailable}
            className="min-h-9 w-28 rounded-md border border-white/10 bg-[#050b18] px-3 text-white" />
        </label>
        <button type="button" disabled={busy || !pendingLoaded || pendingUnavailable || !!pending || !enabled || testAuthorizationUnavailable}
          onClick={() => void approveTestAuthorization()}
          className="min-h-9 rounded-md border border-amber-200/30 px-3 text-xs font-semibold text-amber-100 disabled:opacity-40">
          {testAuthorization ? 'Approve a distinct new budget with passkey' : 'Create one-off budget with passkey'}
        </button>
      </div>
      {testAuthorizationUnavailable && <p role="alert" className="text-xs text-rose-200">Passkey authorization status is invalid or unavailable. No paid request or new budget approval can proceed until it is reconciled.</p>}
      {testAuthorization && <p className="text-[11px] text-slate-500">A distinct budget requires this separate explicit passkey approval; it does not erase the old identity’s spent or pending usage. The HttpOnly authorization cookie is not available to page scripts.</p>}
    </div>
    <div className="flex flex-wrap gap-3">
      <label className="grid gap-1 text-xs text-slate-400">Game
        <select aria-label="Manual NBA game" value={gameId} onChange={event => { setGameId(event.target.value); setPlan(null); }}
          className="min-h-9 min-w-64 rounded-md border border-white/10 bg-[#050b18] px-3 text-white">
          {games.map(game => <option key={game.id} value={game.id}>{game.awayTeam.displayName} at {game.homeTeam.displayName} · {new Date(game.gameTime).toLocaleTimeString()}</option>)}
        </select>
      </label>
      <fieldset className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <legend className="mb-1 text-xs text-slate-400">Markets (maximum three)</legend>
        {marketIds.map(id => <label key={id} className="flex min-h-8 items-center gap-2 text-xs text-slate-200">
          <input type="checkbox" checked={markets.includes(id)} disabled={!markets.includes(id) && markets.length >= 3}
            onChange={event => { setMarkets(current => event.target.checked ? [...current, id] : current.filter(value => value !== id)); setPlan(null); }} />
          {NBA_RESEARCH_MARKETS.find(market => market.id === id)?.label ?? id}
        </label>)}
      </fieldset>
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy || !pendingLoaded || pendingUnavailable || !!pending || !gameId || !markets.length} onClick={() => void reviewPlan()}
        className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-white disabled:opacity-40">Review exact cost</button>
      {plan && <button type="button" disabled={busy || !pendingLoaded || pendingUnavailable || !!pending
        || testAuthorizationUnavailable || !testAuthorizationActive || now >= plan.expiresAt} onClick={() => void authorizeAndRun()}
        className="min-h-9 rounded-md bg-amber-300 px-3 text-xs font-bold text-slate-950 disabled:opacity-40">Approve with passkey</button>}
    </div>
    {plan && <div className="border-l-2 border-amber-300/50 pl-3 text-xs text-slate-300">
      <p>{plan.games[0].matchup} · {plan.games[0].refreshMarkets.join(', ')} · maximum {plan.estimatedCredits} credits · 1 request</p>
      <p className="mt-1 text-slate-400">Daily available: {plan.budget?.dailyAvailable} · provider available: {plan.budget?.providerAvailable} · no retries</p>
      {!!plan.readiness?.limitations?.length && <p className="mt-1 text-amber-100">Official availability unconfirmed. Research-only estimates, not actionable recommendations.</p>}
    </div>}
    {message && <p role="status" className="break-words text-xs text-amber-100">{message}</p>}
    {pending && <div role="alert" className="space-y-2 break-words text-xs text-amber-100">
      <p>Unresolved run: {pending.runId} ({pending.date}). Reconcile this run before another acquisition.</p>
      <button type="button" disabled={busy} onClick={() => void openCompletedResearch(pending.runId, pending.date)}
        className="min-h-9 rounded-md border border-amber-200/30 px-3 font-semibold text-amber-100 disabled:opacity-40">
        Open completed research
      </button>
    </div>}
    {sessionId && <p className="text-xs text-slate-400">Saved session: {sessionId} · unvalidated research, not a recommendation.{' '}
      <a className="underline" href={`/ai?sport=nba&date=${encodeURIComponent(date)}&researchSessionId=${encodeURIComponent(sessionId)}`}>Open saved research</a></p>}
    {!!rankings.length && !currentRankings.length && <p role="status" className="text-xs text-amber-100">Saved research is no longer current. No quote refresh was started.</p>}
    {!!currentRankings.length && presentation && <NBAPresentationCards presentation={{ ...presentation, picks: currentRankings }}
      researchSessionId={sessionId} date={date} />}
    <p className="text-[11px] text-slate-500">Quotes may expire. Synthetic quotes are never used in this manual pathway. No probability, EV or validated pick is implied by a research rank.</p>
  </section>}
    <PurchasedResearchRecovery key="purchased-research" />
  </>;
}

export function PurchasedResearchRecovery() {
  const router = useRouter();
  const [runId, setRunId] = useState('');
  const [message, setMessage] = useState('');
  const [complete, setComplete] = useState(false);
  const [open, setOpen] = useState(false);
  const [hosted, setHosted] = useState(false);
  const [archivedReady, setArchivedReady] = useState(false);
  const [purchaseDate, setPurchaseDate] = useState('');
  const [reportUrl, setReportUrl] = useState('');
  const [busy, setBusy] = useState(false);

  async function lookup() {
    setComplete(false); setOpen(false); setHosted(false); setArchivedReady(false); setPurchaseDate(''); setReportUrl(''); setMessage(''); setBusy(true);
    try {
      const purchaseLookup = await lookupHostedPurchasedIndex(runId.trim());
      if (purchaseLookup.status === 'FOUND') {
        const purchase = purchaseLookup.index;
        const evidenceRetained = typeof purchase.publicEvidenceKey === 'string';
        setHosted(true);
        setArchivedReady(evidenceRetained);
        setPurchaseDate(purchase.acquisitionDate);
        setMessage(`Purchased. ${evidenceRetained ? 'Evidence retained.' : 'Evidence unavailable.'} ${purchase.researchStatus === 'PUBLISHED' ? 'Fresh publication completed previously.' : 'Research incomplete.'} Current quote freshness is not established.`);
        return;
      }
      if (purchaseLookup.status === 'UNAVAILABLE') {
        setMessage('Purchased index lookup failed. Archived lookup was not attempted.');
        return;
      }
      const response = await fetch(`/api/nba/research/local-purchased?runId=${encodeURIComponent(runId.trim())}`, { cache: 'no-store' });
      const result = await response.json();
      if (response.ok && result.status === 'COMPLETE' && result.runId === runId.trim()) {
        setComplete(true);
        setReportUrl('/research/nba-historical');
        setMessage(`Historical research complete: ${result.candidates} selections. Unvalidated and not current.`);
        return;
      }
      const historicalResponse = await fetch(`/api/nba/research/hosted-historical?runId=${encodeURIComponent(runId.trim())}&view=metadata`, { cache: 'no-store' });
      const historical = await historicalResponse.json();
      if (historicalResponse.ok && historical.status === 'COMPLETE' && historical.runId === runId.trim()
        && historical.historical === true && historical.validated === false) {
        setComplete(true);
        setReportUrl(`/research/nba-historical?runId=${encodeURIComponent(historical.runId)}`);
        setMessage(`Historical research complete: ${historical.candidates} selections. Unvalidated and not current.`);
        return;
      }
      setMessage('No verified purchase found or operator access unavailable.');
    } catch { setMessage('Purchase lookup unavailable.'); }
    finally { setBusy(false); }
  }

  async function resumeArchived() {
    if (!archivedReady || !/^\d{4}-\d{2}-\d{2}$/.test(purchaseDate)) return;
    setBusy(true);
    try {
      let completed = -1;
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const response = await fetch('/api/nba/research/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'archived-research', runId: runId.trim(), date: purchaseDate }), cache: 'no-store' });
        const result = await response.json();
        if (!response.ok || result.runId !== runId.trim() || result.historical !== true || result.fresh !== false
          || !Number.isSafeInteger(result.completedPlayers) || !Number.isSafeInteger(result.totalPlayers)
          || result.completedPlayers < 0 || result.completedPlayers > result.totalPlayers || result.completedPlayers <= completed) {
          throw new Error('ARCHIVED_RESEARCH_INTERRUPTED');
        }
        completed = result.completedPlayers;
        if (result.status === 'COMPLETE' && completed === result.totalPlayers) {
          setComplete(true); setHosted(false);
          setReportUrl(`/research/nba-historical?runId=${encodeURIComponent(runId.trim())}`);
          setMessage(`Historical research complete: ${result.candidates} selections. Unvalidated and not current.`);
          return;
        }
        if (result.status !== 'IN_PROGRESS') throw new Error('ARCHIVED_RESEARCH_INTERRUPTED');
        setMessage(`Research in progress: ${completed} of ${result.totalPlayers} players completed. Archived quotes are not current.`);
      }
      throw new Error('ARCHIVED_RESEARCH_INTERRUPTED');
    } catch { setMessage('Research interrupted or unavailable. Verified completed batches can be resumed without another purchase.'); }
    finally { setBusy(false); }
  }

  async function resume() {
    setBusy(true);
    try {
      const dateResponse = await fetch(`/api/nba/research/manual-run?purchased=${encodeURIComponent(runId.trim())}`, { cache: 'no-store' });
      const purchase = await dateResponse.json();
      if (!dateResponse.ok || purchase.status !== 'FOUND' || purchase.index?.runId !== runId.trim()
        || !/^\d{4}-\d{2}-\d{2}$/.test(purchase.index?.acquisitionDate ?? '')) throw new Error('PURCHASE_UNAVAILABLE');
      const response = await fetch('/api/nba/research/manual-run', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'resume', runId: runId.trim(), date: purchase.index.acquisitionDate }), cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || typeof result.researchSessionId !== 'string') {
        setMessage('Stored publication could not resume. No new purchase was requested.'); return;
      }
      setMessage(`Stored research session ${result.researchSessionId} resumed. No new purchase was requested.`);
    } catch { setMessage('Stored research could not resume. No new purchase was requested.'); }
    finally { setBusy(false); }
  }

  async function openCompleted() {
    setBusy(true);
    try {
      const selectedRun = runId.trim();
      const response = await fetch('/api/nba/research/manual-run', { method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'deliver-completed', runId: selectedRun, date: purchaseDate }), cache: 'no-store' });
      const result: unknown = await response.json();
      if (!response.ok || !isCompletedHistoricalResearchResponse(result, selectedRun, purchaseDate)) {
        setMessage('Completed research is unavailable or could not be verified. No quote request was made.');
        return;
      }
      router.replace(completedHistoricalSessionHref(purchaseDate, result.researchSessionId, result.researchAccess), { scroll: false });
    } catch { setMessage('Completed research could not be read safely. No quote request was made.'); }
    finally { setBusy(false); }
  }

  return <div className="mt-3 border-t border-white/10 pt-3" aria-label="Purchased Research">
    <h4 className="text-xs font-semibold text-slate-200">Purchased Research</h4>
    <p className="mt-1 text-[11px] text-slate-400">Historical purchases · never repurchases odds · research status is separate from live freshness.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <input aria-label="Purchased run ID" value={runId} disabled={busy} onChange={event => { setRunId(event.target.value); setComplete(false); setOpen(false); setHosted(false); setArchivedReady(false); setPurchaseDate(''); setReportUrl(''); }} className="min-h-9 min-w-64 rounded-md border border-white/10 bg-[#050b18] px-3 text-xs text-white" placeholder="Run ID" />
      <button type="button" disabled={busy || !runId.trim()} onClick={() => void lookup()} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-white">Lookup purchase</button>
      <button type="button" disabled={!complete} onClick={() => setOpen(true)} className="min-h-9 rounded-md border border-cyan-300/30 px-3 text-xs font-semibold text-cyan-100 disabled:opacity-40">Open stored research</button>
      {hosted && /^\d{4}-\d{2}-\d{2}$/.test(purchaseDate) && <button type="button" disabled={busy}
        onClick={() => void openCompleted()} className="min-h-9 rounded-md border border-cyan-300/30 px-3 text-xs font-semibold text-cyan-100 disabled:opacity-40">Open completed research</button>}
      {hosted && <button type="button" disabled={busy} onClick={() => void resume()} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-white disabled:opacity-40">Resume stored publication</button>}
      {hosted && archivedReady && <button type="button" disabled={busy} onClick={() => void resumeArchived()} className="min-h-9 rounded-md border border-cyan-300/30 px-3 text-xs font-semibold text-cyan-100 disabled:opacity-40">Resume historical research</button>}
    </div>
    {message && <p role="status" className="mt-2 text-xs text-slate-300">{message}</p>}
    {open && <iframe title="Historical purchased research" src={reportUrl} className="mt-3 h-[80vh] w-full border border-white/10" />}
  </div>;
}