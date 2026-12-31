import { hasNBAPublicationMetrics, isNBAPublicationEligible, nbaPublicationEligibility } from '../publication';
import { isAllowedNBAAmericanOdds } from '../researchMarkets';
import {
  PICK_PRESENTATION_SCHEMA_VERSION,
  type AuthoritativeTierDecision,
  type PickPresentation,
  type PickPresentationInput,
  type PickPresentationInputSet,
  type PresentedPick,
} from './types';

function copyTierDecision(decision: AuthoritativeTierDecision | null | undefined): AuthoritativeTierDecision | null {
  if (!decision) return null;
  return {
    ...decision,
    tierRequirementsPassed: [...decision.tierRequirementsPassed],
    tierRequirementsFailed: [...decision.tierRequirementsFailed],
  };
}

function dispositionFor(input: PickPresentationInput, evidence: readonly unknown[]): PresentedPick['disposition'] {
  if (input.provisionalModel) return 'RESEARCH_ONLY';
  if (input.researchQuality?.seasonal) return 'RESEARCH_ONLY';
  if (!isNBAPublicationEligible(input.publicationEligibility)) return 'RESEARCH_ONLY';
  if (!input.tierDecision || evidence.length === 0) return 'RESEARCH_ONLY';
  if (input.tierDecision.pickTier === 'PASS') return 'PASS';
  if (input.americanOdds == null) return 'UNPRICED';
  if (!hasNBAPublicationMetrics({ ...input, tier: input.tierDecision.pickTier, tierScore: input.tierDecision.tierScore })) return 'RESEARCH_ONLY';
  if (input.tierDecision.pickTier === 'LEAN') return 'LEAN';
  return 'RECOMMENDED';
}

function copySubject(input: PickPresentationInput['subject']): PickPresentationInput['subject'] {
  if (input.kind === 'PLAYER_PROP') {
    return { ...input, player: { ...input.player }, market: { ...input.market } };
  }
  return { ...input, home: { ...input.home }, away: { ...input.away }, market: { ...input.market } };
}

function presentPick(input: PickPresentationInput): PresentedPick {
  const seasonal = input.researchQuality?.seasonal;
  const eligible = !input.provisionalModel && !seasonal && isNBAPublicationEligible(input.publicationEligibility);
  const publicationEligibility = eligible ? input.publicationEligibility! : nbaPublicationEligibility(seasonal?.version ?? input.publicationEligibility?.modelVersion);
  const researchEvidence = [...(input.researchEvidence ?? [])].map((entry) => ({ ...entry }));
  const provisionalModel = input.provisionalModel ? structuredClone(input.provisionalModel) : undefined;
  if (provisionalModel) {
    const model = provisionalModel;
    const detail = `UNVALIDATED existing V1 model: expected stat=${model.expectedStat ?? 'unavailable'}; stat uncertainty=${model.statUncertainty ?? 'unavailable'}; expected minutes=${model.expectedMinutes ?? 'unavailable'}; minutes uncertainty=${model.minutesUncertainty ?? 'unavailable'}. Uncertainty is not a confidence interval. Expected stat is not win probability.`;
    researchEvidence.push({ id: 'provisional.model.expectation', category: 'PROVISIONAL_MODEL', source: model.provenance.source,
      observedAt: model.provenance.evaluatedAt, detail, stance: 'CONTEXT', supportable: false });
    researchEvidence.push({ id: 'provisional.model.probability', category: 'PROVISIONAL_MODEL', source: model.provenance.source,
      observedAt: model.provenance.evaluatedAt, stance: 'CONTEXT', supportable: false,
      detail: model.probability == null ? `UNVALIDATED model probability unavailable: ${model.probabilityBlockedReasons.join('; ')}.`
        : `UNVALIDATED model probability=${(model.probability * 100).toFixed(2)}%; UNVALIDATED push-aware EV=${model.evPercent ?? 'unavailable'}%. Not calibrated; excluded from ranking.` });
    researchEvidence.push({ id: 'provisional.model.provenance', category: 'PROVISIONAL_MODEL', source: model.provenance.source,
      observedAt: model.provenance.evaluatedAt, stance: 'CONTEXT', supportable: false,
      detail: `${model.provenance.method} Original-input replay=${model.provenance.originalInputReproduced}; current usable n=${model.provenance.currentSampleSize ?? 'unknown'}; prior input n=${model.provenance.priorSampleSize ?? 'unknown'}; available n=${model.provenance.availableSampleSize}; output n=${model.provenance.outputSampleSize}. ${model.provenance.limitations.join(' ')}` });
  }
  const researchCandidate = input.researchCandidate ? structuredClone(input.researchCandidate) : undefined;
  if (researchCandidate && ['UNKNOWN', 'FEED_UNAVAILABLE', 'REPORT_MISSING', 'NOT_REPORTED'].includes(researchCandidate.injuryStatus)
    && !researchCandidate.missing.some(reason => /availability|injury/i.test(reason))) {
    researchCandidate.missing.push(`Player availability unverified: ${researchCandidate.injuryStatus}`);
  }
  const missing = [...(input.missing ?? [])];
  if (!eligible) missing.push(publicationEligibility.reason);
  if (input.americanOdds == null && !missing.includes('americanOdds')) missing.push('americanOdds');
  if (researchEvidence.length === 0 && !missing.includes('researchEvidence')) missing.push('researchEvidence');
  if (!input.tierDecision && !missing.includes('tierDecision')) missing.push('tierDecision');
  if (input.seasonPhase == null && !missing.includes('seasonPhase')) missing.push('seasonPhase');

  return {
    publicationEligibility,
    ...(provisionalModel ? { provisionalModel } : {}),
    ...(researchCandidate ? { researchCandidate } : {}),
    researchQuality: input.researchQuality ? { ...input.researchQuality, reasons: [...input.researchQuality.reasons],
      ...(seasonal ? { seasonal: structuredClone(seasonal) } : {}) } : null,
    scoreSource: input.scoreSource ?? null,
    ...(!eligible ? { researchEstimates: { unvalidatedProbability: provisionalModel || seasonal || input.researchCandidate ? null : input.trueProbability ?? null,
      unvalidatedModelProbability: provisionalModel || seasonal || input.researchCandidate ? null : input.modelProbability ?? null,
      unvalidatedEvPercent: provisionalModel || seasonal || input.researchCandidate ? null : input.evPercent ?? null } } : {}),
    candidateId: input.candidateId,
    subject: copySubject(input.subject),
    ...(input.matchup ? { matchup: structuredClone(input.matchup) } : {}),
    tierDecision: copyTierDecision(input.tierDecision),
    disposition: dispositionFor(input, researchEvidence),
    pricing: {
      state: input.americanOdds == null ? 'UNPRICED' : 'PRICED',
      sportsbook: input.sportsbook ?? null,
      americanOdds: input.americanOdds ?? null,
      quoteStatus: input.quoteStatus ?? null,
      quoteTimestamp: input.quoteTimestamp ?? null,
    },
    metrics: {
      trueProbability: eligible ? input.trueProbability ?? null : null,
      modelProbability: eligible ? input.modelProbability ?? null : null,
      evPercent: eligible ? input.evPercent ?? null : null,
      researchScore: input.researchScore ?? null,
      tierScore: input.tierDecision?.tierScore ?? null,
    },
    season: {
      phase: input.seasonPhase ?? null,
      certainty: input.seasonPhaseCertainty ?? (input.seasonPhase == null ? 'MISSING' : 'VERIFIED'),
      reason: input.seasonPhaseReason ?? null,
    },
    researchEvidence,
    missing,
  };
}

export function buildPickPresentation(input: PickPresentationInputSet): PickPresentation {
  const sourcePicks = input.picks.filter((pick) => isAllowedNBAAmericanOdds(pick.americanOdds)
    && (input.includePasses || pick.tierDecision?.pickTier !== 'PASS'));
  const byId = new Map(sourcePicks.map((pick) => [pick.candidateId, pick]));
  const upstreamOrder = input.upstreamRankings?.[input.requestedSort];
  const orderedPicks = upstreamOrder == null
    ? sourcePicks
    : [
      ...upstreamOrder.flatMap((candidateId) => {
        const pick = byId.get(candidateId);
        if (!pick) return [];
        byId.delete(candidateId);
        return [pick];
      }),
      ...sourcePicks.filter((pick) => byId.has(pick.candidateId)),
    ];
  const picks = orderedPicks.map(presentPick);
  const hasPricedRecommendation = picks.some((pick) => isNBAPublicationEligible(pick.publicationEligibility)
    && ['RECOMMENDED', 'LEAN'].includes(pick.disposition) && pick.pricing.state === 'PRICED'
    && pick.tierDecision != null
    && ['NUKE', 'ELITE', 'SHARP', 'EDGE', 'LEAN'].includes(pick.tierDecision.pickTier)
    && pick.researchEvidence.length > 0);
  const hasResearchOnly = picks.some((pick) => pick.disposition === 'RESEARCH_ONLY');

  return {
    schemaVersion: PICK_PRESENTATION_SCHEMA_VERSION,
    outcome: hasPricedRecommendation ? 'PICKS_AVAILABLE' : hasResearchOnly ? 'RESEARCH_ONLY' : 'NO_QUALIFIED_PICKS',
    requestedSort: input.requestedSort,
    sortStatus: upstreamOrder == null ? 'SOURCE_ORDER' : 'UPSTREAM_ORDER',
    picks,
  };
}