import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { register } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

register('./nba-v1-forward-loader.mjs', import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(root, 'reports/nba-v1/independent-review-2026-11-02');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const { forwardSourceClosure } = await import('../lib/nba/prediction/v1ForwardStore.ts');
const { readState } = await import('./nba-v1-watchlist-history.mjs');
const statePath = 'reports/nba-v2/nba-v1-watchlist/revision-0001-16e429824e64563c1ec7c8c0b806aa5294606da5be46bbbb05167a6de475977d.json';
const state = await readState(resolve(root, statePath));
assert.equal(state.payload.watch.length, 44);
assert.equal(state.payload.pendingGames.length, 7);
assert.equal(state.payload.processedGames.length, 0);
const policyPath = 'reports/nba-v1/acceptance-criteria-proposal-2026-11-02.json';
const policyBytes = await readFile(resolve(root, policyPath));
const policy = JSON.parse(policyBytes);
assert.equal(policy.approved, false);
assert.equal(policy.publishable, false);
assert.equal(policy.scope.eightGameMinimum, 8);
const closure = forwardSourceClosure();
const preparedAt = new Date().toISOString();
const start = '2026-11-04T00:00:00.000Z';
const end = '2026-12-19T00:00:00.000Z';
assert.ok(Date.parse(preparedAt) < Date.parse(start), 'Proposed start is no longer future; prepare a new review revision, never backdate.');
await mkdir(directory, { recursive: false });
const files = [];
for (const source of closure) {
  const path = `sources/${source.path}.source`;
  await mkdir(dirname(resolve(directory, path)), { recursive: true });
  await writeFile(resolve(directory, path), source.bytes, { flag: 'wx' });
  files.push({ path: source.path, sha256: source.sha256, snapshot: path });
}
await writeFile(resolve(directory, 'acceptance-proposal.json'), policyBytes, { flag: 'wx' });
const packageBytes = await readFile(resolve(root, 'package.json'));
const lockBytes = await readFile(resolve(root, 'package-lock.json'));
await writeFile(resolve(directory, 'package.json.source'), packageBytes, { flag: 'wx' });
await writeFile(resolve(directory, 'package-lock.json.source'), lockBytes, { flag: 'wx' });
const model = { schemaVersion: 'nba-v1-review-source-baseline/1', status: 'REVIEW_BASELINE_NOT_REGISTERED',
  preparedAt, modelVersion: 'NBA_MODEL_V1', files, sourceListSHA256: hash(JSON.stringify(files)),
  runtime: { node: process.versions.node },
  package: { sha256: hash(packageBytes), snapshot: 'package.json.source' },
  lockfile: { sha256: hash(lockBytes), snapshot: 'package-lock.json.source' },
  scope: policy.scope,
  calibration: 'No independently approved V1 calibrator is attached. Source baseline pins existing probability logic only.',
  limitations: ['Source hashes establish exact retained bytes, not independent review or model accuracy.',
    'External dependency bytes and OS/runtime custody require reviewer verification.',
    'Any model, calibrator, recorder, policy or runtime drift requires a new reviewed baseline before formal captures.'],
  approved: false, registrationActive: false, publishable: false };
const window = { schemaVersion: 'nba-v1-review-window-proposal/1', status: 'PROPOSED_NOT_REGISTERED_NOT_ACTIVATED',
  preparedAt, proposedCaptureStart: start, proposedCaptureEndExclusive: end,
  independentSignatureDeadline: 'Before capture start and before any holdout access; replace future dates if not signed in time.',
  captureCutoffMinutesBeforeTipoff: 60,
  schedule: 'Only NBA 2026-27 regular-season future games in the independently agreed scope; no game IDs or future availability invented.',
  populationDecision: 'Reviewer must choose all eligible players or an explicitly watchlist-limited population. The 44-player operational priority does not justify generalizing results to all NBA players.',
  captureConstraints: ['No captures before start or at/after end; exclude games whose T-60 cutoff precedes start.',
    'Retain complete scheduled, sourced, scored, excluded, selected and settled flow, including missing data.',
    'No prediction backfill, holdout tuning, outcome-driven extension or repeated passing-threshold checks.'],
  analysis: 'One terminal analysis after all included outcomes are resolved under the signed settlement policy. If required sample or uncertainty gates fail, report insufficient/failed; do not extend retroactively.',
  sampleAdequacy: 'Forty-five calendar days is a proposed collection interval, not a guarantee of thirty qualifying slates or any required sample. Reviewer must justify duration, scope and power before signing.',
  untouchedStatus: 'UNATTESTED', approved: false, collectionEnabled: false, paidRequestsAuthorized: 0,
  implementationParity: 'Current local recorder has windowStart but no approved end/cutoff policy, and the diagnostic evaluator does not implement all draft gates. Enforce signed design and admission rules before any formal holdout collection.' };
const decisions = { schemaVersion: 'nba-v1-reviewer-decision/1', status: 'UNSIGNED', reviewer: null,
  qualificationsAndIndependence: null, reviewedAt: null, approvedSourceListSHA256: null,
  approvedPolicySHA256: null, approvedWindow: null,
  requiredDecisions: [
    'Approve/replace sample floors with power and effective-independence justification; these are proposals, not V2 requirements.',
    'Approve exact model/dependency/calibrator source baseline and runtime custody.',
    'Choose population, permitted sources, untouched capture/settlement window, T-60 cutoff and terminal analysis.',
    'Set sparse-bin support/confidence ranges, log-loss treatment, coverage and missingness thresholds.',
    'Approve probability/EV, no-vig comparison, bootstrap and stability/concentration rules.',
    'Approve exact sportsbook overtime/action/void/push settlement rules and correction procedure.',
    'Verify complete-policy evaluator and audited-record admission/export before formal evaluation.',
    'After results, issue a separate model/market publication recommendation; no collection signoff self-authorizes publication.'
  ],
  outstandingImplementation: ['Signed window-end and pregame cutoff enforcement in the local capture workflow.',
    'Complete signed-policy performance evaluator, not the existing diagnostic-only evaluator.',
    'Accountable audited-record admission/export with source semantics and timestamp verification.'],
  modelApprovalGranted: false, publicationAuthorized: false, paidCollectionAuthorized: false };
for (const [name, value] of [['model-scope.json', model], ['evaluation-window.json', window], ['reviewer-decision.json', decisions]]) {
  await writeFile(resolve(directory, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
}
const evidence = [];
for (const path of ['acceptance-proposal.json', 'model-scope.json', 'evaluation-window.json', 'reviewer-decision.json']) {
  evidence.push({ path, sha256: hash(await readFile(resolve(directory, path))) });
}
const manifest = { schemaVersion: 'nba-v1-independent-review-package/1', preparedAt,
  status: 'READY_FOR_REVIEW_NOT_APPROVED', evidence, modelSources: files.length,
  watchlist: { path: statePath, sha256: state.sha256, players: 44, pendingGames: 7, stateChanged: false },
  originalAcceptanceProposal: { path: policyPath, sha256: hash(policyBytes), changed: false },
  paidRequests: 0, realPredictionsCreated: 0, modelApproved: false, collectionEnabled: false,
  limitations: ['Review source freeze only; no operational recorder freeze or formal registration was activated.',
    'No external reviewer has signed; window is not attested untouched.',
    'Only local saved evidence was read. No full audit, schedule update or odds request was performed.'] };
await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
for (const file of files) assert.equal(hash(await readFile(resolve(directory, file.snapshot))), file.sha256);
console.log(JSON.stringify({ status: manifest.status, directory, sourceFiles: files.length,
  sourceListSHA256: model.sourceListSHA256, proposedStart: start, proposedEndExclusive: end,
  watchlistUnchanged: true, modelApproved: false, networkRequests: 0, paidRequests: 0 }, null, 2));