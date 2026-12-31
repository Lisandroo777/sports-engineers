import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from '../verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const paths = {
  inventory: 'scripts/nba-v2/audit-output-2026-11-02-v1/inventory.json',
  evaluation: 'scripts/nba-v2/audit-output-2026-11-02-v1/evaluation.json',
  calibration: 'reports/nba-v2/validation.json',
  window: 'reports/nba-v2/model-review-2026-11-02/prospective-window-draft.json',
  injury: '.local-nba-injury-audit/929b4e73-72b7-441d-b52d-e094417b42fa/receipt.json',
  history: 'reports/nba-v2/current-history-audit-2026-11-02/audit.json',
  freeze: 'reports/nba-v2/prospective-freeze-v1.json',
  criteria: 'reports/nba-v2/publication-criteria.json',
};
const evidence = {};
const artifacts = [];
for (const [name, path] of Object.entries(paths)) {
  const bytes = await readFile(`${root}${path}`);
  evidence[name] = JSON.parse(bytes);
  artifacts.push({ name, path, sha256: createHash('sha256').update(bytes).digest('hex') });
}
const frozen = [evidence.freeze.predictionLogic, evidence.freeze.diagnosticLogic, evidence.freeze.validationConstants, evidence.freeze.publicationCriteria];
for (const entry of frozen) assert.equal(createHash('sha256').update(await readFile(`${root}${entry.file}`)).digest('hex'), entry.sha256);
assert.equal(evidence.evaluation.publishable, false);
assert.equal(evidence.injury.productionWrites, 0);
installLocalTypeScriptLoader();
const { reviewNBAEvidence } = await import('../../lib/nba/prospectiveLedger/publicationReview.ts');
const review = reviewNBAEvidence({ metrics: null, exactProvenanceVerified: false, untouchedWindowAttested: false,
  frozenHashesMatch: true, evaluationPolicyParityReviewed: false });
const report = {
  schemaVersion: 'nba-model-review-package/1', generatedAt: new Date().toISOString(), artifacts,
  modelVersion: evidence.freeze.modelVersion, review,
  historicalAudit: { ...evidence.inventory.summary, status: evidence.evaluation.status,
    admissionStatus: evidence.evaluation.normalizationAudit.admissionStatus, metrics: evidence.evaluation.metrics,
    explanation: 'No eligible real pregame prediction bundle was established. Missing timestamps and provenance were not inferred.' },
  calibration: { source: paths.calibration, ...evidence.calibration.metrics,
    referenceLine: evidence.calibration.referenceLine, gateSample: evidence.calibration.gateSample,
    upperConfidenceBins: evidence.calibration.calibrationBins.filter(bin => ['70-80%', '80-90%', '90-100%'].includes(bin.bin)),
    limitations: ['Already-accessed 2025-26 evidence is not an untouched prospective holdout.',
      'Reference-line probability calibration does not establish real-price EV or high-confidence wagering.',
      'No real-contract EV, ROI or uncertainty result can be reported from inadmissible records.'] },
  publicationPolicy: evidence.criteria.publicationCriteria,
  prospectiveWindow: evidence.window,
  prospectiveCaptureConstraints: ['No capture before the independently registered startsAt or at/after endsAt.',
    'Exclude games whose T-60 cutoff precedes startsAt. Prediction receipts must show their actual creation time.',
    'The proposed window remains unattested and disabled until independently registered before access.'],
  availability: { receipt: paths.injury, status: evidence.injury.mode, observedAt: evidence.injury.observedAt,
    reportPublishedAt: evidence.injury.publishedAt, reportFetchedAt: evidence.injury.fetchedAt,
    verifiedClearance: false, unresolved: evidence.injury.unresolved, productionWrites: 0 },
  currentHistory: { players: evidence.history.players, auditedMarkets: evidence.history.marketRows,
    sufficientRows: evidence.history.qualifiedHistoryRows, minimumGames: evidence.history.minimumGames },
  authorization: { publishable: false, independentlyReviewed: false, modelAuthorizationGranted: false,
    collectionEnabled: false, newPaidRequestsAuthorized: 0, remainingResearchCredits: 58,
    deploymentApproved: false, productionWrites: 0 },
  earliestAvailability: { guaranteedDate: null,
    condition: 'After an independently preregistered untouched window produces at least 1,000 qualifying settled bets and passes every original policy gate, independent authorization, current availability verification, fresh approved prices, and approved deployment.',
    windowEndIsNotApprovalDate: true,
    noGuarantee: 'A 30-day draft or remaining 58 credits does not guarantee sample sufficiency or passing performance.' },
};
const directory = `${root}reports/nba-v2/model-review-2026-11-02`;
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/review-package.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: review.status, eligibleContracts: report.historicalAudit.eligibleContracts,
  evMetrics: report.historicalAudit.metrics, authorizationGranted: false, newPaidRequests: 0,
  artifact: 'reports/nba-v2/model-review-2026-11-02/review-package.json' }, null, 2));