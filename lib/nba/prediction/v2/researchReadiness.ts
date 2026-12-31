import { NBA_V2_VALIDATION } from './validation';

export const NBA_V2_RESEARCH_READINESS = Object.freeze({
  ...NBA_V2_VALIDATION,
  independentReviewRequired: true,
  historicalEvidenceEvaluator: 'scripts/nba-v2/evaluateHistoricalOffline.mjs',
  reasons: Object.freeze([
    NBA_V2_VALIDATION.reasons[0],
    'NBA V2 EV is not validated: saved historical prices require audited exact-contract outcomes, frozen pregame predictions, feature-availability provenance, and out-of-sample evaluation. V2 cannot publish picks without independent review and authorization.',
    'The saved calibration report uses reference lines, not sportsbook contracts. Its 70-80% bin contains only 13 cases and no cases exceed 80%; aggregate calibration does not validate high-confidence wagers.',
  ]),
});