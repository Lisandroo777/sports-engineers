'use client';

import { useEffect, useState } from 'react';

type CreditStatus = {
  credits?: { lastCost: string | null; used: string | null; remaining: string | null; path: string; updatedAt: number } | null;
  automaticRefresh?: { enabled: boolean; nbaEnabled: boolean; canaryConfigured: boolean; canaryEventValid: boolean; nbaCanaryCredits: number; limits: { perSearchCredits: number; nbaSearchCredits: number; dailyCredits: number; minProviderRemaining: number; requestsPerMinute: number } };
  refreshPreflight?: { dailySpent: number; pendingCredits: number; dailyAvailable: number; balanceCurrent: boolean; nbaCanarySpent: number; nbaCanaryPending: number; nbaCanaryAvailable: number; lastProviderResponseAt: number | null };
};

function credits(value: string | number | null | undefined) {
  if (value == null || !Number.isFinite(Number(value))) return 'Unknown';
  return Number(value).toLocaleString();
}

export function OddsCreditDiagnostics({ missingMarkets }: { missingMarkets?: number }) {
  const [status, setStatus] = useState<CreditStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetch('/api/odds/cache/status?refreshPreflight=1', { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('status unavailable');
        return response.json() as Promise<CreditStatus>;
      })
      .then(data => { if (active) { setStatus(data); setFailed(false); } })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);

  const preflight = status?.refreshPreflight;
  const limits = status?.automaticRefresh?.limits;
  const refreshedAt = preflight?.lastProviderResponseAt ?? status?.credits?.updatedAt ?? null;
  return <section aria-label="Odds credit diagnostics" className="min-w-0 border-y border-white/10 py-3 text-left">
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h3 className="text-xs font-semibold text-slate-200">Odds Credit Status</h3>
      <span className={`text-[11px] font-medium ${status?.automaticRefresh?.nbaEnabled ? 'text-amber-200' : 'text-emerald-300'}`}>
        NBA acquisition {status?.automaticRefresh ? (status.automaticRefresh.nbaEnabled ? 'enabled' : 'disabled') : 'unknown'}
      </span>
    </div>
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-2 text-[11px] sm:grid-cols-3">
      <div><dt className="text-slate-500">Provider credits</dt><dd className="text-slate-200">{credits(status?.credits?.remaining)}</dd></div>
      <div><dt className="text-slate-500">Spent today</dt><dd className="text-slate-200">{credits(preflight?.dailySpent)}</dd></div>
      <div><dt className="text-slate-500">Daily available</dt><dd className="text-slate-200">{credits(preflight?.dailyAvailable)}</dd></div>
      <div><dt className="text-slate-500">Limits</dt><dd className="text-slate-300">NBA {credits(limits?.nbaSearchCredits)} / other {credits(limits?.perSearchCredits)}</dd></div>
      <div><dt className="text-slate-500">Reserve · rate</dt><dd className="text-slate-300">{credits(limits?.minProviderRemaining)} · {credits(limits?.requestsPerMinute)}/min</dd></div>
      <div><dt className="text-slate-500">Last provider response</dt><dd className="text-slate-300">{refreshedAt ? new Date(refreshedAt).toLocaleString() : 'Not recorded'}</dd></div>
    </dl>
    <p className="mt-2 text-[10px] text-slate-500">
      {failed ? 'Credit diagnostics unavailable.' : preflight?.balanceCurrent === false ? 'Provider balance is stale; acquisition is blocked.'
        : preflight?.balanceCurrent === true ? 'Provider balance is current.' : 'Provider balance freshness is unknown.'}
      {missingMarkets == null ? ' Coverage: run research to measure selected-market availability.'
        : missingMarkets > 0 ? ` Missing or incomplete selected markets: ${missingMarkets}.` : ' All selected markets were present in the last research result.'}
      {status?.automaticRefresh?.canaryConfigured && !status.automaticRefresh.canaryEventValid ? ' Canary event configuration is invalid; NBA acquisition is blocked.' : ''}
      {status?.automaticRefresh?.canaryConfigured ? ` Canary remaining: ${credits(preflight?.nbaCanaryAvailable)} / ${credits(status.automaticRefresh.nbaCanaryCredits)}.` : ''}
    </p>
  </section>;
}
