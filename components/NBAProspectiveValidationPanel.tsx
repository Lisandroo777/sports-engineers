'use client';

import { useEffect, useState } from 'react';

interface ProspectiveReport {
  publishable: false;
  outcome: 'PROSPECTIVE_RESEARCH_ONLY';
  counts: { capturedPredictions: number; integrityVerified: number; integrityUnverified: number; settled: number; bets: number; pending: number; wins: number; losses: number; pushes: number; void: number; ungradable: number };
  roi: number | null;
  roi95: [number, number] | null;
  expectedCalibrationError: number | null;
  brier: number | null;
  frozenMinimumBets: number;
  progressPercent: number;
  status: string;
}

function percent(value: number | null) { return value == null ? '—' : `${(value * 100).toFixed(1)}%`; }

export function NBAProspectiveValidationPanel() {
  const [report, setReport] = useState<ProspectiveReport | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch('/api/nba/prospective-validation', { cache: 'no-store' });
        if (!response.ok) throw new Error('Ledger unavailable');
        const payload = await response.json() as { report?: ProspectiveReport };
        if (active) { setReport(payload.report ?? null); setUnavailable(false); }
      } catch {
        if (active) setUnavailable(true);
      }
      if (active) timer = setTimeout(refresh, 60_000);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, []);

  return <section aria-label="NBA prospective validation progress" className="space-y-3 border-t border-white/10 pt-4" data-validation-status="research-only">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h2 className="text-xs font-bold uppercase text-emerald-300">NBA V2 prospective validation · Research only</h2>
        <p className="mt-1 text-[11px] text-slate-400">Frozen model · Unvalidated · Never a recommendation</p>
      </div>
      <span className="rounded border border-amber-400/30 px-2 py-1 text-[10px] font-semibold uppercase text-amber-200">Not publishable</span>
    </div>
    {unavailable && <p role="status" className="text-xs text-slate-400">Prospective ledger unavailable or access not authorized.</p>}
    {!report && !unavailable && <p role="status" className="text-xs text-slate-400">Loading prospective validation status…</p>}
    {report && <>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
        <Metric label="Captured" value={report.counts.capturedPredictions.toLocaleString()} />
        <Metric label="Integrity verified" value={report.counts.integrityVerified.toLocaleString()} />
        <Metric label="Integrity unverified" value={report.counts.integrityUnverified.toLocaleString()} />
        <Metric label="Verified pending" value={report.counts.pending.toLocaleString()} />
        <Metric label="Legacy graded" value={report.counts.settled.toLocaleString()} />
        <Metric label="Legacy bets" value={`${report.counts.bets.toLocaleString()} / ${report.frozenMinimumBets.toLocaleString()}`} />
        <Metric label="Diagnostic ROI" value={percent(report.roi)} />
        <Metric label="Diagnostic ECE" value={percent(report.expectedCalibrationError)} />
      </div>
      {report.counts.integrityUnverified > 0 && <p role="status" className="text-xs text-amber-200">
        {report.counts.integrityUnverified} records quarantined: full-content integrity unverified. Excluded from settlement and diagnostics.
      </p>}
      <div className="h-1.5 overflow-hidden rounded bg-white/10" role="progressbar" aria-label="Diagnostic legacy bet count relative to minimum, not validation progress"
        aria-valuemin={0} aria-valuemax={100} aria-valuenow={report.progressPercent}>
        <div className="h-full bg-emerald-400" style={{ width: `${report.progressPercent}%` }} />
      </div>
      <p className="text-[11px] text-slate-400">Diagnostic 95% ROI interval: {report.roi95 ? `${percent(report.roi95[0])} to ${percent(report.roi95[1])}` : 'insufficient legacy bets'} · Brier {report.brier?.toFixed(4) ?? '—'} · Pending {report.counts.pending}</p>
      <p className="text-[11px] text-slate-500">{report.status}</p>
    </>}
  </section>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 border-l border-white/10 pl-2">
    <p className="text-[9px] uppercase text-slate-500">{label}</p>
    <p className="truncate text-xs font-semibold text-slate-200">{value}</p>
  </div>;
}