'use client';

import { useEffect, useState } from 'react';

interface HistoricalCard {
  candidateId: string;
  subject: { player: { name: string }; market: { label: string; side: string; line: number } };
  sportsbook: string;
  americanOdds: number;
  quoteTimestamp: string;
  researchEvidence: { id: string; source: string; detail: string; observedAt?: string }[];
  missing: string[];
}

export function NBAHistoricalPresentationBootstrap() {
  const [cards, setCards] = useState<HistoricalCard[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/nba/research/historical-presentation', { cache: 'no-store', signal: controller.signal })
      .then(async response => response.ok ? response.json() : null)
      .then(data => { if (!controller.signal.aborted && data?.kind === 'HISTORICAL_PRESENTATION_BOOTSTRAP'
        && data.priceStatus === 'EXPIRED' && data.cards?.length === 17) setCards(data.cards); })
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!cards.length) return null;
  return <section aria-label="Historical presentation bootstrap" className="min-w-0 border-t border-white/10 py-5">
    <h2 className="text-base font-bold text-white">November 4 NBA Research</h2>
    <p className="text-sm text-amber-200">Historical presentation only · EXPIRED prices · Research-only</p>
    <p className="text-xs text-slate-400">17 original saved cards · Not a full-session import or live research run</p>
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      {cards.map(card => <article key={card.candidateId} data-historical-bootstrap-card={card.candidateId}
        className="min-w-0 rounded-lg border border-white/10 p-4">
        <h3 className="text-sm font-bold text-white">{card.subject.player.name}</h3>
        <p className="text-sm text-white">{card.subject.market.label} · {card.subject.market.side} {card.subject.market.line}</p>
        <p className="text-sm text-slate-300">{card.sportsbook} · {card.americanOdds > 0 ? '+' : ''}{card.americanOdds}</p>
        <p className="text-xs font-semibold text-amber-200">EXPIRED · RESEARCH ONLY</p>
        <time className="break-all text-xs text-slate-400" dateTime={card.quoteTimestamp}>{card.quoteTimestamp}</time>
        <details className="mt-3 text-xs text-slate-300"><summary>Original evidence</summary>
          {card.researchEvidence.map((evidence, index) => <div key={`${evidence.id}-${index}`} className="mt-2 break-words">
            <p>{evidence.detail}</p><p>{evidence.source}</p><p>{evidence.observedAt}</p>
          </div>)}
          {card.missing.map((reason, index) => <p key={index} className="mt-2 break-words">{reason}</p>)}
        </details>
      </article>)}
    </div>
  </section>;
}