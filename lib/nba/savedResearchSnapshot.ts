import type { ResearchSession } from '../ai/agent/session';
import { buildNBAResearchPresentation } from './prediction/gameLines/presentationBridge';
import { buildNBAResearchRankingPage, NBA_DELIVERY_BYTE_LIMIT } from './researchDelivery';
import { buildPickPresentation } from './presentation/adapter';
import { bestNBASportsbookSelections, isAllowedNBAAmericanOdds, isLowThresholdNBAMarket } from './researchMarkets';
import { rankNBAResearchCandidates } from './researchRankings';
import type { PickPresentationInput, PresentationSort } from './presentation/types';
import { percentileFactorScores } from './rankingPercentiles';
import { nbaExpectedValuePercent } from './prediction/pricing';
import { NBA_MINIMUM_STAT_GAMES } from './prediction/historyCoverage';

function savedSelectionIdentity(subject: PickPresentationInput['subject']) {
  const market = subject.market.key.replace(/^alternate_/, '');
  if (subject.kind === 'PLAYER_PROP') {
    const player = subject.player.id == null
      ? `name:${subject.player.name.trim().toLowerCase()}|team:${(subject.player.team ?? '').trim().toLowerCase()}`
      : `id:${subject.player.id}`;
    return JSON.stringify(['PLAYER_PROP', subject.gameId, player, market, subject.market.side]);
  }
  return JSON.stringify(['GAME_LINE', subject.gameId, market, subject.market.type,
    subject.market.selection ?? null, subject.market.team ?? null]);
}

function uniqueSavedSelections<T extends { subject: PickPresentationInput['subject'] }>(rows: readonly T[]): T[] {
  const seen = new Set<string>();
  return rows.filter(row => {
    const identity = savedSelectionIdentity(row.subject);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

function isStraightOdds(odds: number | null | undefined) {
  return odds != null && Number.isSafeInteger(odds) && odds >= -180 && isAllowedNBAAmericanOdds(odds);
}

function rankHistoricalResearch<T extends { candidateId: string; subject: import('./presentation').PickPresentationInput['subject'] }>(
  rows: T[], candidates: ResearchSession['candidates']) {
  const records = new Map(candidates.map(candidate => [candidate.candidateId, candidate]));
  const values = rows.map(row => {
    const record = records.get(row.candidateId);
    const prediction = record?.nbaHistoricalSummary?.prediction ?? record?.nbaPrediction;
    const probability = row.subject.kind === 'PLAYER_PROP'
      ? prediction?.probabilities?.[row.subject.market.side] : null;
    const uncertainty = prediction?.statUncertainty;
    const projection = prediction?.expectedStat;
    const opponentEvidence = record?.nbaResearchEvidence?.context.evidence.filter(entry =>
      entry.id.startsWith('opponent.') && !['UNKNOWN', 'UNAVAILABLE', 'CONFLICTED'].includes(entry.state)
      && entry.sourceRefs.length > 0) ?? [];
    return [
      typeof probability === 'number' && probability >= 0 && probability <= 1 ? probability : null,
      prediction?.expectedValuePercent ?? null,
      prediction?.availableSampleSize ?? null,
      typeof uncertainty === 'number' && uncertainty >= 0 && typeof projection === 'number' && projection > 0
        ? -uncertainty / projection : null,
      record?.nbaHistoricalSummary?.opponentEvidenceGroups
        ?? (opponentEvidence.length ? new Set(opponentEvidence.map(entry => entry.correlationGroup)).size : null),
    ].map(value => typeof value === 'number' && Number.isFinite(value) ? value : null);
  });
  const scores = percentileFactorScores(values);
  return rows.map((row, index) => ({ row, score: scores[index] }))
    .sort((a, b) => b.score - a.score || a.row.candidateId.localeCompare(b.row.candidateId))
    .map(entry => entry.row);
}

export function buildSavedNBAResearchPage(session: ResearchSession, sessionId: string, date: string,
  page: number, pageSize: number, now = Date.now(), sort: PresentationSort = 'BEST', lowThreshold = false,
  straightOnly = false) {
  const capturedAt = Date.parse(session.generatedAt);
  const snapshotOnly = session.nbaV1Discovery?.snapshotOnly === true;
  if (session.sport !== 'nba' || session.date !== date || !Number.isFinite(capturedAt) || capturedAt > now
    || !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 20
    || !Number.isSafeInteger(page * pageSize)) throw new Error('SAVED_RESEARCH_SNAPSHOT_INVALID');
  if (!['BEST', 'MOST_LIKELY', 'BEST_VALUE'].includes(sort) || typeof lowThreshold !== 'boolean'
    || typeof straightOnly !== 'boolean'
    || (!session.nbaHistoricalCapture && !snapshotOnly && (sort !== 'BEST' || lowThreshold))) {
    throw new Error('SAVED_RESEARCH_SORT_INVALID');
  }
  const capturedModels = session.nbaHistoricalCapture ? new Map(session.candidates.map(candidate =>
    [candidate.candidateId, candidate.nbaHistoricalSummary?.prediction ?? candidate.nbaPrediction])) : null;
  const query = sort === 'MOST_LIKELY' ? 'Most likely NBA research'
    : sort === 'BEST_VALUE' ? 'Best value NBA research' : session.queryIntent;
  const presentation = session.nbaHistoricalCapture ? { ...buildPickPresentation({ requestedSort: 'BEST', picks: [] }),
    recommendedCandidateIds: [], researchRankings: [], recommendations: [], researchedCandidates: [] }
    : buildNBAResearchPresentation(session, query, [], capturedAt);
  const selectedPresentation = session.nbaHistoricalCapture ? presentation : {
    ...presentation,
    requestedSort: sort,
    picks: uniqueSavedSelections(rankNBAResearchCandidates(presentation.picks, capturedAt, sort)
      .map(row => row.pick)
      .filter(pick => (!lowThreshold || pick.subject.kind === 'PLAYER_PROP'
        && isLowThresholdNBAMarket(pick.subject.market.key, pick.subject.market.line))
        && (!straightOnly || isStraightOdds(pick.pricing.americanOdds)))),
  };
  let result = buildNBAResearchRankingPage(selectedPresentation, sessionId, date, page, pageSize, capturedAt);
  if ((result.exactTotal === 0 || session.nbaHistoricalCapture) && session.nbaPresentationResearch?.length) {
    const recorded = session.nbaPresentationResearch.map(input => ({ ...input,
      quoteTimestamp: input.quoteTimestamp ?? input.researchEvidence?.find(evidence => evidence.category === 'VERIFIED_QUOTE')?.observedAt,
    }));
    let retained = [...new Map(recorded.filter(input => input.americanOdds != null && isAllowedNBAAmericanOdds(input.americanOdds) && input.sportsbook
      && Number.isFinite(Date.parse(input.quoteTimestamp ?? '')) && Date.parse(input.quoteTimestamp!) <= capturedAt)
      .map(input => [input.candidateId, input])).values()];
    if (capturedModels) retained = retained.filter(input => {
      const prediction = capturedModels.get(input.candidateId);
      const probabilities = prediction?.probabilities;
      return input.subject.kind === 'PLAYER_PROP'
        && Boolean(input.subject.gameId && input.subject.market.key && input.subject.player.name.trim())
        && Number.isSafeInteger(input.subject.player.id) && (input.subject.player.id ?? 0) > 0
        && input.subject.market.line != null && Number.isFinite(input.subject.market.line)
        && prediction != null && ['HIGH', 'MEDIUM', 'LOW'].includes(prediction.reliability)
        && Number.isFinite(prediction.expectedStat) && Number.isSafeInteger(prediction.availableSampleSize)
        && prediction.availableSampleSize >= NBA_MINIMUM_STAT_GAMES
        && probabilities != null
        && [probabilities.over, probabilities.under, probabilities.push].every(value =>
          Number.isFinite(value) && value >= 0 && value <= 1)
        && Math.abs(probabilities.over + probabilities.under + probabilities.push - 1) <= 1e-9;
    });
    if (capturedModels) {
      const distinct = new Map<string, typeof retained[number]>();
      for (const input of retained) {
        if (input.subject.kind !== 'PLAYER_PROP') continue;
        const key = JSON.stringify([input.subject.gameId, input.subject.player.id, input.subject.market.key,
          input.subject.market.side, input.subject.market.line]);
        const previous = distinct.get(key);
        if (!previous || input.americanOdds! > previous.americanOdds!) distinct.set(key, input);
      }
      retained = [...distinct.values()];
    }
    retained = bestNBASportsbookSelections(retained, input => ({
      subject: input.subject, odds: input.americanOdds, book: input.sportsbook, status: input.quoteStatus,
    }));
    if (lowThreshold) retained = retained.filter(input => input.subject.kind === 'PLAYER_PROP'
      && isLowThresholdNBAMarket(input.subject.market.key, input.subject.market.line));
    if (straightOnly) retained = retained.filter(input => isStraightOdds(input.americanOdds));
    if (sort === 'BEST' && session.nbaHistoricalCapture) {
      retained = rankHistoricalResearch(retained, session.candidates);
    } else if (snapshotOnly) {
      const metric = (input: typeof retained[number]) => {
        const model = input.provisionalModel;
        const value = sort === 'BEST_VALUE' ? model?.evPercent
          : sort === 'MOST_LIKELY' ? model?.probability : null;
        return typeof value === 'number' && Number.isFinite(value) ? value : -Infinity;
      };
      if (sort === 'BEST') {
        const values = retained.map(input => {
          const model = input.provisionalModel;
          const estimate = model?.expectedStat;
          const uncertainty = model?.statUncertainty;
          const evidenceGroups = new Set((input.researchEvidence ?? [])
            .filter(evidence => evidence.source && evidence.stance === 'SUPPORTING')
            .map(evidence => evidence.category));
          return [model?.probability ?? null, model?.evPercent ?? null,
            model?.provenance.availableSampleSize ?? null,
            estimate != null && uncertainty != null && estimate > 0 ? -uncertainty / estimate : null,
            evidenceGroups.size || null];
        });
        const scores = percentileFactorScores(values);
        retained = retained.map((input, index) => ({ input, score: scores[index] }))
          .sort((a, b) => b.score - a.score || a.input.candidateId.localeCompare(b.input.candidateId))
          .map(entry => entry.input);
      } else {
        retained.sort((a, b) => metric(b) - metric(a) || a.candidateId.localeCompare(b.candidateId));
      }
    } else if (sort !== 'BEST') {
      const metric = (input: typeof retained[number]) => {
        const prediction = capturedModels?.get(input.candidateId);
        const hypotheticalEv = prediction?.probabilities && input.subject.kind === 'PLAYER_PROP' && input.americanOdds != null
          ? nbaExpectedValuePercent({ outcomes: prediction.probabilities, direction: input.subject.market.side,
            americanOdds: input.americanOdds }) : null;
        const value = sort === 'BEST_VALUE' ? prediction?.expectedValuePercent ?? hypotheticalEv
          : input.subject.kind === 'PLAYER_PROP' && input.subject.market.side === 'over' ? prediction?.probabilities?.over
            : input.subject.kind === 'PLAYER_PROP' && input.subject.market.side === 'under' ? prediction?.probabilities?.under : null;
        return typeof value === 'number' && Number.isFinite(value) ? value : -Infinity;
      };
      retained.sort((a, b) => metric(b) - metric(a) || a.candidateId.localeCompare(b.candidateId));
    }
    retained = uniqueSavedSelections(retained);
    if (session.nbaHistoricalCapture) retained = retained.slice(0, 25);
    const offset = (page - 1) * pageSize;
    const historical = buildPickPresentation({ requestedSort: 'BEST', picks: retained.slice(offset, offset + pageSize).map(input => ({
      candidateId: input.candidateId, subject: input.subject, matchup: input.matchup,
      provisionalModel: input.provisionalModel,
      americanOdds: input.americanOdds, sportsbook: input.sportsbook, quoteTimestamp: input.quoteTimestamp,
      quoteStatus: 'EXPIRED', seasonPhase: input.seasonPhase, seasonPhaseCertainty: input.seasonPhaseCertainty,
      scoreSource: input.scoreSource, researchScore: null, trueProbability: null, modelProbability: null, evPercent: null,
      researchEvidence: (input.researchEvidence ?? []).slice(0, 8).map(evidence => ({ ...evidence, detail: evidence.detail.slice(0, 800) })),
      missing: (input.missing ?? []).slice(0, 12),
    })) });
    const hasMore = offset + historical.picks.length < retained.length;
    result = { ...result, exactTotal: retained.length, returned: historical.picks.length, hasMore, nextPage: hasMore ? page + 1 : null,
      diagnostics: { ...result.diagnostics, totalCandidates: retained.length, excludedCandidates: 0 },
      nbaPresentation: { ...result.nbaPresentation, picks: historical.picks, researchRankings: [], researchedCandidates: historical.picks } };
  }
  const picks = result.nbaPresentation.picks.map(pick => {
    const prediction = capturedModels?.get(pick.candidateId);
    return { ...pick,
    disposition: 'RESEARCH_ONLY' as const, tierDecision: null,
    pricing: { ...pick.pricing, quoteStatus: 'EXPIRED' },
    metrics: { ...pick.metrics, trueProbability: null, modelProbability: null, evPercent: null, tierScore: null },
    publicationEligibility: pick.publicationEligibility ? { ...pick.publicationEligibility, publishable: false,
      probabilityValidated: false, evValidated: false, validationStatus: 'UNVALIDATED' as const,
      reason: 'Saved historical research only; expired prices and no wagering publication authority.' } : undefined,
    ...(prediction && session.nbaHistoricalCapture ? { historicalModelEstimate: {
      projection: prediction.expectedStat, projectionUncertainty: prediction.statUncertainty,
      sampleSize: prediction.availableSampleSize, overProbability: prediction.probabilities?.over ?? null,
      underProbability: prediction.probabilities?.under ?? null, pushProbability: prediction.probabilities?.push ?? null,
      expectedValuePercent: prediction.expectedValuePercent, analyzedAt: prediction.evaluatedAt ?? prediction.asOf,
    } } : snapshotOnly && pick.provisionalModel ? { historicalModelEstimate: {
      projection: pick.provisionalModel.expectedStat, projectionUncertainty: pick.provisionalModel.statUncertainty,
      sampleSize: pick.provisionalModel.provenance.availableSampleSize,
      overProbability: pick.provisionalModel.probabilities?.over ?? null,
      underProbability: pick.provisionalModel.probabilities?.under ?? null,
      pushProbability: pick.provisionalModel.probabilities?.push ?? null,
      expectedValuePercent: pick.provisionalModel.evPercent,
      analyzedAt: pick.provisionalModel.provenance.evaluatedAt,
    } } : { historicalModelEstimate: undefined }),
    provisionalModel: undefined, researchEstimates: undefined,
  }; });
  const response = { ...result, mode: 'SAVED_SNAPSHOT' as const,
    snapshotAt: session.nbaHistoricalCapture?.additionalCaptures?.length
      ? session.generatedAt : session.nbaHistoricalCapture?.analyzedAt ?? session.generatedAt,
    priceStatus: 'EXPIRED' as const, currentEligible: 0, validatedPicks: 0,
    historicalModelEstimates: Boolean(session.nbaHistoricalCapture || snapshotOnly),
    ...(session.nbaHistoricalCapture ? { archivedCandidateCount: session.nbaHistoricalCapture.candidateCount
      + (session.nbaHistoricalCapture.additionalCaptures ?? []).reduce((sum, capture) => sum + capture.candidateCount, 0) } : {}), sort, lowThreshold,
    straightOnly,
    diagnostics: { ...result.diagnostics, historical: true, snapshotAt: session.generatedAt, currentEligible: 0 },
    nbaPresentation: { ...result.nbaPresentation, picks, recommendations: [], recommendedCandidateIds: [],
      researchedCandidates: picks } };
  if (Buffer.byteLength(JSON.stringify(response)) > NBA_DELIVERY_BYTE_LIMIT) throw new Error('SAVED_RESEARCH_PAGE_TOO_LARGE');
  return response;
}