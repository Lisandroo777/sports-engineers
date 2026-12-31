import { useEffect, useState } from 'react';
import type { NBAV2ResearchDiagnostic as NBAV2Diagnostic } from '../lib/nba/prediction/v2/researchDiagnostics';
import { PlayerHeadshot } from './PlayerHeadshot';

function percent(value: number | null, digits = 1): string {
  return value == null ? 'Unavailable' : `${(value * 100).toFixed(digits)}%`;
}

function number(value: number | null, digits = 1): string {
  return value == null ? 'Unavailable' : value.toFixed(digits);
}

function quoteLabel(row: NBAV2Diagnostic): string {
  if (row.odds == null || !row.book) return 'No verified price';
  if (!row.quoteTimestamp) return `${row.priceFreshness} · timestamp missing`;
  return `${row.priceFreshness} · observed ${new Date(row.quoteTimestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

export function classifyNBAV2DisplayDiagnostic(row: NBAV2Diagnostic, now: number): NBAV2Diagnostic {
  const quoteAt = row.quoteTimestamp == null ? Number.NaN : Date.parse(row.quoteTimestamp);
  const freshness: NBAV2Diagnostic['priceFreshness'] = !Number.isFinite(quoteAt) || quoteAt > now ? 'UNKNOWN'
    : now - quoteAt <= 5 * 60_000 ? 'LIVE' : now - quoteAt <= 12 * 60 * 60_000 ? 'STALE' : 'EXPIRED';
  if (freshness === 'LIVE' && freshness === row.priceFreshness) return row;
  return { ...row, priceFreshness: freshness,
    status: freshness === 'LIVE' ? row.status : freshness === 'UNKNOWN' ? row.status : 'STALE_PRICE',
    hypotheticalEvPercent: freshness === 'LIVE' ? row.hypotheticalEvPercent : null };
}

export function NBAV2EarlySeasonResearch({ diagnostics }: { diagnostics: NBAV2Diagnostic[] }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  if (!diagnostics.length) return null;
  const displayRows = diagnostics.map(row => classifyNBAV2DisplayDiagnostic(row, now));
  const freshPrices = displayRows.filter(row => row.priceFreshness === 'LIVE' && row.status === 'EVALUATED').length;
  const orderedDiagnostics = [...displayRows].sort((first, second) => Number(second.priceFreshness === 'LIVE') - Number(first.priceFreshness === 'LIVE')
    || (second.hypotheticalEvPercent ?? -Infinity) - (first.hypotheticalEvPercent ?? -Infinity));
  return <section aria-labelledby="nba-early-season-heading" className="space-y-3 border-t border-amber-400/20 pt-4">
    <header className="space-y-1">
      <h2 id="nba-early-season-heading" className="text-xs font-bold uppercase text-amber-300">Early-season research · Unvalidated V2 estimates · Not picks</h2>
      <p className="text-[11px] leading-5 text-slate-400">Prior-season player history is a labeled baseline, not current-season evidence. Probabilities are unvalidated; hypothetical EV is shown only for a timestamped fresh price and is not a verified edge.</p>
      <p className="text-[11px] text-slate-500">{diagnostics.length} early-season candidates · {freshPrices} with a current pregame price</p>
    </header>
    <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
      {orderedDiagnostics.map(row => <article key={row.candidateId} className="min-w-0 border-l-2 border-amber-400/40 bg-white/[0.025] px-3 py-2.5 text-xs text-slate-200">
        {(() => {
          const roleEvidence = row.roleEvidence ?? [];
          const injuryEvidence = row.injuryEvidence ?? [];
          const matchupEvidence = row.matchupEvidence ?? [];
          const missingEvidence = row.missingEvidence ?? [];
          return <>
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <PlayerHeadshot sport="NBA" playerId={row.playerId} playerName={row.player} size={36}
            className="mt-0.5 border border-white/10" />
          <div className="min-w-0">
            <h3 className="break-words font-semibold">{row.player} · {row.market} {row.side} {row.line}</h3>
            <p className="break-words text-slate-400">{row.team ?? 'Team unresolved'}{row.opponent ? ` vs ${row.opponent}` : ''}</p>
          </div>
          <span className="shrink-0 rounded-sm border border-white/10 px-2 py-1 text-[10px] text-slate-300">{row.status.replaceAll('_', ' ')}</span>
        </div>
        <p className="mt-1 text-[10px] font-bold uppercase text-amber-300">RESEARCH ONLY · NOT A PICK</p>
        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-3">
          <div><dt className="text-slate-500">Real quote</dt><dd className="break-words">{row.book && row.odds != null ? `${row.book} · ${row.odds > 0 ? '+' : ''}${row.odds} · ${row.line}` : 'Unavailable'}</dd></div>
          <div><dt className="text-slate-500">Price freshness</dt><dd>{quoteLabel(row)}</dd></div>
          <div><dt className="text-slate-500">V2 probability · unvalidated</dt><dd>{percent(row.probability)}</dd></div>
          <div><dt className="text-slate-500">Hypothetical EV · unvalidated</dt><dd>{row.hypotheticalEvPercent == null ? 'Withheld' : `${row.hypotheticalEvPercent.toFixed(1)}%`}</dd></div>
          <div><dt className="text-slate-500">V2 minutes · estimate</dt><dd>{number(row.expectedMinutes)} min</dd></div>
          <div><dt className="text-slate-500">Role shift · uncertainty multiplier</dt><dd>{percent(row.roleShift)} · {number(row.uncertaintyMultiplier, 2)}×</dd></div>
          <div><dt className="text-slate-500">History</dt><dd>{row.priorSeasonGames} prior · {row.currentSeasonGames} current</dd></div>
          <div><dt className="text-slate-500">Stat SD</dt><dd>{number(row.standardDeviation)}</dd></div>
        </dl>
        {(roleEvidence.length > 0 || injuryEvidence.length > 0 || matchupEvidence.length > 0 || missingEvidence.length > 0) && <div className="mt-2 space-y-1 border-t border-white/10 pt-2 text-[11px] leading-4 text-slate-400">
          {roleEvidence.length > 0 && <p><span className="text-slate-300">Role:</span> {roleEvidence.join(' ')}</p>}
          {injuryEvidence.length > 0 && <p><span className="text-slate-300">Availability:</span> {injuryEvidence.join(' ')}</p>}
          {matchupEvidence.length > 0 && <p><span className="text-slate-300">Matchup coverage:</span> {matchupEvidence.join(' ')}</p>}
          {missingEvidence.length > 0 && <p><span className="text-slate-300">Missing:</span> {missingEvidence.join(' ')}</p>}
        </div>}
          </>;
        })()}
      </article>)}
    </div>
  </section>;
}
