'use client';

import { useState } from 'react';
import { historicalRankings, type HistoricalReplayReport } from '../lib/nba/historicalReplayPresentation';
import { bestNBASportsbookSelections, isAllowedNBAAmericanOdds } from '../lib/nba/researchMarkets';

function espnPlayerSourceKind(value: string, playerId: number | null): 'game logs' | 'player identity' | null {
  if (!Number.isSafeInteger(playerId) || playerId == null || playerId < 1) return null;
  try {
    const url = new URL(value);
    if (url.origin !== 'https://site.web.api.espn.com' || url.username || url.password) return null;
    const base = `/apis/common/v3/sports/basketball/nba/athletes/${playerId}`;
    if (url.pathname === base) return 'player identity';
    if (url.pathname === `${base}/gamelog`) return 'game logs';
    return null;
  } catch {
    return null;
  }
}

export default function NBAHistoricalReplay({ report, suppressUnverifiedValue = false }: {
  report: HistoricalReplayReport; suppressUnverifiedValue?: boolean;
}) {
  const [mode, setMode] = useState<'MOST_LIKELY' | 'BEST_VALUE'>('MOST_LIKELY');
  const [lowOnly, setLowOnly] = useState(false);
  const [page, setPage] = useState(1);
  const allowed = report.historicalCandidates.filter(candidate => isAllowedNBAAmericanOdds(candidate.oddsAmerican));
  const unique = bestNBASportsbookSelections(allowed, candidate => ({
    subject: { kind: 'PLAYER_PROP', gameId: report.runId,
      player: { id: candidate.playerId, name: candidate.playerName, team: candidate.team },
      market: { key: candidate.market, label: candidate.marketLabel, line: candidate.line, side: candidate.side } },
    odds: candidate.oddsAmerican, book: candidate.book, status: 'EXPIRED',
  }));
  const rankingMode = suppressUnverifiedValue ? 'MOST_LIKELY' : mode;
  const ranked = historicalRankings(unique, rankingMode).filter(row => !lowOnly || row.lowThreshold).slice(0, 25);
  const rows = ranked.slice((page - 1) * 20, page * 20);
  return <section className="mx-auto w-full max-w-6xl space-y-5 p-4 md:p-6" aria-label="Historical NBA research"
    data-historical-run={report.runId} data-historical-receipt={report.receiptSha256} data-historical-generated={report.generatedAt}>
    <header className="space-y-2">
      <h1 className="text-2xl font-semibold">{report.event.awayTeam} at {report.event.homeTeam}</h1>
      <p className="text-sm text-amber-400">Expired quotes · Historical replay · Unvalidated · Not a prospective prediction</p>
      <p className="text-sm">Archived quotes: {report.receiptObservedAt} · Research generated: {report.generatedAt}</p>
      <p className="text-sm">{report.outcomes} sportsbook outcomes · {report.historicalCandidates.length} researched selections</p>
      <p className="text-sm text-gray-400">{suppressUnverifiedValue ? '' : 'Hypothetical EV uses the archived price. '}Availability, rotations, defensive tendencies and schemes are unverified.</p>
      {suppressUnverifiedValue && <p role="status" className="text-sm text-amber-400">
        Model output binding is unverified. Value ranking and hypothetical EV are unavailable.
      </p>}
    </header>
    <div className="flex flex-wrap items-center gap-4 border-y border-gray-700 py-3">
      <div role="group" aria-label="Historical ranking" className="flex gap-3">
        <button className="min-h-9 border-b-2 border-transparent px-1 aria-pressed:border-emerald-400 aria-pressed:text-emerald-400" aria-pressed={rankingMode === 'MOST_LIKELY'} onClick={() => { setMode('MOST_LIKELY'); setPage(1); }}>MOST LIKELY</button>
        <button disabled={suppressUnverifiedValue} className="min-h-9 border-b-2 border-transparent px-1 aria-pressed:border-emerald-400 aria-pressed:text-emerald-400 disabled:opacity-50" aria-pressed={rankingMode === 'BEST_VALUE'} onClick={() => { setMode('BEST_VALUE'); setPage(1); }}>BEST VALUE</button>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={lowOnly} onChange={event => { setLowOnly(event.target.checked); setPage(1); }} />LOW THRESHOLD</label>
      <span className="text-xs text-gray-400">Model probability ≥80%, eight or more games, line on the easier side of the projection.</span>
    </div>
    <p role="status" className="text-sm">{ranked.length} historical selections · Page {page} of {Math.max(1, Math.ceil(ranked.length / 20))}</p>
    <div className="grid gap-4 md:grid-cols-2">
      {rows.map(({ candidate, probability, hypotheticalEv, lowThreshold }) => <article key={candidate.id} className="min-w-0 rounded-lg border border-gray-700 p-4" data-historical-card>
        <div className="flex flex-wrap justify-between gap-2"><h2 className="text-lg font-semibold">{candidate.playerName}</h2>{lowThreshold ? <span className="text-xs text-emerald-400">LOW THRESHOLD · Historical</span> : null}</div>
        <p>{candidate.side === 'over' ? 'Over' : 'Under'} {candidate.line} {candidate.marketLabel}</p>
        <p className="text-sm text-gray-400">{candidate.team} vs {candidate.opponent} · {candidate.book} {candidate.oddsAmerican > 0 ? '+' : ''}{candidate.oddsAmerican}</p>
        <dl className="my-3 grid grid-cols-2 gap-2 text-sm">
          <div><dt>Model probability</dt><dd>{probability == null ? 'Unavailable' : `${(probability * 100).toFixed(1)}%`}</dd></div>
          <div><dt>Hypothetical EV</dt><dd>{suppressUnverifiedValue || hypotheticalEv == null ? 'Unavailable' : `${hypotheticalEv.toFixed(1)}%`}</dd></div>
          <div><dt>Projection</dt><dd>{candidate.nbaPrediction?.expectedStat?.toFixed(2) ?? 'Unavailable'}</dd></div>
          <div><dt>Expected minutes</dt><dd>{candidate.nbaPrediction?.expectedMinutes?.toFixed(1) ?? 'Unavailable'}</dd></div>
          <div><dt>Stat uncertainty</dt><dd>{candidate.nbaPrediction?.statUncertainty?.toFixed(2) ?? 'Unavailable'}</dd></div>
          <div><dt>History sample</dt><dd>{candidate.nbaPrediction?.sampleSize ?? 0} games</dd></div>
        </dl>
        <p className="text-xs">L5 / L10 / Season: {['l5', 'l10', 'season'].map(window => {
          const data = candidate.history?.windows[window]; return data ? `${data.hits}/${data.total}` : 'Unavailable';
        }).join(' · ')}</p>
        <details className="mt-3 text-sm"><summary>Evidence and uncertainty</summary>
          <p className="mt-2">Rate × minutes estimate from available pre-tipoff ESPN game logs and summaries. Quote: {candidate.priceTimestamp}. Injury: {candidate.injuryEvidence}.</p>
          <ul className="list-inside list-disc">{candidate.howItLoses.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
          {candidate.matchupEvidence?.filter(item => item.state === 'AVAILABLE' && item.detail).slice(0, 8).map(item => <p className="mt-2" key={item.id}>{item.detail}</p>)}
          {candidate.nbaPrediction?.contextMissing?.map((reason, index) => <p className="mt-2 text-gray-400" key={index}>{reason}</p>)}
          <p className="mt-2 text-gray-400">Source links are not independently authenticated; only supported ESPN player and game log links are shown.</p>
          <ul className="mt-2">{report.preparation.sourceObservations.map(source => {
            const kind = espnPlayerSourceKind(source.url, candidate.playerId);
            return kind ? <li className="break-words" key={source.url}><a className="underline" href={source.url} target="_blank" rel="noreferrer">ESPN {kind}</a> · observed {source.observedAt}</li> : null;
          })}</ul>
        </details>
      </article>)}
    </div>
    <nav aria-label="Historical pages" className="flex items-center justify-between gap-4">
      <button aria-label="Previous page" title="Previous page" disabled={page <= 1} onClick={() => setPage(page - 1)}>←</button>
      <span>{page} / {Math.max(1, Math.ceil(ranked.length / 20))}</span>
      <button aria-label="Next page" title="Next page" disabled={page * 20 >= ranked.length} onClick={() => setPage(page + 1)}>→</button>
    </nav>
  </section>;
}