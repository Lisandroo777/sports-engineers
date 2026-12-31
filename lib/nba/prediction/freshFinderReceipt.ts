import type { NBACandidate } from '../../finder/nbaEngine';
import { getNBAMarketMetadata } from '../oddsTypes';
import { buildNBAEliteCandidate } from '../research';
import { buildNBAHistory } from '../history';
import { analyzePickCandidate, classifyPriceFreshness } from '../../ai/eliteResearchFilter';
import { predictNBAMarket, reuseNBAProjection } from './engine';
import { nbaPlayerProjectionBindingReasons } from './playerModelRevision';
import { selectNBAAsOfHistory } from './history';
import { normalizeNBAResearchReceipt, type NBAResearchQuote, type NBAResearchReceipt } from './researchReceipt';
import type { SportProjection } from '../../projection/types';
import type { NormalizedProp } from '../../odds/types';

function repriceFinderCandidate(candidate: NBACandidate, quote: NBAResearchQuote, opposite: NBAResearchQuote | null, now: number) {
  const metadata = getNBAMarketMetadata(quote.sourceMarket);
  const direction = quote.selection.toLowerCase();
  if (!metadata || !quote.player || quote.line == null || !['over', 'under'].includes(direction)) {
    throw new Error('V1_QUOTE_REPRICE_INPUT_INVALID');
  }
  const market = metadata.canonicalMarketKey;
  const side = direction as 'over' | 'under';
  const candidateId = `${quote.eventId}|${quote.player}|${market}|${quote.line}|${side}|${quote.bookKey}`;
  const previousInput = candidate.nbaProjectionInput ?? null;
  if (candidate.nbaPrediction && (!previousInput
    || nbaPlayerProjectionBindingReasons(previousInput, candidate.nbaPrediction).length)) {
    throw new Error('PLAYER_MODEL_REPRICE_REVISION_OR_BINDING_MISMATCH');
  }
  const projectionInput = previousInput ? {
    ...previousInput,
    market,
    line: quote.line,
    direction: side,
    americanOdds: quote.odds,
    sportsbook: quote.book,
    quoteTimestamp: quote.updatedAt,
    evaluatedAt: new Date(now).toISOString(),
    researchOnly: true,
    oppositeQuote: opposite ? {
      market,
      line: quote.line,
      direction: opposite.selection.toLowerCase() as 'over' | 'under',
      americanOdds: opposite.odds,
      sportsbook: opposite.book,
      quoteTimestamp: opposite.updatedAt,
    } : null,
  } : null;
  if (!projectionInput && candidate.nbaPrediction) throw new Error('V1_QUOTE_REPRICE_INPUT_INVALID');
  const prediction = projectionInput
    ? (candidate.nbaPrediction ? reuseNBAProjection(previousInput!, projectionInput, candidate.nbaPrediction) : null)
      ?? predictNBAMarket(projectionInput)
    : null;
  const safeHistory = projectionInput?.targetSeason == null ? [] : selectNBAAsOfHistory({
    observations: projectionInput.observations,
    targetTipoff: projectionInput.targetTipoff,
    targetGameId: projectionInput.targetGameId,
    targetSeason: projectionInput.targetSeason,
    targetPhase: projectionInput.targetPhase,
    evaluatedAt: projectionInput.evaluatedAt,
  });
  const logs = safeHistory.map(row => row.log);
  const history = projectionInput ? buildNBAHistory(logs, market, quote.line, side) : candidate.history;
  let eliteAnalysis = candidate.eliteAnalysis;
  if (prediction && projectionInput) {
    const researchCandidate = {
      candidateId,
      playerId: candidate.playerId!,
      player: quote.player,
      market,
      line: quote.line,
      direction: side,
      projection: prediction.expectedStat,
      projectionUncertainty: prediction.statUncertainty,
      logs,
      matchupAvailable: candidate.opponentContext != null && candidate.opponentContext.status !== 'UNAVAILABLE',
      injuryTier: candidate.injuryTier ?? 'UNKNOWN',
      oddsAmerican: quote.odds,
      lastUpdatedAt: quote.updatedAt,
      isAlternate: quote.isAlternate,
      marketSupport: candidate.historicalSupport,
      opponentContextAvailable: candidate.opponentContext != null && candidate.opponentContext.status !== 'UNAVAILABLE',
    } as const;
    const eliteInput = buildNBAEliteCandidate(researchCandidate);
    eliteAnalysis = analyzePickCandidate({
      ...eliteInput,
      sourceRejectionReasons: ['Strict prepared evidence excludes uncaptured opponent and intelligence sources'],
      projection: prediction.expectedStat,
      projectionUncertainty: prediction.statUncertainty,
      sampleSize: prediction.sampleSize,
      historicalRates: [prediction.historyRates.l5, prediction.historyRates.l10,
        prediction.historyRates.l20, prediction.historyRates.season]
        .map(rate => rate == null ? null : rate * 100),
      matchupAvailable: researchCandidate.matchupAvailable,
      usageAvailable: prediction.opportunitiesUsed.length > 0,
      roleKnown: candidate.researchContext?.sections.rotation.recentRole !== 'UNKNOWN'
        && candidate.researchContext != null,
      gameContextAvailable: candidate.researchContext != null,
      statusKnown: candidate.researchContext?.sections.availability.state === 'AVAILABLE'
        && candidate.researchContext.sections.availability.status !== 'UNKNOWN',
      marketFairProbability: prediction.noVigMarketProbability,
      nbaProbabilityOverride: prediction.probabilities == null ? undefined : {
        over: prediction.probabilities.over,
        under: prediction.probabilities.under,
        push: prediction.probabilities.push,
        expectedValuePercent: prediction.expectedValuePercent,
        fairAmericanOdds: prediction.fairAmericanOdds,
        noVigMarketProbability: prediction.noVigMarketProbability,
        eligibleForReview: prediction.eligibleForReview,
        modelVersion: prediction.modelVersion,
        validationStatus: prediction.validationStatus,
      },
    });
    eliteAnalysis = {
      ...eliteAnalysis,
      eliteQualified: false,
      valueQualified: false,
      researchQualified: false,
      qualification: 'REJECT',
      rejectedReasons: [...new Set([...eliteAnalysis.rejectedReasons,
        'Strict prepared research remains unvalidated and non-actionable'])],
    };
  }
  const projection: NBACandidate['projection'] = prediction ? {
    status: prediction.expectedStat == null ? 'UNAVAILABLE' as const : 'OK' as const,
    projection: prediction.expectedStat,
    uncertainty: prediction.statUncertainty,
    sampleSize: prediction.sampleSize,
    reliability: prediction.reliability,
    reliabilityReasons: prediction.reasons as SportProjection['reliabilityReasons'],
    method: 'nba_model_v1_rate_minutes_distribution',
    inputs: { modelVersion: prediction.modelVersion, validationStatus: prediction.validationStatus,
      modelRevision: prediction.modelBinding?.revision ?? null,
      modelSourceHash: prediction.modelBinding?.sourceHash ?? null,
      modelRuntimeHash: prediction.modelBinding?.runtimeHash ?? null,
      modelInputHash: prediction.modelBinding?.inputHash ?? null,
      modelOutputHash: prediction.modelBinding?.outputHash ?? null,
      expectedMinutes: prediction.expectedMinutes, minutesUncertainty: prediction.minutesUncertainty,
      quoteStatus: prediction.quoteStatus },
  } : candidate.projection;
  return {
    ...candidate,
    id: candidateId,
    market,
    marketLabel: metadata.label,
    line: quote.line,
    side,
    book: quote.book,
    oddsAmerican: quote.odds,
    isAlternate: quote.isAlternate,
    priceTimestamp: quote.updatedAt,
    priceFreshness: classifyPriceFreshness(quote.updatedAt),
    history,
    projection,
    nbaPrediction: prediction,
    nbaProjectionInput: projectionInput,
    eliteAnalysis,
    alternateLines: null,
    crossBookThreshold: null,
  };
}

export function repriceFreshFinderReceiptCandidates(candidates: NBACandidate[], receipt: NBAResearchReceipt,
  expected: { id: string; tipoff: string; homeTeam: string; awayTeam: string }, now = Date.now(),
  eligibleProps?: readonly NormalizedProp[]) {
  const allowed = eligibleProps ? new Set(eligibleProps.map(prop => JSON.stringify([
    prop.eventId, prop.player, prop.sourceMarketKey, prop.line, prop.sportsbookKey,
  ]))) : null;
  const quotes = normalizeNBAResearchReceipt(receipt, expected, undefined, now).filter(quote => !allowed
    || allowed.has(JSON.stringify([quote.eventId, quote.player, quote.sourceMarket, quote.line, quote.bookKey])));
  const byQuote = new Map<string, NBAResearchQuote>();
  const byOpposite = new Map<string, NBAResearchQuote>();
  for (const quote of quotes) {
    if (!quote.player || quote.line == null || !['over', 'under'].includes(quote.selection.toLowerCase())) continue;
    const market = getNBAMarketMetadata(quote.sourceMarket)?.canonicalMarketKey;
    if (!market) continue;
    const side = quote.selection.toLowerCase();
    const key = JSON.stringify([quote.eventId, quote.player, market, quote.line, quote.bookKey, side]);
    byQuote.set(key, quote);
    byOpposite.set(key, quote);
  }
  const priorByBase = new Map<string, NBACandidate[]>();
  for (const candidate of candidates) {
    const bookKey = candidate.id.slice(candidate.id.lastIndexOf('|') + 1);
    const key = JSON.stringify([candidate.eventId, candidate.playerName, candidate.market, candidate.side, bookKey]);
    const entries = priorByBase.get(key) ?? [];
    entries.push(candidate);
    priorByBase.set(key, entries);
  }
  const repriced: NBACandidate[] = [];
  const ids = new Set<string>();
  let unmatchedQuotes = 0;
  for (const quote of byQuote.values()) {
    const metadata = getNBAMarketMetadata(quote.sourceMarket);
    if (!metadata || !quote.player || quote.line == null) continue;
    const side = quote.selection.toLowerCase() as 'over' | 'under';
    const baseKey = JSON.stringify([quote.eventId, quote.player, metadata.canonicalMarketKey, side, quote.bookKey]);
    const previous = priorByBase.get(baseKey);
    if (!previous?.length) {
      unmatchedQuotes += 1;
      continue;
    }
    const prior = previous.find(candidate => candidate.line === quote.line) ?? previous[0];
    const oppositeSide = side === 'over' ? 'under' : 'over';
    const oppositeKey = JSON.stringify([quote.eventId, quote.player, metadata.canonicalMarketKey,
      quote.line, quote.bookKey, oppositeSide]);
    const opposite = byOpposite.get(oppositeKey) ?? null;
    const candidate = repriceFinderCandidate(prior, quote, opposite, now);
    if (ids.has(candidate.id)) throw new Error('V1_QUOTE_REPRICE_DUPLICATE');
    ids.add(candidate.id);
    repriced.push(candidate);
  }
  return { candidates: repriced, omitted: Math.max(0, candidates.length - repriced.length), unmatchedQuotes };
}

type FinderQuoteIdentity = Pick<NBACandidate, 'id' | 'eventId' | 'playerName' | 'market' | 'line' | 'side'
  | 'book' | 'oddsAmerican' | 'priceTimestamp'>;

export function createFreshFinderReceiptSelector(receipt: NBAResearchReceipt,
  expected: { id: string; tipoff: string; homeTeam: string; awayTeam: string }, now = Date.now()) {
  const quotes = normalizeNBAResearchReceipt(receipt, expected, undefined, now);
  const byId = new Map<string, typeof quotes[number]>();
  for (const quote of quotes) {
    const metadata = getNBAMarketMetadata(quote.sourceMarket);
    const side = quote.selection.toLowerCase();
    if (!metadata || !quote.player || !['over', 'under'].includes(side)) continue;
    const id = `${quote.eventId}|${quote.player}|${metadata.canonicalMarketKey}|${quote.line}|${side}|${quote.bookKey}`;
    byId.set(id, quote);
  }
  const expiredQuotes = new Map<string, Array<{ quote: typeof quotes[number]; order: number }>>();
  let order = 0;
  for (const book of receipt.data.bookmakers ?? []) for (const market of book.markets ?? []) {
    if (!receipt.requestedMarkets.includes(market.key)) continue;
    const updatedAt = Date.parse(market.last_update ?? '');
    const observedAt = Date.parse(receipt.marketObservedAt?.[market.key] ?? receipt.observedAt);
    if (!Number.isFinite(updatedAt) || !Number.isFinite(observedAt) || observedAt > now || updatedAt > observedAt) continue;
    const quoteTtlMs = market.key.endsWith('_q1') ? 120000 : 300000;
    const validatedAt = Math.max(Date.parse(receipt.observedAt), observedAt, updatedAt);
    if (!Number.isFinite(validatedAt) || validatedAt > now || validatedAt - updatedAt > quoteTtlMs
      || now - updatedAt <= quoteTtlMs) continue;
    const historicalReceipt: NBAResearchReceipt = { ...receipt, requestedMarkets: [market.key],
      data: { ...receipt.data, bookmakers: [{ ...book, markets: [market] }] } };
    for (const quote of normalizeNBAResearchReceipt(historicalReceipt, expected, undefined, validatedAt)) {
      if (!quote.player || !['over', 'under'].includes(quote.selection.toLowerCase())) continue;
      const metadata = getNBAMarketMetadata(quote.sourceMarket);
      if (!metadata) continue;
      const candidateId = `${quote.eventId}|${quote.player}|${metadata.canonicalMarketKey}|${quote.line}|${quote.selection.toLowerCase()}|${quote.bookKey}`;
      const entries = expiredQuotes.get(candidateId) ?? [];
      entries.push({ quote, order: order++ });
      expiredQuotes.set(candidateId, entries);
    }
  }
  const matches = (candidate: FinderQuoteIdentity, quote: typeof quotes[number]) =>
    candidate.eventId === quote.eventId && candidate.playerName === quote.player
      && candidate.market === getNBAMarketMetadata(quote.sourceMarket)?.canonicalMarketKey
      && candidate.line === quote.line && candidate.side === quote.selection.toLowerCase()
      && candidate.book === quote.book && candidate.oddsAmerican === quote.odds && candidate.priceTimestamp === quote.updatedAt;
  return function select<T extends FinderQuoteIdentity>(candidates: T[]) {
    const current: T[] = [];
    const quoteDeadlines = new Map<string, number>();
    const candidatesById = new Map(candidates.map(candidate => [candidate.id, candidate]));
    const expired: Array<{ id: string; order: number }> = [];
    let deadline = Infinity;
    for (const candidate of candidatesById.values()) {
      const matching = expiredQuotes.get(candidate.id)?.find(entry => matches(candidate, entry.quote));
      if (matching) expired.push({ id: candidate.id, order: matching.order });
    }
    expired.sort((a, b) => a.order - b.order);
    for (const candidate of candidates) {
      const quote = byId.get(candidate.id);
      if (!quote || !matches(candidate, quote)) continue;
      current.push(candidate);
      const expiresAt = Date.parse(quote.updatedAt) + (quote.sourceMarket.endsWith('_q1') ? 120000 : 300000);
      quoteDeadlines.set(candidate.id, expiresAt);
      deadline = Math.min(deadline, expiresAt);
    }
    return { candidates: current, omitted: candidates.length - current.length, quoteExpiresAtMs: deadline, quoteDeadlines,
      expiredCandidateIds: expired.map(item => item.id) };
  };
}

export function selectFreshFinderReceiptCandidates<T extends FinderQuoteIdentity>(candidates: T[], receipt: NBAResearchReceipt,
  expected: { id: string; tipoff: string; homeTeam: string; awayTeam: string }, now = Date.now()) {
  return createFreshFinderReceiptSelector(receipt, expected, now)(candidates);
}