import { buildPickPresentation } from '../presentation/adapter';
import { normalizeNBAResearchReceipt, type NBAResearchReceipt } from './researchReceipt';
import { nbaResearchQuotePresentation } from './researchPresentation';
import type { NBAResearchPresentation } from './gameLines/presentationBridge';

export function buildPreviewReceiptPresentation(receipt: NBAResearchReceipt, now = Date.now()): {
  presentation: NBAResearchPresentation;
  counts: { players: number; bookmakers: number; lines: number; overUnderPairs: number; outcomes: number };
} {
  const quotes = normalizeNBAResearchReceipt(receipt, { id: receipt.data.id, tipoff: receipt.data.commence_time,
    homeTeam: receipt.data.home_team, awayTeam: receipt.data.away_team },
  { marketIds: ['player_points'], sides: ['over', 'under'], ranking: 'BEST' }, Date.parse(receipt.observedAt));
  const pairs = new Map<string, Set<string>>();
  for (const quote of quotes) {
    const key = JSON.stringify([quote.eventId, quote.player, quote.sourceMarket, quote.line, quote.bookKey]);
    const sides = pairs.get(key) ?? new Set<string>();
    sides.add(quote.selection); pairs.set(key, sides);
  }
  const inputs = quotes.map(quote => ({ ...nbaResearchQuotePresentation(quote,
    'Original saved provider receipt. Player identity, availability and model evidence are not inferred from a priced quote.'),
  quoteStatus: now >= Date.parse(quote.tipoff) ? 'EXPIRED' as const
    : now - Date.parse(quote.updatedAt) > 300000 || now - Date.parse(quote.observedAt) > 300000 ? 'STALE' as const : 'CURRENT' as const,
  researchEvidence: [{ id: 'original-quote', category: 'VERIFIED_QUOTE', source: 'THE_ODDS_API',
    detail: `Original receipt ${receipt.data.id}; ${quote.awayTeam} @ ${quote.homeTeam}; market ${quote.sourceMarket}; book ${quote.bookKey}; receipt observed ${quote.observedAt}; market updated ${quote.updatedAt}.`,
    observedAt: quote.observedAt, stance: 'CONTEXT' as const }],
  }));
  const presentation = buildPickPresentation({ requestedSort: 'BEST', picks: inputs, includePasses: true });
  return { presentation: { ...presentation, recommendations: [], recommendedCandidateIds: [], researchRankings: [],
    researchedCandidates: presentation.picks }, counts: {
    players: new Set(quotes.map(quote => quote.player)).size,
    bookmakers: new Set(quotes.map(quote => quote.bookKey)).size,
    lines: pairs.size, overUnderPairs: [...pairs.values()].filter(sides => sides.has('Over') && sides.has('Under')).length,
    outcomes: quotes.length,
  } };
}