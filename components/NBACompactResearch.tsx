'use client';

import { useEffect, useState } from 'react';
import type { CompactRankingMode } from '../lib/nba/compactRankings';

type Card = { id: string; explanationRef: string; player: string; team: string; opponent: string; market: string;
  marketKey: string; line: number | null; side: string; book: string | null; price: number | null; quoteTimestamp: string | null;
  projection: number | null; uncertainty: number | null; availability: string | null; evaluatedAt: string | null; tipoff?: string | null;
  researchProbability?: number | null; researchEV?: number | null };
type Explanation = { history: string[]; missing: string[]; evidence: { detail: string; sourceUrl: string; observedAt: string | null }[] };
type Page = { status: string; generatedAt?: string; snapshotSha256?: string; page?: number; total?: number;
  cards?: Card[]; explanations?: Record<string, Explanation> };
const lowThreshold: Record<string, number> = { points: 14.5, rebounds: 5.5, assists: 4.5, '3pm': 1.5,
  blocks: 0.5, steals: 0.5, turnovers: 2.5, pra: 24.5, pr: 19.5, pa: 19.5, ra: 9.5 };

export function NBACompactResearchCards({ data, now, mode = 'saved' }: { data: Page; now: number; mode?: CompactRankingMode }) {
  if (data.status !== 'available' || !data.cards) return <p role="status">Local research unavailable.</p>;
  return <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{data.cards.map(card => {
    const explanation = data.explanations?.[card.explanationRef];
    const evaluatedAt = Date.parse(card.evaluatedAt ?? '');
    const tipoff = Date.parse(card.tipoff ?? '');
    const quoteTime = Date.parse(card.quoteTimestamp ?? '');
    const currentQuote = Number.isFinite(quoteTime) && quoteTime <= now && now - quoteTime <= 300000
      && Number.isFinite(tipoff) && now < tipoff && card.book != null && card.price != null;
    if (mode !== 'saved' && !currentQuote) return null;
    const availabilityCurrent = Number.isFinite(evaluatedAt) && evaluatedAt <= now && now - evaluatedAt < 6 * 3600000
      && Number.isFinite(tipoff) && now < tipoff;
    return <article key={card.id} className="min-w-0 rounded-lg border border-white/10 bg-[#060c1a]/90 p-3" data-compact-card={card.id}>
      <h3 className="text-sm font-bold text-white">{card.player}</h3>
      <p className="text-xs text-slate-400">{card.team} · Opponent: {card.opponent}</p>
      <p className="mt-2 text-sm font-bold text-white">{card.market} {card.side} {card.line ?? 'unavailable'}
        {card.line != null && card.line >= 0 && lowThreshold[card.marketKey] != null && card.line <= lowThreshold[card.marketKey]
          && <span className="ml-2 text-[10px] text-slate-300">LOW THRESHOLD</span>}</p>
      <p className="text-xs text-amber-200">{currentQuote ? 'QUOTE WITHIN 5 MIN · RESEARCH ONLY' : 'SAVED QUOTE · NOT CURRENT · RESEARCH ONLY'}</p>
      <p className="text-xs text-slate-300">{card.book ?? 'Book unavailable'} · {card.price == null ? 'Price unavailable' : card.price > 0 ? `+${card.price}` : card.price} · {card.quoteTimestamp ?? 'Timestamp unavailable'}</p>
      <p className="mt-2 text-xs text-slate-300">Research model estimate: {card.projection ?? 'unavailable'} · uncertainty: {card.uncertainty ?? 'unavailable'}</p>
      {currentQuote && mode === 'probability' && card.researchProbability != null && <p className="text-xs text-slate-300">Unvalidated model probability: {(card.researchProbability * 100).toFixed(1)}%</p>}
      {currentQuote && mode === 'value' && card.researchEV != null && <p className="text-xs text-slate-300">Unvalidated expected value: {card.researchEV.toFixed(1)}%</p>}
      <p className="text-xs text-amber-200">UNVALIDATED · availability: {availabilityCurrent ? card.availability ?? 'unknown' : 'expired or unverified'}</p>
      <details className="mt-2 text-xs text-slate-300"><summary className="cursor-pointer">Research and risks</summary>
        {explanation?.history.map((item, index) => <p key={`history-${index}`}>{item}</p>)}
        {explanation?.missing.map((item, index) => <p key={`missing-${index}`}>{item}</p>)}
        {explanation?.evidence.map((item, index) => <p key={`evidence-${index}`}>{item.detail} <a href={item.sourceUrl} rel="noreferrer" target="_blank" className="text-cyan-200">Source</a> {item.observedAt}</p>)}
      </details>
    </article>;
  })}</div>;
}

export function NBACompactResearch({ date }: { date: string }) {
  return <CompactResearchForDate key={date} date={date} />;
}

function CompactResearchForDate({ date }: { date: string }) {
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<CompactRankingMode>('saved');
  const [data, setData] = useState<Page | null>(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const update = () => setNow(Date.now());
    const timer = setInterval(update, 1000);
    document.addEventListener('visibilitychange', update);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, []);
  useEffect(() => {
    let active = true;
    let generation = 0;
    const load = async () => {
      const current = ++generation;
      try {
        const response = await fetch(`/api/nba/local-compact-research?date=${encodeURIComponent(date)}&page=${page}&mode=${mode}`, { cache: 'no-store' });
        const next = await response.json() as Page;
        if (active && current === generation) { setData(next); setNow(Date.now()); }
      } catch { if (active && current === generation) setData({ status: 'error' }); }
    };
    void load();
    const timer = setInterval(() => { void load(); }, 10_000);
    const refresh = () => { void load(); };
    window.addEventListener('nba-coordinator-published', refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener('nba-coordinator-published', refresh); };
  }, [date, page, mode]);
  if (!data || data.status === 'disabled') return null;
  return <section aria-label="Local receipt research" className="space-y-3 border-y border-white/10 py-4">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-bold text-white">Saved NBA research</h2>
      <span className="text-xs text-amber-200">UNVALIDATED · {data.generatedAt ?? 'Unavailable'}</span></div>
    <div role="tablist" aria-label="Saved research rankings" className="flex gap-3 text-xs text-slate-400">
      {([['saved', 'Saved order'], ['probability', 'Model probability'], ['value', 'Expected value']] as const).map(([value, label]) =>
        <button key={value} type="button" role="tab" aria-selected={mode === value} onClick={() => {
          if (mode === value && page === 1) return;
          setData(null); setPage(1); setMode(value);
        }}>{label}</button>)}
    </div>
    {data.status === 'available' && mode !== 'saved' && data.total === 0 && <p role="status" className="text-xs text-slate-400">No current supported research estimates.</p>}
    <NBACompactResearchCards data={data} now={now} mode={mode} />
    {data.status === 'available' && <nav aria-label="Saved research pages" className="flex items-center justify-between text-xs text-slate-300">
      <button type="button" disabled={page === 1} onClick={() => setPage(page - 1)} className="min-h-9 disabled:opacity-30">Previous</button>
      <form className="flex items-center gap-2" onSubmit={event => {
        event.preventDefault();
        const next = Number(new FormData(event.currentTarget).get('page'));
        if (Number.isSafeInteger(next) && next >= 1 && next <= Math.max(1, Math.ceil((data.total ?? 0) / 10))) setPage(next);
      }}>
        <label>Page <input key={`${mode}-${page}`} name="page" type="number" min="1" max={Math.max(1, Math.ceil((data.total ?? 0) / 10))}
          defaultValue={page} className="w-16 border border-white/20 bg-transparent px-1 py-1 text-white" /></label>
        <span>· {data.total} outcomes</span><button type="submit" className="min-h-9 text-cyan-200">Go</button>
      </form>
      <button type="button" disabled={page * 10 >= (data.total ?? 0)} onClick={() => setPage(page + 1)} className="min-h-9 disabled:opacity-30">Next</button>
    </nav>}
  </section>;
}