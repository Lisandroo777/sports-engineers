'use client';

import { useEffect, useState } from 'react';
import { SavedNBAResearchSnapshot } from './NBAPresentationCards';
import { HISTORICAL_NBA_SORTS, isHistoricalNBAExecution, type HistoricalNBAExecution } from '../lib/nba/historicalExecution';
import type { PresentationSort } from '../lib/nba/presentation';

const labels: Record<PresentationSort, string> = { BEST: 'BEST', MOST_LIKELY: 'MOST LIKELY', BEST_VALUE: 'BEST VALUE' };

export function NBAHistoricalExecutionView({ execution, initialSort = 'BEST' }: {
  execution: HistoricalNBAExecution; initialSort?: PresentationSort;
}) {
  const [sort, setSort] = useState<PresentationSort>(initialSort);
  const snapshot = execution.modes[sort];
  const requirements = sort === 'BEST_VALUE' ? [...execution.modelRequirements, ...execution.valueRequirements]
    : execution.modelRequirements;
  return <section aria-label="Verified NBA execution results" className="min-w-0 space-y-3 border-t border-white/10 py-5"
    data-nba-execution={execution.runId}>
    <header className="space-y-1">
      <h2 className="text-base font-bold text-white">NBA Research Execution</h2>
      <p className="text-xs font-semibold text-amber-200">Historical execution results · Saved prices, not live</p>
      <p className="break-words text-xs text-slate-400">{execution.runId}</p>
      <p className="break-words text-xs text-slate-400">Sportsbook response received <time dateTime={execution.observedAt}>{execution.observedAt}</time></p>
    </header>
    <div role="tablist" aria-label="Historical NBA research modes" className="flex flex-wrap gap-1 border-b border-white/10">
      {HISTORICAL_NBA_SORTS.map(mode => <button key={mode} type="button" role="tab" id={`execution-tab-${mode}`}
        aria-selected={sort === mode} aria-controls={`execution-panel-${mode}`} onClick={() => setSort(mode)}
        className={`min-h-11 px-3 text-xs font-semibold ${sort === mode ? 'border-b-2 border-cyan-300 text-cyan-200' : 'text-slate-400 hover:text-white'}`}>
        {labels[mode]} <span className="ml-1">{execution.modes[mode].exactTotal}</span>
      </button>)}
    </div>
    <div role="tabpanel" id={`execution-panel-${sort}`} aria-labelledby={`execution-tab-${sort}`}>
      {snapshot.exactTotal > 0 ? <SavedNBAResearchSnapshot snapshot={snapshot} /> : <div className="space-y-3 py-3">
        <p role="status" className="text-sm font-semibold text-amber-200">No qualified {labels[sort]} results in this execution.</p>
        <p className="text-xs text-slate-400">Probability and EV withheld. Missing availability clearance was not inferred from report omission.</p>
        {execution.evidenceSummary && <p className="text-xs text-slate-300">At execution: {execution.evidenceSummary.confirmedAvailablePlayers} players with confirmed AVAILABLE evidence; {execution.evidenceSummary.eightGameCoveragePlayers} of {execution.evidenceSummary.historyEligiblePlayers} history-eligible players met eight games; {execution.evidenceSummary.modelEvidenceReadyPlayers} model-evidence-ready players.</p>}
        <h3 className="text-sm font-semibold text-white">Evidence Required</h3>
        <ul className="list-disc space-y-2 pl-4 text-xs text-slate-300">{requirements.map(reason => <li key={reason}>{reason}</li>)}</ul>
      </div>}
    </div>
  </section>;
}

export function NBAHistoricalExecution() {
  const [execution, setExecution] = useState<HistoricalNBAExecution | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch('/api/nba/research/execution', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error('HISTORICAL_EXECUTION_UNAVAILABLE');
        const data: unknown = await response.json();
        if (!isHistoricalNBAExecution(data)) throw new Error('HISTORICAL_EXECUTION_INVALID');
        if (!controller.signal.aborted) setExecution(data);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);
  if (execution) return <NBAHistoricalExecutionView execution={execution} />;
  return <p role="status" className="py-4 text-xs text-slate-400">{failed
    ? 'Historical execution results unavailable. No new research was started.' : 'Loading historical NBA execution results...'}</p>;
}