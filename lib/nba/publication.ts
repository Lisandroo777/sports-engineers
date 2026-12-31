import { NBA_MODEL_VALIDATION_STATUS, NBA_MODEL_VERSION } from './prediction/version';
import { isAllowedNBAAmericanOdds } from './researchMarkets';

export interface NBAPublicationEligibility {
  modelVersion: string;
  validationStatus: 'VALIDATED' | 'UNVALIDATED';
  publishable: boolean;
  probabilityValidated: boolean;
  evValidated: boolean;
  evidenceRefs: readonly string[];
  reason: string;
}

export const NBA_PUBLICATION_STATUS: Readonly<Record<string, NBAPublicationEligibility>> = {
  [NBA_MODEL_VERSION]: {
    modelVersion: NBA_MODEL_VERSION, validationStatus: NBA_MODEL_VALIDATION_STATUS,
    publishable: false, probabilityValidated: false, evValidated: false, evidenceRefs: [],
    reason: 'NBA_MODEL_V1 is unvalidated; probability calibration is offline-only. Research estimates are not qualified picks.',
  },
  NBA_GAME_LINES_V1: {
    modelVersion: 'NBA_GAME_LINES_V1', validationStatus: 'UNVALIDATED',
    publishable: false, probabilityValidated: false, evValidated: false, evidenceRefs: [],
    reason: 'NBA_GAME_LINES_V1 probabilities and EV are unvalidated. Research estimates are not qualified picks.',
  },
};

export function nbaPublicationEligibility(modelVersion?: string | null): NBAPublicationEligibility {
  const status = modelVersion != null && Object.hasOwn(NBA_PUBLICATION_STATUS, modelVersion)
    ? NBA_PUBLICATION_STATUS[modelVersion] : null;
  return status ? { ...status, evidenceRefs: [...status.evidenceRefs] } : {
    modelVersion: modelVersion ?? 'UNKNOWN', validationStatus: 'UNVALIDATED', publishable: false,
    probabilityValidated: false, evValidated: false, evidenceRefs: [],
    reason: 'No reviewed NBA publication authorization exists for this model. Research only.',
  };
}

export function isNBAPublicationEligible(eligibility?: NBAPublicationEligibility | null): boolean {
  if (!eligibility) return false;
  const authorized = nbaPublicationEligibility(eligibility.modelVersion);
  return [authorized, eligibility].every(status => status.validationStatus === 'VALIDATED'
    && status.publishable === true && status.probabilityValidated === true && status.evValidated === true
    && status.evidenceRefs.length > 0 && status.evidenceRefs.every(ref => ref.trim().length > 0))
    && authorized.evidenceRefs.every(ref => eligibility.evidenceRefs.includes(ref));
}

export function hasNBAPublicationMetrics(input: {
  trueProbability?: number | null; evPercent?: number | null; americanOdds?: number | null;
  tier?: string | null; tierScore?: number | null;
}): boolean {
  return input.trueProbability != null && Number.isFinite(input.trueProbability)
    && input.trueProbability >= 0 && input.trueProbability <= 100
    && input.evPercent != null && Number.isFinite(input.evPercent)
    && (input.tier !== 'NUKE' || input.tierScore === 100
      && input.americanOdds != null && isAllowedNBAAmericanOdds(input.americanOdds));
}