'use client';

import { useEffect, useRef, useState } from 'react';
import { NBA_V1_QUOTE_MAX_AGE_MS } from '../lib/nba/prediction/quoteTiming';

type Quote = { book?: unknown; side?: unknown; price?: unknown; lastUpdated?: unknown };
type Line = { line?: unknown; quotes?: unknown };
type Card = { gameId?: unknown; matchup?: unknown; player?: unknown; market?: unknown; projection?: unknown;
  officialAvailability?: { status?: unknown; validUntil?: unknown }; rankingStatus?: unknown; lineMenu?: unknown };
type Snapshot = { status: string; slateDate?: string; generatedAt?: string; cards?: Card[] };

export function localQuoteAge(timestamp: unknown, now: number): string {
  if (typeof timestamp !== 'string') return 'Timestamp unavailable';
  const parsed = Date.parse(timestamp);
  if (!Number.isFinite(parsed)) return 'Timestamp unavailable';
  if (parsed > now) return 'Future timestamp';
  return now - parsed > NBA_V1_QUOTE_MAX_AGE_MS ? 'Stale timestamp (>5 min)' : 'Timestamp within 5 min';
}

function text(value: unknown, fallback = 'Unavailable'): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

export function LocalSnapshotCards({ snapshot, now }: { snapshot: Snapshot; now: number }) {
  if (snapshot.status !== 'available' || !Array.isArray(snapshot.cards)) {
    const messages: Record<string, string> = {
      missing: 'Snapshot file missing.', corrupt: 'Snapshot is unreadable or failed integrity checks.',
      wrong_date: `Snapshot date ${text(snapshot.slateDate)} does not match the selected date.`,
      disabled: 'Local snapshot access is disabled.', error: 'Snapshot could not be loaded.',
    };
    return <p role="status">{messages[snapshot.status] ?? messages.error}</p>;
  }
  return <div className="space-y-3">
    <p>Local file snapshot for {text(snapshot.slateDate)}; generated {text(snapshot.generatedAt)}. Origin is not verified. Quote-specific probabilities and EV are unvalidated model research, not qualified picks. Quote ages checked {new Date(now).toISOString()}; timestamps do not verify game status or current availability.</p>
    <p>{snapshot.cards.length} research cards</p>
    {snapshot.cards.map((card, index) => {
      const validUntil = typeof card.officialAvailability?.validUntil === 'string' ? Date.parse(card.officialAvailability.validUntil) : null;
      const expired = validUntil === null || !Number.isFinite(validUntil) || now >= validUntil;
      return <article key={`${text(card.gameId, 'unknown')}-${index}`} className="border-t border-white/10 py-2">
      <h3 className="font-semibold text-white">{text(card.player)} - {text(card.market)}</h3>
      <p>{text(card.matchup)} | Game {text(card.gameId)} | Projection {expired ? 'Expired' : typeof card.projection === 'number' && Number.isFinite(card.projection) ? card.projection : 'Unavailable'}</p>
      <p>Availability: {expired ? 'Expired' : text(card.officialAvailability?.status)} | Research status: {expired ? 'EXPIRED' : text(card.rankingStatus)}</p>
      {Array.isArray(card.lineMenu) && card.lineMenu.length > 0 ? (card.lineMenu as Line[]).map((line, lineIndex) => <div key={lineIndex} className="mt-2">
        <p>Line: {typeof line?.line === 'number' && Number.isFinite(line.line) ? line.line : 'Unavailable'}</p>
        {Array.isArray(line?.quotes) && line.quotes.length > 0 ? (line.quotes as Quote[]).map((quote, quoteIndex) => <p key={quoteIndex}>
          {text(quote?.book)} | {text(quote?.side)} | {typeof quote?.price === 'number' && Number.isFinite(quote.price) ? quote.price : 'Unavailable'} | {localQuoteAge(quote?.lastUpdated, now)} | {text(quote?.lastUpdated)}
        </p>) : <p>Quotes unavailable.</p>}
      </div>) : <p>Quotes unavailable.</p>}
    </article>; })}
  </div>;
}

export function NBALocalFinderSnapshot({ date }: { date: string }) {
  return <LocalFinderSnapshotForDate key={date} date={date} />;
}

function LocalFinderSnapshotForDate({ date }: { date: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [evaluatedAt, setEvaluatedAt] = useState(0);
  const requestGeneration = useRef(0);

  useEffect(() => () => { requestGeneration.current += 1; }, []);

  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const generation = ++requestGeneration.current;
      setLoading(true);
      try {
        const result = await fetch(`/api/nba/local-finder-snapshot?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
        const nextSnapshot = await result.json() as Snapshot;
        if (!active || generation !== requestGeneration.current) return;
        setSnapshot(nextSnapshot.status === 'available' && nextSnapshot.slateDate !== date
          ? { status: 'wrong_date', slateDate: nextSnapshot.slateDate } : nextSnapshot);
        setEvaluatedAt(Date.now());
      } catch {
        if (active && generation === requestGeneration.current) setSnapshot({ status: 'error' });
      } finally {
        if (active && generation === requestGeneration.current) setLoading(false);
      }
    };
    void refresh();
    const timer = setInterval(() => { void refresh(); }, 30_000);
    return () => { active = false; clearInterval(timer); requestGeneration.current += 1; };
  }, [date]);

  useEffect(() => {
    if (snapshot?.status !== 'available') return;
    const timer = setInterval(() => setEvaluatedAt(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [snapshot]);

  async function load() {
    const generation = ++requestGeneration.current;
    setLoading(true);
    try {
      const result = await fetch(`/api/nba/local-finder-snapshot?date=${encodeURIComponent(date)}`, { cache: 'no-store' });
      const nextSnapshot = await result.json() as Snapshot;
      if (generation !== requestGeneration.current) return;
      setSnapshot(nextSnapshot.status === 'available' && nextSnapshot.slateDate !== date
        ? { status: 'wrong_date', slateDate: nextSnapshot.slateDate } : nextSnapshot);
      setEvaluatedAt(Date.now());
    } catch {
      if (generation !== requestGeneration.current) return;
      setSnapshot({ status: 'error' });
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }

  return <section aria-label="Local NBA snapshot" className="mx-auto w-full max-w-[900px] space-y-3 border-y border-white/10 py-4 text-sm text-slate-300">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold text-white">Local NBA snapshot</h2>
      <button type="button" onClick={load} disabled={loading} className="rounded border border-cyan-400/40 px-3 py-1 text-cyan-200 disabled:opacity-50">{loading ? 'Loading...' : 'Load local snapshot'}</button>
    </div>
    {snapshot && <LocalSnapshotCards snapshot={snapshot} now={evaluatedAt} />}
  </section>;
}