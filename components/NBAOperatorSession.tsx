'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import { authenticateNBAOperator, beginPasskeyEnrollment, finishPasskeyEnrollment,
  authorizeNBAOneOffTestBudget, readNBAOneOffTestAuthorization, readNBAOperatorSessionStatus } from '../lib/nba/operatorPasskeyClient';
import { NBAHostedAcquisition } from './NBAHostedAcquisition';

const PurchasedResearchRecovery = dynamic(
  () => import('./NBAManualAcquisition').then(module => module.PurchasedResearchRecovery),
);

export function NBAOperatorSession({ allowEnrollment = true, date, initialGameId = "", hasExplicitGameSelection = Boolean(initialGameId) }:
  { allowEnrollment?: boolean; date: string; initialGameId?: string; hasExplicitGameSelection?: boolean }) {
  const [authorized, setAuthorized] = useState<boolean | null>(null);
  const [statusUnavailable, setStatusUnavailable] = useState(false);
  const [statusRevision, setStatusRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [testAuthorization, setTestAuthorization] = useState<Awaited<ReturnType<typeof readNBAOneOffTestAuthorization>>>(null);
  const [testAuthorizationUnavailable, setTestAuthorizationUnavailable] = useState(true);
  const [testCredits, setTestCredits] = useState('6');
  const [testRequests, setTestRequests] = useState('1');
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [enrollment, setEnrollment] = useState<Awaited<ReturnType<typeof beginPasskeyEnrollment>> | null>(null);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    void readNBAOperatorSessionStatus(fetch, controller.signal)
      .then(result => { if (active) { setAuthorized(result); setStatusUnavailable(false); } })
      .catch(() => { if (active) { setAuthorized(null); setStatusUnavailable(true); } })
      .finally(() => window.clearTimeout(timeout));
    void readNBAOneOffTestAuthorization().then(current => {
      if (!active) return;
      setTestAuthorization(current);
      setTestAuthorizationUnavailable(false);
    }).catch(() => { if (active) setTestAuthorizationUnavailable(true); });
    const refresh = () => { setStatusRevision(value => value + 1); };
    window.addEventListener('deepside-nba-operator-session-change', refresh);
    return () => { active = false; window.clearTimeout(timeout); controller.abort();
      window.removeEventListener('deepside-nba-operator-session-change', refresh); };
  }, [statusRevision]);
  async function activate() {
    setBusy(true); setError(null); setMessage(null);
    try {
      await authenticateNBAOperator(null);
      setAuthorized(true);
      window.dispatchEvent(new Event('deepside-nba-operator-session-change'));
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Passkey authentication failed.'); }
    finally { setBusy(false); }
  }
  async function startEnrollment() {
    setBusy(true); setError(null); setMessage(null);
    try { setEnrollment(await beginPasskeyEnrollment()); }
    catch (issue) { setError(issue instanceof Error ? issue.message : 'Passkey enrollment failed.'); }
    finally { setBusy(false); }
  }
  async function finishEnrollment() {
    if (!enrollment) return;
    setBusy(true); setError(null);
    try {
      await finishPasskeyEnrollment(enrollment.code, enrollment.options);
      setEnrollment(null);
      setMessage('Passkey enrolled. Activate the operator session to continue.');
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Passkey enrollment failed.'); }
    finally { setBusy(false); }
  }
  async function revoke() {
    setBusy(true); setError(null); setMessage(null);
    try {
      const response = await fetch('/api/nba/operator-session', { method: 'DELETE' });
      if (!response.ok) throw new Error('Session revocation could not be confirmed.');
      setAuthorized(false);
      window.dispatchEvent(new Event('deepside-nba-operator-session-change'));
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Session revocation failed.'); }
    finally { setBusy(false); }
  }
  async function approveTestAuthorization() {
    const maxCredits = Number(testCredits);
    const maxRequests = Number(testRequests);
    if (!Number.isSafeInteger(maxCredits) || maxCredits < 1 || maxCredits > 1000
      || !Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > maxCredits) {
      setError('Choose a cumulative cap of 1–1,000 credits and 1–credits requests.');
      return;
    }
    setBusy(true); setError(null); setMessage('Approve a separate one-off cumulative test budget with your passkey.');
    try {
      const next = await authorizeNBAOneOffTestBudget({ maxCredits, maxRequests });
      setTestAuthorization(next);
      setTestAuthorizationUnavailable(false);
      setMessage(`One-off authorization ${next.id} approved. No quote request was made.`);
      window.dispatchEvent(new Event('deepside-nba-operator-session-change'));
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Test authorization was not approved.'); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-3 border-b border-white/10 py-2 text-xs text-slate-300">
    <span aria-live="polite">{authorized === null ? statusUnavailable ? 'Operator session status unavailable' : 'Checking operator session…'
      : authorized ? 'Operator session active · research-only' : 'Operator session inactive'}</span>
    <span className="text-slate-400">Paid quotes require separate passkey approval for the exact request.</span>
    {statusUnavailable && <button type="button" disabled={busy} onClick={() => setStatusRevision(value => value + 1)}
      className="min-h-9 px-2 font-semibold text-sky-300 disabled:opacity-50">Retry session status</button>}
    {authorized !== null && <button type="button" disabled={busy} onClick={authorized ? revoke : activate}
      className="min-h-9 px-2 font-semibold text-sky-300 disabled:opacity-50">
      {busy ? 'Verifying...' : authorized ? 'End operator session' : 'Activate with passkey'}
    </button>}
    {allowEnrollment && authorized === false && !enrollment && <button type="button" disabled={busy} onClick={startEnrollment}
      className="min-h-9 px-2 font-semibold text-sky-300 disabled:opacity-50">Set up passkey</button>}
    {enrollment && <div className="w-full space-y-2">
      <p>Send this one-time enrollment code to the DeepSide assistant. After it is confirmed, finish setup here.
        The code expires in ten minutes.</p>
      <code className="block break-all select-all text-white">{enrollment.code}</code>
      <button type="button" disabled={busy} onClick={finishEnrollment}
        className="min-h-9 px-2 font-semibold text-sky-300 disabled:opacity-50">Finish passkey setup</button>
    </div>}
    {authorized && <div className="w-full space-y-2 rounded-md border border-amber-300/20 p-3">
      <p className="font-semibold text-amber-100">One-off cumulative test authorization for normal NBA search</p>
      {testAuthorization && !testAuthorizationUnavailable
        ? <p className="break-all text-slate-300">Identity {testAuthorization.id} · {testAuthorization.maxCredits} credits / {testAuthorization.maxRequests} requests · expires {new Date(testAuthorization.expiresAt).toLocaleString()}. Replans reuse this identity.</p>
        : <p className="text-slate-400">A separate initial budget approval is required before a paid NBA search. Recovery will never create one.</p>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-slate-400">Cumulative credits
          <input aria-label="NBA search test credit cap" type="number" min={1} max={1000} value={testCredits}
            onChange={event => setTestCredits(event.target.value)} disabled={busy || testAuthorizationUnavailable}
            className="min-h-9 w-24 rounded-md border border-white/10 bg-[#050b18] px-2 text-white" />
        </label>
        <label className="grid gap-1 text-slate-400">Cumulative requests
          <input aria-label="NBA search test request cap" type="number" min={1} max={1000} value={testRequests}
            onChange={event => setTestRequests(event.target.value)} disabled={busy || testAuthorizationUnavailable}
            className="min-h-9 w-24 rounded-md border border-white/10 bg-[#050b18] px-2 text-white" />
        </label>
        <button type="button" disabled={busy || !authorized || testAuthorizationUnavailable}
          onClick={() => void approveTestAuthorization()}
          className="min-h-9 px-2 font-semibold text-amber-100 disabled:opacity-50">
          {testAuthorization ? 'Approve a distinct new budget' : 'Create budget with separate passkey approval'}
        </button>
      </div>
      {testAuthorizationUnavailable && <p role="alert" className="text-rose-300">Authorization status is unavailable. No paid search or new budget approval can proceed.</p>}
      <NBAHostedAcquisition date={date} initialGameId={initialGameId} hasExplicitGameSelection={hasExplicitGameSelection} />
      <PurchasedResearchRecovery />
    </div>}
    {message && <span role="status">{message}</span>}
    {error && <span role="alert" className="text-rose-300">{error}</span>}
  </div>;
}
