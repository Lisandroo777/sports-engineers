import type { PickPresentation, PresentationSort } from './presentation';
import type { SavedNBAResearchPage } from '../../components/researchRecovery';
import type { AgentTurnResult } from '../ai/agent/runner';

type HistoricalPresentation = PickPresentation & { researchRankings: []; recommendations: []; recommendedCandidateIds: [] };

export interface HistoricalNBAEvidenceSummary {
  historyEligiblePlayers: number;
  eightGameCoveragePlayers: number;
  confirmedAvailablePlayers: number;
  modelEvidenceReadyPlayers: number;
}

export const HISTORICAL_NBA_SORTS: PresentationSort[] = ['BEST', 'MOST_LIKELY', 'BEST_VALUE'];

export interface HistoricalNBAExecution {
  schemaVersion: 'deepside-nba-historical-execution/1';
  runId: string;
  capturedAt: string;
  observedAt: string;
  date: string;
  rawResponseSHA256: string;
  checkpointSHA256: string;
  evidenceSummary?: HistoricalNBAEvidenceSummary;
  modes: Record<PresentationSort, SavedNBAResearchPage & { nbaPresentation: HistoricalPresentation }>;
  modelRequirements: string[];
  valueRequirements: string[];
}

export interface StructuredNBAExecution {
  runId: string;
  capturedAt: string;
  observedAt: string;
  date: string;
  rawResponseSHA256: string;
  checkpointSHA256: string;
  evidenceSummary?: HistoricalNBAEvidenceSummary;
  results: Record<PresentationSort, { nbaPresentation: NonNullable<AgentTurnResult['nbaPresentation']> }>;
}

export function buildHistoricalNBAExecution(input: StructuredNBAExecution): HistoricalNBAExecution {
  if (!/^[a-z0-9][a-z0-9-]{1,100}$/.test(input.runId) || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)
    || !Number.isFinite(Date.parse(input.capturedAt)) || !Number.isFinite(Date.parse(input.observedAt))
    || Date.parse(input.observedAt) > Date.parse(input.capturedAt)
    || !/^[a-f0-9]{64}$/.test(input.rawResponseSHA256) || !/^[a-f0-9]{64}$/.test(input.checkpointSHA256)) {
    throw new Error('HISTORICAL_NBA_EXECUTION_INVALID');
  }
  const modes = {} as HistoricalNBAExecution['modes'];
  for (const sort of HISTORICAL_NBA_SORTS) {
    const presentation = input.results[sort]?.nbaPresentation;
    if (presentation?.schemaVersion !== 'deepside-nba-pick-presentation/1' || presentation.requestedSort !== sort
      || !Array.isArray(presentation.picks) || !Array.isArray(presentation.researchRankings)
      || presentation.picks.length > 40) throw new Error('HISTORICAL_NBA_PRESENTATION_INVALID');
    const retainedIds = new Set(presentation.researchRankings.map(row => row.candidateId));
    const selected = presentation.picks.filter(pick => retainedIds.has(pick.candidateId));
    if (new Set(selected.map(pick => pick.candidateId)).size !== selected.length) throw new Error('HISTORICAL_NBA_DUPLICATE_CARD');
    const picks = selected.map(pick => ({
      candidateId: pick.candidateId, subject: structuredClone(pick.subject), matchup: structuredClone(pick.matchup),
      disposition: 'RESEARCH_ONLY' as const, tierDecision: null,
      pricing: { ...pick.pricing, quoteStatus: 'EXPIRED' },
      metrics: { trueProbability: null, modelProbability: null, evPercent: null, researchScore: null, tierScore: null },
      season: structuredClone(pick.season), researchEvidence: structuredClone(pick.researchEvidence),
      missing: [...new Set([...pick.missing, ...(pick.provisionalModel?.probabilityBlockedReasons ?? []),
        'Historical execution result. Saved prices are expired and are not live sportsbook offers.'])],
    }));
    modes[sort] = { mode: 'SAVED_SNAPSHOT', snapshotAt: input.capturedAt, priceStatus: 'EXPIRED',
      researchSessionId: input.runId, date: input.date, page: 1, pageSize: 40, exactTotal: picks.length, hasMore: false,
      sort, lowThreshold: false, straightOnly: false,
      nbaPresentation: { schemaVersion: presentation.schemaVersion, outcome: 'RESEARCH_ONLY', requestedSort: sort,
        sortStatus: 'SOURCE_ORDER', picks, researchRankings: [], recommendations: [], recommendedCandidateIds: [] } };
  }
  return { schemaVersion: 'deepside-nba-historical-execution/1', runId: input.runId, capturedAt: input.capturedAt,
    observedAt: input.observedAt, date: input.date, rawResponseSHA256: input.rawResponseSHA256,
    checkpointSHA256: input.checkpointSHA256, evidenceSummary: input.evidenceSummary ? { ...input.evidenceSummary } : undefined, modes,
    modelRequirements: [
      'Explicit current game-specific AVAILABLE evidence; report omission is not clearance.',
      'At least eight usable current-season games for the exact player, phase and market.',
      'Current sourced role and opponent context, verified target identity, and stable original-input V1 replay.',
      'An authorized fresh sportsbook quote at evaluation, no older than five minutes and before tipoff.',
    ],
    valueRequirements: [
      'All MOST LIKELY evidence requirements.',
      'A matching opposite-side quote from the same sportsbook, market, line and timestamp, with finite push-aware EV.',
      'Independent model validation and publication approval remain required for validated betting recommendations.',
    ] };
}

export function isHistoricalNBAExecution(value: unknown): value is HistoricalNBAExecution {
  if (!value || typeof value !== 'object') return false;
  const record = value as HistoricalNBAExecution;
  return record.schemaVersion === 'deepside-nba-historical-execution/1'
    && typeof record.runId === 'string' && /^[a-z0-9][a-z0-9-]{1,100}$/.test(record.runId)
    && Number.isFinite(Date.parse(record.capturedAt)) && Number.isFinite(Date.parse(record.observedAt))
    && Array.isArray(record.modelRequirements) && record.modelRequirements.every(reason => typeof reason === 'string')
    && Array.isArray(record.valueRequirements) && record.valueRequirements.every(reason => typeof reason === 'string')
    && (record.evidenceSummary == null || ['historyEligiblePlayers', 'eightGameCoveragePlayers', 'confirmedAvailablePlayers', 'modelEvidenceReadyPlayers']
      .every(key => { const count = record.evidenceSummary![key as keyof HistoricalNBAEvidenceSummary];
        return Number.isSafeInteger(count) && count >= 0; }))
    && HISTORICAL_NBA_SORTS.every(sort => {
      const page = record.modes?.[sort];
      const presentation = page?.nbaPresentation;
      return page?.mode === 'SAVED_SNAPSHOT' && page.priceStatus === 'EXPIRED' && page.snapshotAt === record.capturedAt
        && page.researchSessionId === record.runId && page.date === record.date
        && presentation?.schemaVersion === 'deepside-nba-pick-presentation/1' && presentation.requestedSort === sort
        && Array.isArray(presentation.picks) && presentation.picks.length <= 40 && presentation.picks.length === page.exactTotal
        && presentation.recommendations?.length === 0 && presentation.researchRankings?.length === 0
        && presentation.picks.every(pick => pick.pricing?.quoteStatus === 'EXPIRED' && pick.disposition === 'RESEARCH_ONLY'
          && pick.provisionalModel == null && pick.researchEstimates == null && pick.tierDecision == null
          && pick.metrics?.modelProbability == null && pick.metrics?.trueProbability == null && pick.metrics?.evPercent == null);
    });
}