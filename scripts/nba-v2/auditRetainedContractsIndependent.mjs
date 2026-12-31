import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { discoverHistoricalArtifacts } from '../../lib/nba/prediction/v2/historicalArtifactAudit.ts';
import { evaluateLocalHistoricalFile } from '../../lib/nba/prediction/v2/historicalValidationFiles.ts';
import { inspectSnapshotCutoff } from './snapshotCutoff.mjs';

const root = realpathSync(process.cwd());
const args = process.argv.slice(2);
assert.equal(args.length, 2, 'Usage: node scripts/nba-v2/auditRetainedContractsIndependent.mjs --output <new-relative-directory>');
assert.equal(args[0], '--output');
const output = args[1];
const destination = resolve(root, output);
assert.ok(!isAbsolute(output) && !relative(root, destination).startsWith('..'));
assert.ok(!relative(root, realpathSync(resolve(destination, '..'))).startsWith('..'));
assert.ok(!existsSync(destination), 'Output must be new');
globalThis.fetch = async () => { throw new Error('NETWORK_FORBIDDEN'); };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const read = path => readFileSync(resolve(root, path));
const criteriaPath = 'reports/nba-v2/publication-criteria.json';
const holdoutPath = 'reports/nba-v2/holdout-freeze.json';
const prospectivePath = 'reports/nba-v2/prospective-freeze-v1.json';
const criteria = JSON.parse(read(criteriaPath));
const holdout = JSON.parse(read(holdoutPath));
const prospective = JSON.parse(read(prospectivePath));
const protectedPaths = [...new Set([criteriaPath, holdoutPath, prospectivePath,
  ...Object.keys(holdout.files), prospective.predictionLogic.file,
  prospective.diagnosticLogic.file, prospective.validationConstants.file,
  'scripts/nba-v2/snapshotCutoff.mjs', 'scripts/nba-v2/priceBacktest.mjs'])];
const before = Object.fromEntries(protectedPaths.map(path => [path, digest(read(path))]));
const discovery = discoverHistoricalArtifacts(root,
  ['data/nba-v2', 'data/nba-v2_1', 'data/nba-v3', 'reports/nba-v2', 'reports/nba-v2_1', '.cache']);
const rawPaths = discovery.files.filter(path => /\/historical\/(2024|2025|2026)\/espn-[^/]+\.json$/.test(path));
const inventory = discovery.files.map(path => ({ path, bytes: statSync(resolve(root, path)).size,
  contentAccess: rawPaths.includes(path) ? 'RAW_SPORTSBOOK_PRICE_SNAPSHOT'
    : /\/historical\/(2024|2025|2026)\/ledger\.json$/.test(path) ? 'REQUEST_LEDGER'
      : 'DEFERRED_METADATA_ONLY_NO_OUTCOME_ACCESS' }));
const ledgers = new Map();
const artifacts = [];
const uniquePairs = new Set();
const years = Object.fromEntries(['2024', '2025', '2026'].map(year => [year,
  { snapshots: 0, sameBookTwoSidedPairs: 0, validPricePairs: 0, pre60Pairs: 0 }]));
let sameBookTwoSidedPairs = 0;
let validPricePairs = 0;
let pre60Pairs = 0;
let wholeSnapshotCutoffAccepted = 0;
const validPrice = price => typeof price === 'number' && Number.isFinite(price) && Math.abs(price) >= 100;
for (const path of rawPaths) {
  const directory = path.slice(0, path.lastIndexOf('/'));
  const ledgerPath = `${directory}/ledger.json`;
  if (!ledgers.has(directory)) {
    const bytes = discovery.files.includes(ledgerPath) ? read(ledgerPath) : null;
    const ledger = bytes ? JSON.parse(bytes) : null;
    ledgers.set(directory, { path: ledgerPath, sha256: bytes ? digest(bytes) : null, requests: ledger?.requests ?? [] });
  }
  const bytes = read(path);
  const snapshot = JSON.parse(bytes);
  const event = snapshot.data;
  assert.ok(event && Array.isArray(event.bookmakers) && typeof snapshot.timestamp === 'string', `Unexpected raw schema: ${path}`);
  const year = String(new Date(event.commence_time).getUTCFullYear());
  assert.ok(year in years, `Out-of-scope calendar year: ${path}`);
  years[year].snapshots += 1;
  const ledger = ledgers.get(directory);
  const requests = ledger.requests.filter(request => request.status === 200
    && request.path === `/events/${event.id}/odds`);
  const request = requests.length === 1 ? requests[0] : null;
  const cutoff = inspectSnapshotCutoff(snapshot, ['player_points', 'player_rebounds', 'player_assists'], request?.date);
  if (cutoff.valid) wholeSnapshotCutoffAccepted += 1;
  const counts = { sameBookTwoSidedPairs: 0, validPricePairs: 0, pre60Pairs: 0 };
  for (const book of event.bookmakers) for (const market of book.markets ?? []) {
    if (!['player_points', 'player_rebounds', 'player_assists'].includes(market.key)) continue;
    const groups = new Map();
    for (const quote of market.outcomes ?? []) {
      const key = JSON.stringify([quote.description, quote.point]);
      groups.set(key, [...(groups.get(key) ?? []), quote]);
    }
    for (const quotes of groups.values()) {
      const over = quotes.filter(quote => quote.name === 'Over');
      const under = quotes.filter(quote => quote.name === 'Under');
      if (over.length !== 1 || under.length !== 1 || quotes.length !== 2) continue;
      sameBookTwoSidedPairs += 1;
      counts.sameBookTwoSidedPairs += 1;
      years[year].sameBookTwoSidedPairs += 1;
      const quote = over[0];
      if (!book.key || typeof quote.description !== 'string' || !quote.description.trim()
        || !Number.isFinite(quote.point) || quote.point < 0 || !Number.isInteger(quote.point * 2)
        || !validPrice(quote.price) || !validPrice(under[0].price)) continue;
      validPricePairs += 1;
      counts.validPricePairs += 1;
      years[year].validPricePairs += 1;
      const updated = Date.parse(market.last_update);
      if (![updated, cutoff.snapshotAt, cutoff.requestedAt, cutoff.cutoffAt].every(Number.isFinite)
        || !(updated <= cutoff.snapshotAt && cutoff.snapshotAt <= cutoff.requestedAt
          && cutoff.requestedAt <= cutoff.cutoffAt)) continue;
      pre60Pairs += 1;
      counts.pre60Pairs += 1;
      years[year].pre60Pairs += 1;
      uniquePairs.add(JSON.stringify([event.id, book.key, market.key, quote.description, quote.point, snapshot.timestamp]));
    }
  }
  artifacts.push({ path, sha256: digest(bytes), calendarYear: year, providerEventId: event.id,
    providerTipoff: event.commence_time, snapshotAt: snapshot.timestamp,
    ledger: { path: ledger.path, sha256: ledger.sha256, matchingRequests: requests.length,
      requestedHistoricalAt: request?.date ?? null, actualRetrievalAt: request?.at ?? null },
    wholeSnapshotCutoff: cutoff, counts });
}
mkdirSync(destination);
const save = (name, value) => writeFileSync(resolve(destination, name), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
save('normalized.json', { registration: null, contracts: [], predictions: [], outcomes: [] });
const evaluation = evaluateLocalHistoricalFile(`${output}/normalized.json`, root);
assert.equal(evaluation.status, 'BLOCKED');
assert.equal(evaluation.metrics, null);
assert.equal(evaluation.publishable, false);
assert.ok(evaluation.failures.some(failure => failure.code === 'MISSING_OR_INVALID_INPUT'));
for (const path of protectedPaths) assert.equal(digest(read(path)), before[path], `Protected bytes changed: ${path}`);
assert.equal(criteria.publicationCriteria.minimumQualifyingBets, 1000);
const report = {
  executedAt: new Date().toISOString(), command: `node scripts/nba-v2/auditRetainedContractsIndependent.mjs --output ${output}`,
  offline: true, networkCalls: 0, sourceFees: 0, outcomeFilesOpened: 0,
  scope: 'Metadata discovery across retained data/reports/cache; content restricted to historical/2024-2026/espn-*.json prices, their ledgers, and frozen policy/source files. Other datasets deferred before outcome access.',
  calendarYears: years, historicalSnapshots: rawPaths.length, wholeSnapshotCutoffAccepted,
  sameBookTwoSidedPairs, validPricePairs, pre60Pairs, uniquePre60Pairs: uniquePairs.size,
  admittedN: 0, minimumQualifyingBets: criteria.publicationCriteria.minimumQualifyingBets,
  untouchedStatus: 'NOT_ESTABLISHED', eligibleBundles: 0,
  eligibleBundlesScope: 'Parsed raw historical snapshots only; metadata-only datasets are not declared absent or admissible.',
  blockers: ['RAW_PRICES_ARE_NOT_COMPLETE_CONTRACT_BUNDLES', 'AUTHORITATIVE_GAME_PLAYER_IDENTITY_NOT_ESTABLISHED',
    'BOOK_PERIOD_OVERTIME_AND_SETTLEMENT_RULE_RECEIPTS_MISSING', 'CONTEMPORANEOUS_PREDICTIONS_AND_FEATURE_AVAILABILITY_NOT_ESTABLISHED',
    'UNTOUCHED_REGISTERED_COHORT_NOT_ESTABLISHED', 'SETTLEMENT_NOT_ACCESSED_OR_INFERRED'],
  timingLimit: 'Pre60 is relative to provider commence_time, not independently verified authoritative tipoff. Request date is a retrospective query parameter; actual retrieval is separate. Neither backdates a prediction.',
  settlementDefect: { preserved: true, used: false,
    description: 'Frozen priceBacktest and policy conflate under-five-minute participation with void/DNP. Do not use this rule: settlement needs retained book-specific action, overtime, push and void rules plus exact final target evidence.' },
  leakageChecks: { regeneratedPredictions: false, targetOutcomesRead: false, modelExecuted: false,
    requiredBeforeAdmission: ['Frozen externally registered cohort before outcome access', 'Actual pregame prediction receipt',
      'Feature availability before prediction; target game excluded regardless of nominal date', 'Selection before settlement access'] },
  thresholds: criteria.publicationCriteria, selectionRule: criteria.selectionRule,
  protectedHashes: before, protectedBytesUnchanged: true,
  freezeComparison: Object.fromEntries(Object.entries(holdout.files).map(([path, hash]) => [path, { expected: hash, actual: before[path], matches: hash === before[path] }])),
  prospectiveHoldoutWarning: prospective.holdout,
  nextLegitimateStep: 'Externally timestamp a new future window (or independently certified unaccessed historical window) with exact universe, model/policy hashes, unchanged thresholds and book-specific settlement protocol before anyone accesses its outcomes. Use already entitled retained/free quotes and save actual pregame prediction/feature receipts; do not purchase sources or reconstruct old generation times. A local draft alone does not establish preregistration.',
  evaluation, publishable: false, independentReviewRequired: true,
};
save('inventory.json', { artifacts: inventory, unavailable: discovery.unavailable });
save('snapshot-integrity.json', artifacts);
save('evaluation.json', evaluation);
save('report.json', report);
console.log(JSON.stringify({ output, ...report }, null, 2));
process.exitCode = 1;