import type { NBAResearchPresentation } from './gameLines/presentationBridge';

export function previewQuoteOnlyPresentation(presentation: NBAResearchPresentation): NBAResearchPresentation {
  const picks = presentation.picks.filter(pick => pick.candidateId.startsWith('research26.')).map(pick => ({
    ...pick, disposition: 'RESEARCH_ONLY' as const, tierDecision: null,
    metrics: { ...pick.metrics, trueProbability: null, modelProbability: null, evPercent: null, tierScore: null },
    provisionalModel: undefined, researchEstimates: undefined,
    publicationEligibility: pick.publicationEligibility ? { ...pick.publicationEligibility, publishable: false,
      probabilityValidated: false, evValidated: false } : undefined,
  }));
  return { ...presentation, picks, researchedCandidates: picks, recommendations: [], recommendedCandidateIds: [], researchRankings: [] };
}