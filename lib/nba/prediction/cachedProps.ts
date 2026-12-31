import { readPersistentCache, readStalePersistentCache } from '../../odds/persistentCache';
import type { NormalizedProp } from '../../odds/types';
import { getNBAMarketMetadata } from '../oddsTypes';
import { nbaActivationCacheKey } from './activationCache';
import { NBA_RESEARCH_MARKETS } from '../researchMarkets';
import { NBA_VERIFIED_RESEARCH_MARKETS, nbaResearchReceiptKey, type NBAResearchReceipt } from './researchReceipt';

interface CachedEventOdds {
  id: string;
  commence_time?: string;
  bookmakers?: Array<{ key: string; title: string; last_update?: string; markets?: Array<{
    key: string; last_update?: string; outcomes?: Array<{ name: string; description?: string; point?: number; price: number }>;
  }> }>;
}

export interface CachedNBAPlayerPropsResult {
  props: NormalizedProp[];
  cacheKey: string;
  cachedAt: number;
  expiresAt: number;
}

export async function hasCachedNBAEventOdds(eventId: string): Promise<boolean> {
  return /^[a-f0-9]{32}$/.test(eventId) && await readStalePersistentCache(nbaActivationCacheKey(eventId)) != null;
}

export async function loadCachedNBAPlayerProps(eventId: string, expectedTipoff?: string, researchOnly = false): Promise<NormalizedProp[]> {
  return (await loadCachedNBAPlayerPropsWithReceipt(eventId, expectedTipoff, researchOnly, false))?.props ?? [];
}

export async function loadCachedNBAPlayerPropsWithReceipt(eventId: string, expectedTipoff?: string, researchOnly = false,
  requireFreshCache = true): Promise<CachedNBAPlayerPropsResult | null> {
  const base = `https://api.the-odds-api.com/v4/sports/basketball_nba/events/${encodeURIComponent(eventId)}`;
  const discoveryKey = `${base}/markets?regions=us`;
  const discovery = await readPersistentCache<{ bookmakers?: Array<{ markets?: Array<{ key: string }> }> }>(discoveryKey)
    ?? await readStalePersistentCache<{ bookmakers?: Array<{ markets?: Array<{ key: string }> }> }>(discoveryKey);
  const markets = [...new Set((discovery?.data.bookmakers ?? []).flatMap(book => book.markets ?? []).map(market => market.key))]
    .filter(key => key.startsWith('player_') && NBA_VERIFIED_RESEARCH_MARKETS.includes(key));
  const quoteUrl = new URL(`${base}/odds`);
  quoteUrl.searchParams.set('regions', 'us');
  quoteUrl.searchParams.set('markets', markets.join(','));
  quoteUrl.searchParams.set('oddsFormat', 'american');
  const quoteKey = quoteUrl.toString();
  let cached = (markets.length ? await readPersistentCache<CachedEventOdds>(quoteKey)
    ?? (requireFreshCache ? null : await readStalePersistentCache<CachedEventOdds>(quoteKey)) : null)
    ?? (/^[a-f0-9]{32}$/.test(eventId) ? await readPersistentCache<CachedEventOdds>(nbaActivationCacheKey(eventId))
      ?? (requireFreshCache ? null : await readStalePersistentCache<CachedEventOdds>(nbaActivationCacheKey(eventId))) : null);
  let researchKey: string | null = null;
  if (!cached && /^[a-f0-9]{32}$/.test(eventId)) {
    researchKey = nbaResearchReceiptKey(eventId);
    const receipt = await readPersistentCache<NBAResearchReceipt>(researchKey);
    if (receipt?.key === researchKey && receipt.data.regions.join(',') === 'us,us2'
      && receipt.data.data.sport_key === 'basketball_nba') {
      const supported = ['player_points', 'player_rebounds', 'player_assists'];
      const observed = supported.filter(market => receipt.data.requestedMarkets.includes(market))
        .map(market => Date.parse(receipt.data.marketObservedAt?.[market] ?? receipt.data.observedAt));
      if (observed.length && observed.every(timestamp => Number.isFinite(timestamp) && timestamp <= Date.now())) {
        cached = { ...receipt, cachedAt: Math.min(...observed), data: { ...receipt.data.data,
          bookmakers: receipt.data.data.bookmakers?.map(book => ({ ...book, markets: book.markets?.filter(market =>
            supported.includes(market.key) && receipt.data.requestedMarkets.includes(market.key)) })) } };
      }
    }
  }
  if (!cached || cached.data.id !== eventId || cached.cachedAt > Date.now()) return null;
  if (requireFreshCache && cached.expiresAt <= Date.now()) return null;
  if (/^[a-f0-9]{32}$/.test(eventId) && ![quoteKey, nbaActivationCacheKey(eventId), researchKey].includes(cached.key)) return null;
  if (expectedTipoff && Date.parse(cached.data.commence_time ?? '') !== Date.parse(expectedTipoff)) return null;
  const props: NormalizedProp[] = [];
  for (const book of cached.data.bookmakers ?? []) {
    for (const market of book.markets ?? []) {
      const extraMarket = researchOnly && market.key.startsWith('player_') ? NBA_RESEARCH_MARKETS.find(entry => entry.id === market.key
        && entry.candidateKey === entry.id && entry.connection !== 'Connected') : undefined;
      const metadata = getNBAMarketMetadata(market.key) ?? (extraMarket ? { canonicalMarketKey: extraMarket.id,
        label: extraMarket.label, isAlternate: false, historicalSupport: 'partial' } : null);
      if (!metadata || metadata.historicalSupport === 'unsupported') continue;
      const updatedAt = market.last_update ?? book.last_update;
      if (!updatedAt || !Number.isFinite(Date.parse(updatedAt)) || Date.parse(updatedAt) > cached.cachedAt
        || Date.now() - Date.parse(updatedAt) > 3600000) continue;
      const selections = new Map<string, { player: string; line: number; over: number | null; under: number | null }>();
      for (const outcome of market.outcomes ?? []) {
        const binary = researchOnly && ['player_double_double', 'player_triple_double'].includes(market.key);
        const line = binary ? 0.5 : outcome.point;
        const side = binary ? outcome.name === 'Yes' ? 'Over' : outcome.name === 'No' ? 'Under' : '' : outcome.name;
        if (!outcome.description || line == null || !Number.isFinite(line)
          || !Number.isInteger(outcome.price) || Math.abs(outcome.price) < 100 || !['Over', 'Under'].includes(side)) continue;
        const identity = JSON.stringify([outcome.description, line]);
        const selection = selections.get(identity) ?? { player: outcome.description, line, over: null, under: null };
        if (side === 'Over') selection.over = outcome.price;
        else selection.under = outcome.price;
        selections.set(identity, selection);
      }
      for (const selection of selections.values()) props.push({ player: selection.player, marketKey: metadata.canonicalMarketKey,
        sourceMarketKey: market.key as NormalizedProp['sourceMarketKey'], isAlternate: metadata.isAlternate,
        historicalAnalysisAvailable: metadata.historicalSupport === 'full', marketLabel: metadata.label, line: selection.line,
        overOdds: selection.over, underOdds: selection.under, sportsbookKey: book.key, sportsbookName: book.title,
        eventId, lastUpdate: updatedAt });
    }
  }
  return { props, cacheKey: cached.key, cachedAt: cached.cachedAt, expiresAt: cached.expiresAt };
}