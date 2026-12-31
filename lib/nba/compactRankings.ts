export type CompactRankingMode = 'saved' | 'probability' | 'value';

export interface CompactRankableCard {
  id: string;
  gameId: string | null;
  playerId: number | null;
  marketKey: string | null;
  line: number | null;
  side: string | null;
  book: string | null;
  price: number | null;
  quoteTimestamp: string | null;
  tipoff: string | null;
  researchProbability?: number | null;
  researchEV?: number | null;
}

export function rankCompactResearch<T extends CompactRankableCard>(cards: readonly T[], mode: CompactRankingMode, now: number): T[] {
  if (mode === 'saved') return [...cards];
  const grouped = new Map<string, T>();
  for (const card of cards) {
    const observed = Date.parse(card.quoteTimestamp ?? '');
    const tipoff = Date.parse(card.tipoff ?? '');
    const probability = card.researchProbability;
    if (!card.gameId || !Number.isSafeInteger(card.playerId) || !card.marketKey || !['over', 'under'].includes(card.side ?? '')
      || !Number.isFinite(card.line) || !card.book || !Number.isInteger(card.price) || Math.abs(card.price ?? 0) < 100
      || !Number.isFinite(now) || !Number.isFinite(observed) || observed > now || now - observed > 300000
      || !Number.isFinite(tipoff) || tipoff <= now || probability == null || !Number.isFinite(probability)
      || probability < 0 || probability > 1 || mode === 'value' && (card.researchEV == null || !Number.isFinite(card.researchEV))) continue;
    const key = JSON.stringify([card.gameId, card.playerId, card.marketKey, card.line, card.side]);
    const previous = grouped.get(key);
    if (!previous || card.price! > previous.price! || card.price === previous.price && card.id.localeCompare(previous.id) < 0) grouped.set(key, card);
  }
  return [...grouped.values()].sort((first, second) => mode === 'probability'
    ? second.researchProbability! - first.researchProbability! || first.id.localeCompare(second.id)
    : second.researchEV! - first.researchEV! || first.id.localeCompare(second.id));
}