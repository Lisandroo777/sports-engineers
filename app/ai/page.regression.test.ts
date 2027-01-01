import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');

describe('DeepSide 2 NBA archive page', () => {
  it('uses the new search endpoint and retains the DeepSide AI navigation shell', () => {
    expect(source).toContain('export default function AIPage');
    expect(source).toContain('DeepSide AI');
    expect(source).toContain('Games');
    expect(source).toContain('const ENDPOINT = "/api/nba/deepside2/research"');
    expect(source).toContain('fetch(mode === "historical" ? "/api/ai/chat" : ENDPOINT');
    expect(source).toContain('process.env.NODE_ENV === "development"');
  });
  it('labels archive results as expired, historical, and unvalidated', () => {
    expect(source).toContain('Historical research, not recommendations. Odds are expired; receipt authentication and sportsbook settlement are unverified.');
    expect(source).toContain('Probabilities and EV are unvalidated, and no tier is qualified.');
    expect(source).toContain('"Unvalidated research"} — not recommendations.');
    expect(source).toContain('modelBindingVerified: false');
    expect(source).toContain('quoteReceiptAuthenticated: false');
    expect(source).toContain('sportsbookSettlement: "UNVERIFIED"');
  });
  it('offers global result views, expandable evidence, and the -600 restriction', () => {
    expect(source).toContain('["BEST", "Best"]');
    expect(source).toContain('["MOST_LIKELY", "Most likely"]');
    expect(source).toContain('["BEST_VALUE", "Best value"]');
    expect(source).toContain('["LOW_THRESHOLD", "Low threshold"]');
    expect(source).toContain('["STRAIGHTS", "Straights"]');
    expect(source).toContain('<details');
    expect(source).toContain('americanOdds as number) >= -600');
    expect(source).toContain('displayedHistorical.length} of {historicalCards.length} distinct archived selections from {selected.candidateCount}');
  });
  it('restores a saved job and polls durable status after reload', () => {
    expect(source).toContain('localStorage.getItem(STORAGE_KEY)');
    expect(source).toContain('const saved: StoredResearch = { version: 1, jobId: next.jobId, query: query.trim(),');
    expect(source).toContain('localStorage.setItem(STORAGE_KEY, JSON.stringify(saved))');
    expect(source).toContain('readResponse(response)');
    expect(source).toContain('setTimeout(poll, 2500)');
  });
});
