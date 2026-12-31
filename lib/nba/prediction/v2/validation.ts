import { NBA_V2_MODEL_VERSION } from './earlySeason';

// The historical report's aggregate gate is not prospective model validation.
export const NBA_V2_VALIDATION = Object.freeze({
  modelVersion: NBA_V2_MODEL_VERSION,
  report: 'reports/nba-v2/validation.json',
  calibrationPassed: false,
  historicalCalibrationGatePassed: true,
  heldOutPredictions: 4596,
  heldOutExpectedCalibrationError: 0.022877057904118696,
  heldOutBrier: 0.23613760870342346,
  priorOnlyBaselineBrier: 0.24682009650433345,
  leakageViolations: 0,
  evValidated: false,
  publishable: false,
  reasons: Object.freeze([
    'A retrospective held-out-player reference-line analysis passed its aggregate calibration gate (ECE 0.0229, Brier 0.2361 vs 0.2468 prior-only). This is not prospective model calibration or independent publication validation.',
    'NBA V2 EV is not validated: no historical sportsbook prices are available, so V2 cannot publish picks.',
  ]),
});
