import type { AgentTurnResult } from '../ai/agent/runner';
import type { PresentedPick } from './presentation';
import { filterNBAResearchStraights, NBA_RESEARCH_QUOTE_MAX_AGE_MS, nbaResearchRankingSummary, rankNBAResearchCandidates, researchRankingExclusionsAt, summarizeNBAResearchRankings } from './researchRankings';
import { nbaEvidenceScoringBreakdown } from './evidenceCandidates';
import { isAllowedNBAAmericanOdds } from './researchMarkets';

export const NBA_DELIVERY_CARD_LIMIT = 40;
export const NBA_DELIVERY_BYTE_LIMIT = 512000;
export const NBA_RESEARCH_PAGE_ENDPOINT = '/api/nba/research/rankings';
export const NBA_RESEARCH_PAGE_SIZE = 20;

export function buildNBAReceiptResearchPage(presentation: NonNullable<AgentTurnResult['nbaPresentation']>,
  researchSessionId: string, date: string, page: number, pageSize: number) {
  const rows = presentation.picks.filter(pick => isAllowedNBAAmericanOdds(pick.pricing.americanOdds));
  const offset = (page - 1) * pageSize;
  const picks = rows.slice(offset, offset + pageSize).map(compactCard);
  const hasMore = offset + picks.length < rows.length;
  const response = { researchSessionId, date, page, pageSize, exactTotal: rows.length, returned: picks.length,
    hasMore, nextPage: hasMore ? page + 1 : null, diagnostics: { totalCandidates: rows.length, excludedCandidates: 0,
      quoteOnly: true, scoredRankings: false }, nbaPresentation: { ...presentation, picks, recommendations: [],
      recommendedCandidateIds: [], researchRankings: [], researchedCandidates: picks } };
  if (Buffer.byteLength(JSON.stringify(response)) > NBA_DELIVERY_BYTE_LIMIT) throw new Error('NBA receipt page exceeds safe payload limit.');
  return response;
}

export function buildNBAResearchRankingPage(
  presentation: NonNullable<AgentTurnResult['nbaPresentation']>,
  researchSessionId: string, date: string, page: number, pageSize: number,
  evaluatedAt = Date.now(), straightOnly = false,
) {
  if (straightOnly && presentation.requestedSort !== 'MOST_LIKELY') throw new Error('NBA_STRAIGHTS_SORT_INVALID');
  const ranked = rankNBAResearchCandidates(presentation.picks, evaluatedAt, presentation.requestedSort);
  const rows = straightOnly ? filterNBAResearchStraights(ranked) : ranked;
  const exclusionCounts = new Map<string, number>();
  for (const pick of presentation.picks) for (const reason of new Set(researchRankingExclusionsAt(pick, evaluatedAt))) {
    exclusionCounts.set(reason, (exclusionCounts.get(reason) ?? 0) + 1);
  }
  const offset = (page - 1) * pageSize;
  const selected = rows.slice(offset, offset + pageSize);
  const picks = selected.map(({ pick }) => {
    const compact = compactCard(pick);
    return { ...bounded({ candidateId: compact.candidateId, subject: compact.subject, tierDecision: compact.tierDecision,
      disposition: compact.disposition, pricing: compact.pricing, metrics: compact.metrics, season: compact.season,
      researchQuality: compact.researchQuality, scoreSource: compact.scoreSource,
      researchCandidate: compact.researchCandidate,
      provisionalModel: compact.provisionalModel,
      publicationEligibility: compact.publicationEligibility, researchEstimates: compact.researchEstimates,
      missing: compact.missing }) as PresentedPick, researchEvidence: compact.researchEvidence,
      ...(compact.matchup ? { matchup: structuredClone(compact.matchup) } : {}) };
  });
  const researchRankings = selected.map((row, index) => ({ candidateId: row.pick.candidateId,
    rank: offset + index + 1, researchScore: row.score, label: row.pick.researchQuality?.seasonal && row.pick.researchQuality.seasonal.currentGames < 10
      ? 'UNVALIDATED EARLY-SEASON RESEARCH' as const : 'UNVALIDATED RESEARCH' as const,
    supportingEvidence: row.supportingEvidence, counterEvidence: row.counterEvidence,
    scoreKind: row.pick.researchCandidate ? 'EVIDENCE_COMPLETENESS' as const : 'LEGACY_RESEARCH_SCORE' as const,
    scoringBreakdown: row.pick.researchCandidate ? nbaEvidenceScoringBreakdown(row.pick, evaluatedAt) : null,
    limitations: row.limitations.slice(0, 12).map(reason => reason.slice(0, 800)) }));
  const hasMore = offset + picks.length < rows.length;
  const response = { researchSessionId, date, page, pageSize, straightOnly, exactTotal: rows.length, returned: picks.length,
    hasMore, nextPage: hasMore ? page + 1 : null,
    diagnostics: { totalCandidates: presentation.picks.length,
      excludedCandidates: presentation.picks.length - rows.length,
      quoteMaxAgeMs: NBA_RESEARCH_QUOTE_MAX_AGE_MS,
      exclusionReasons: [...exclusionCounts].sort((first, second) => second[1] - first[1]
        || first[0].localeCompare(second[0])).slice(0, 12).map(([reason, count]) => ({ reason: reason.slice(0, 800), count })) },
    nbaPresentation: { schemaVersion: presentation.schemaVersion, outcome: 'RESEARCH_ONLY' as const,
      requestedSort: presentation.requestedSort, sortStatus: 'SOURCE_ORDER' as const, picks, researchRankings,
      recommendedCandidateIds: [], recommendations: [], researchedCandidates: picks } };
  if (Buffer.byteLength(JSON.stringify(response)) > NBA_DELIVERY_BYTE_LIMIT) {
    throw new Error('NBA research ranking page exceeds safe payload limit.');
  }
  return response;
}
const internalFields = new Set(['nbaProjectionInput', 'nbaResearchEvidence', 'nbaHistory', 'contextEvidence', 'intelligenceEvidence',
  'nbaPrediction', 'nbaProjectionInput', 'projection', 'availability', 'assessment', 'signals', 'snapshot', 'raw', 'nbaResearchPreflight']);

function bounded(value: unknown, depth = 0): unknown {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
  if (typeof value === 'string') return value.slice(0, 800);
  if (depth >= 6) return null;
  if (Array.isArray(value)) return value.slice(0, 12).map(entry => bounded(entry, depth + 1));
  if (typeof value !== 'object') return undefined;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !internalFields.has(key))
    .map(([key, entry]) => [key, bounded(entry, depth + 1)]));
}

function compactCard(card: PresentedPick): PresentedPick {
  const categories = new Set<string>();
  const supporting = card.researchEvidence.filter(entry => {
    if (entry.supportable !== true || entry.stance !== 'SUPPORTING' || !entry.source?.trim() || !entry.detail.trim()
      || ['VERIFIED_QUOTE', 'RISK', 'UNAVAILABLE'].includes(entry.category) || categories.has(entry.category)) return false;
    categories.add(entry.category);
    return true;
  });
  const supplemental = [...card.researchEvidence]
    .sort((first, second) => Number(second.category === 'VERIFIED_QUOTE') - Number(first.category === 'VERIFIED_QUOTE'))
    .filter((entry, index, entries) => !supporting.includes(entry) && !supporting.some(other =>
      other.category === entry.category && other.id === entry.id && other.detail === entry.detail)
      && entries.findIndex(other => other.category === entry.category && other.id === entry.id && other.detail === entry.detail) === index)
    .slice(0, Math.max(1, 8 - supporting.length));
  return { ...card,
    ...(card.researchCandidate ? { researchCandidate: bounded(card.researchCandidate) as PresentedPick['researchCandidate'] } : {}),
    ...(card.matchup ? { matchup: structuredClone(card.matchup) } : {}),
    researchQuality: bounded(card.researchQuality, 2) as PresentedPick['researchQuality'],
    researchEvidence: [...supporting, ...supplemental]
      .map(entry => ({ ...bounded(entry) as PresentedPick['researchEvidence'][number], detail: entry.detail.slice(0, 600) })),
    missing: [...new Set(card.missing)].slice(0, 8).map(reason => reason.slice(0, 400)),
    tierDecision: card.tierDecision ? { ...card.tierDecision,
      tierRequirementsPassed: card.tierDecision.tierRequirementsPassed.slice(0, 6),
      tierRequirementsFailed: [...new Set(card.tierDecision.tierRequirementsFailed)].slice(0, 8),
    } : null };
}

export function compactNBAResearchDelivery(result: AgentTurnResult): AgentTurnResult {
  if (result.meta?.sport !== 'nba' || !result.nbaPresentation) return result;
  const original = result.nbaPresentation;
  result = { ...result, results: result.results.slice(0, 25) };
  const allowed = original.picks.filter(pick => isAllowedNBAAmericanOdds(pick.pricing.americanOdds));
  if (allowed.length !== original.picks.length) {
    const ids = new Set(allowed.map(pick => pick.candidateId));
    result = { ...result, nbaPresentation: { ...original, picks: allowed,
      recommendedCandidateIds: original.recommendedCandidateIds.filter(id => ids.has(id)),
      recommendations: original.recommendations.filter(pick => ids.has(pick.candidateId)),
      researchedCandidates: original.researchedCandidates.filter(pick => ids.has(pick.candidateId)),
      researchRankings: original.researchRankings.filter(row => ids.has(row.candidateId)) } };
  }
  const presentation = result.nbaPresentation!;
  const evaluatedAt = Date.now();
  const fullResearch = rankNBAResearchCandidates(presentation.picks.filter(card => !presentation.recommendedCandidateIds.includes(card.candidateId)),
    evaluatedAt, presentation.requestedSort);
  if (presentation.picks.length <= NBA_DELIVERY_CARD_LIMIT && (result.nbaV2Diagnostics?.length ?? 0) <= 8
    && Buffer.byteLength(JSON.stringify(result)) <= NBA_DELIVERY_BYTE_LIMIT - 2048) {
    const recommended = new Set(presentation.recommendedCandidateIds);
    const synchronized = { ...result, closestMisses: [], nbaPresentation: { ...presentation,
      researchRankings: nbaResearchRankingSummary(fullResearch.map(row => row.pick), evaluatedAt, presentation.requestedSort),
      recommendations: presentation.picks.filter(card => recommended.has(card.candidateId)),
      researchedCandidates: presentation.picks.filter(card => !recommended.has(card.candidateId)),
    }, meta: { ...result.meta, delivery: { ...(result.meta?.delivery as Record<string, unknown> | undefined),
      researchTotal: fullResearch.length, researchReturned: fullResearch.length, researchHasMore: false,
      researchSessionId: result.researchSessionId, researchPageEndpoint: NBA_RESEARCH_PAGE_ENDPOINT } } };
    if (Buffer.byteLength(JSON.stringify(synchronized)) <= NBA_DELIVERY_BYTE_LIMIT) return synchronized;
  }
  const diagnostics = result.nbaV2Diagnostics ?? [];
  const evaluated = diagnostics.filter(row => row.status === 'EVALUATED');
  const recommended = new Set(presentation.recommendedCandidateIds);
  const cards = [...presentation.picks].sort((first, second) => {
    const qualified = Number(recommended.has(second.candidateId)) - Number(recommended.has(first.candidateId));
    const priced = Number(second.pricing.state === 'PRICED') - Number(first.pricing.state === 'PRICED');
    return qualified || priced
      || first.candidateId.localeCompare(second.candidateId);
  });
  const selected: PresentedPick[] = [];
  const identities = new Set<string>();
  const add = (card: PresentedPick) => {
    const identity = JSON.stringify([card.subject.kind, card.subject.gameId,
      card.subject.kind === 'PLAYER_PROP' ? card.subject.player.id ?? card.subject.player.name : card.subject.market.team,
      card.subject.market, card.pricing.sportsbook, card.pricing.americanOdds]);
    if (identities.has(identity)) return;
    identities.add(identity); selected.push(card);
  };
  cards.filter(card => recommended.has(card.candidateId)).forEach(add);
  const exactInitialRankings = result.meta?.v1Delivery === 'CURRENT_DURABLE_RESEARCH'
    && presentation.recommendedCandidateIds.length === 0;
  if (exactInitialRankings) {
    for (const row of fullResearch) {
      if (selected.length >= NBA_DELIVERY_CARD_LIMIT) break;
      add(row.pick);
    }
  }
  for (const sort of ['MOST_LIKELY', 'BEST_VALUE'] as const) {
    const leaders = rankNBAResearchCandidates(cards.filter(card => !recommended.has(card.candidateId)), evaluatedAt, sort)
      .filter(row => sort !== 'BEST_VALUE' || (row.pick.provisionalModel?.evPercent ?? 0) > 0).slice(0, 3);
    for (const row of leaders) {
      if (selected.length >= NBA_DELIVERY_CARD_LIMIT) break;
      add(row.pick);
    }
  }
  for (const row of fullResearch) {
    if (selected.length >= NBA_DELIVERY_CARD_LIMIT) break;
    add(row.pick);
  }
  for (const kind of ['PLAYER_PROP', 'GAME_LINE']) {
    const rows = cards.filter(card => card.subject.kind === kind && !recommended.has(card.candidateId));
    let added = 0;
    for (const card of rows) {
      if (selected.length >= NBA_DELIVERY_CARD_LIMIT || added >= NBA_DELIVERY_CARD_LIMIT / 2) break;
      const before = selected.length; add(card); if (selected.length > before) added += 1;
    }
  }
  for (const card of cards) {
    if (selected.length >= NBA_DELIVERY_CARD_LIMIT) break;
    add(card);
  }
  const rejected = new Map<string, number>();
  for (const card of cards) for (const reason of new Set([...card.missing,
    ...(card.tierDecision?.pickTier === 'PASS' ? card.tierDecision.tierRequirementsFailed : [])])) {
    rejected.set(reason, (rejected.get(reason) ?? 0) + 1);
  }
  const research = [...diagnostics].sort((first, second) => Number(second.status === 'EVALUATED') - Number(first.status === 'EVALUATED')
    || (second.priorSeasonGames + second.currentSeasonGames) - (first.priorSeasonGames + first.currentSeasonGames)
    || first.candidateId.localeCompare(second.candidateId));
  const researchIdentities = new Set<string>();
  const topResearch = research.filter(row => {
    const key = `${row.player}|${row.market}`;
    if (researchIdentities.has(key)) return false;
    researchIdentities.add(key); return true;
  }).slice(0, 12).map(row => ({ ...row, roleEvidence: row.roleEvidence.slice(0, 3), injuryEvidence: row.injuryEvidence.slice(0, 3),
    matchupEvidence: row.matchupEvidence.slice(0, 3), missingEvidence: row.missingEvidence.slice(0, 5), reasons: row.reasons.slice(0, 5) }));
  const compact = { ...result,
    reply: result.reply.slice(0, 2400),
    results: result.results.slice(0, 25).map(row => bounded(row)), closestMisses: [], toolTrace: [], modeledGames: [],
    nbaV2Diagnostics: topResearch,
    meta: { ...bounded(result.meta) as NonNullable<AgentTurnResult['meta']>,
      ...(Array.isArray(result.meta?.nbaGameCoverage)
        ? { nbaGameCoverage: result.meta.nbaGameCoverage.map(game => bounded(game)) } : {}),
      ...(Array.isArray(result.meta?.nbaMarketCoverage)
        ? { nbaMarketCoverage: result.meta.nbaMarketCoverage.map(market => bounded(market)) } : {}),
      delivery: {
      totalCandidates: cards.length, returnedCandidates: Math.min(selected.length, NBA_DELIVERY_CARD_LIMIT),
      qualifiedRecommendations: presentation.recommendedCandidateIds.length,
      researchEstimates: evaluated.length, cardLimit: NBA_DELIVERY_CARD_LIMIT,
      diagnosticsStoredServerSide: true, sessionId: result.researchSessionId,
      researchTotal: fullResearch.length, researchReturned: 0, researchHasMore: false,
      ...(exactInitialRankings ? { initialRankingsExact: true } : {}),
      researchSessionId: result.researchSessionId, researchPageEndpoint: NBA_RESEARCH_PAGE_ENDPOINT,
      rejectionCounts: [...rejected].sort((first, second) => second[1] - first[1]).slice(0, 20)
        .map(([reason, count]) => ({ reason: reason.slice(0, 400), count })),
    } },
    nbaPresentation: { ...presentation, picks: selected.slice(0, NBA_DELIVERY_CARD_LIMIT).map(compactCard),
      researchRankingExclusions: [],
      recommendations: [], researchedCandidates: [], delivery: { totalCandidates: cards.length, returnedCandidates: selected.length } },
  } as AgentTurnResult;
  const exactSummaries = exactInitialRankings ? summarizeNBAResearchRankings(fullResearch, evaluatedAt) : [];
  const sync = () => {
    const picks = compact.nbaPresentation!.picks;
    compact.nbaPresentation!.recommendedCandidateIds = picks.filter(card => recommended.has(card.candidateId)).map(card => card.candidateId);
    compact.nbaPresentation!.recommendations = picks.filter(card => recommended.has(card.candidateId));
    compact.nbaPresentation!.researchedCandidates = picks.filter(card => !recommended.has(card.candidateId));
    const selectedIds = new Set(picks.map(card => card.candidateId));
    compact.nbaPresentation!.researchRankings = exactInitialRankings
      ? exactSummaries.filter(row => selectedIds.has(row.candidateId))
      : nbaResearchRankingSummary(picks.filter(card => !recommended.has(card.candidateId)), evaluatedAt, presentation.requestedSort);
    Object.assign(compact.meta!.delivery!, {
      researchReturned: compact.nbaPresentation!.researchRankings.length,
      researchHasMore: fullResearch.length > compact.nbaPresentation!.researchRankings.length,
    });
    (compact.meta!.delivery as { returnedCandidates: number }).returnedCandidates = picks.length;
    (compact.nbaPresentation as unknown as { delivery: { returnedCandidates: number } }).delivery.returnedCandidates = picks.length;
  };
  sync();
  while (Buffer.byteLength(JSON.stringify(compact)) > NBA_DELIVERY_BYTE_LIMIT && compact.nbaPresentation!.picks.length) {
    compact.nbaPresentation!.picks.pop(); sync();
  }
  if (Buffer.byteLength(JSON.stringify(compact)) > NBA_DELIVERY_BYTE_LIMIT) throw new Error('NBA research delivery exceeds safe payload limit.');
  return compact;
}