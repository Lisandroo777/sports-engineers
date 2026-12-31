import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = 'reports/nba-v2/live-readiness-2026-11-02T17-48-19-409Z-00d55c5f-3c60-48bf-bb12-9103bf71e64f';
const sourcePaths = {
  readiness: `${directory}/readiness.json`, proposal: `${directory}/proposal.json`,
  freeEvidence: 'reports/nba-v2/free-evidence-local-2026-11-02-2026-11-02T17-44-18-123Z/audit.json',
  savedResult: 'reports/nba-v2/next-live-research-result-2026-11-01.json',
  priorExecution: 'reports/nba-v2/next-live-execution-2026-11-01.json',
  inventory: 'reports/nba-v2/approved-security-inventory-2026-11-01.json',
};
const inputs = {};
const evidence = [];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
for (const [key, path] of Object.entries(sourcePaths)) {
  const bytes = await readFile(`${root}${path}`);
  inputs[key] = JSON.parse(bytes);
  evidence.push({ path, sha256: hash(bytes) });
}
assert.equal(inputs.priorExecution.creditsSpent, 12);
assert.equal(inputs.priorExecution.paidRequests.length, 2);
assert.equal(inputs.proposal.strictMaximumCredits, 6);
assert.equal(inputs.proposal.approval, false);
assert.equal(inputs.readiness.paidRequests, 0);
const inventoryMismatches = [];
for (const entry of inputs.inventory.files) {
  const actual = hash(await readFile(`${root}${entry.path}`));
  if (actual !== entry.currentSHA256) inventoryMismatches.push({ path: entry.path, approvedSHA256: entry.currentSHA256,
    currentSHA256: actual, status: 'INDEPENDENT_REVIEW_REQUIRED_NOT_APPROVED' });
}
const newExecutionSources = [];
for (const path of ['scripts/run-controlled-nba-research.mjs', 'scripts/run-controlled-nba-research.test.mjs',
  'scripts/nba-live-readiness.mjs', 'scripts/nba-live-readiness-guard.mjs',
  'scripts/check-nba-free-evidence-local.mjs']) {
  newExecutionSources.push({ path, sha256: hash(await readFile(`${root}${path}`)), approval: false });
}
const report = { schemaVersion: 'nba-live-readiness-review/1', createdAt: new Date().toISOString(),
  canonicalWorkspace: root, status: 'CONDITIONALLY_READY_BLOCKED_PENDING_REVIEW_AND_APPROVAL', evidence,
  currentCache: inputs.readiness.counts,
  provider: inputs.readiness.provider, budget: inputs.readiness.budget, ledger: inputs.readiness.ledger,
  proposedScope: { games: inputs.proposal.games, markets: inputs.proposal.markets, regions: inputs.proposal.regions,
    requests: 1, expectedCredits: 6, strictMaximumCredits: 6, remainingIfFullCost: 52,
    actualCost: 'Unknown until response x-requests-last; six is the verified maximum and expected full-market cost.',
    marketAvailability: 'NOT_VERIFIED_CURRENT_NO_PAID_DISCOVERY',
    sportsbooks: 'Actual books returned for us,us2; no explicit bookmaker selector and no promised book coverage.',
    historicalOnlyBooks: inputs.proposal.historicallyObservedBooks,
    expiration: inputs.proposal.expiresAt, planSHA256: evidence.find(entry => entry.path === sourcePaths.proposal).sha256 },
  costAlternatives: { optionalTwoGames: { requests: 2, maximumCredits: 12, remainingIfFullCost: 46,
    preparedOneGameLauncherSupportsThisAlternative: false },
    singleRegionThreeMarkets: { theoreticalCreditsPerGame: 3, compatibleWithCurrentResearchReceiptContract: false,
      reason: 'Existing receipt/preflight/acquisition expects us,us2; do not relabel a single-region receipt.' } },
  candidates: { previouslyGeneratedResearchRows: inputs.savedResult.meta.delivery.researchTotal,
    previouslyDeliveredResearchRows: inputs.savedResult.nbaPresentation.picks.length,
    currentPriceEligibleFromCheckedCaches: 0, currentValidatedPicks: 0,
    histories: { players: inputs.freeEvidence.history.players,
      sufficientV1HistoryRows: inputs.freeEvidence.history.qualifiedHistoryRows },
    availability: inputs.freeEvidence.games,
    limitation: 'Historical research eligibility does not establish current eligibility. Fresh price/evidence recomputation may return zero rows.' },
  expectedResults: ['At most one paid event request; all three requested primary markets only.',
    'Preserved original quote timestamps, actual provider cost and durable research session.',
    'Research-only rankings when quality/evidence gates pass, or exact exclusions if none pass.',
    'No promise of a count, sportsbook, probability, EV, validated pick or publication authorization.'],
  blockers: ['CURRENT_QUOTES_ABSENT_OR_EXPIRED', 'APPROVED_CODE_INVENTORY_REVIEW_REQUIRED',
    'NEW_ONE_GAME_LAUNCHER_REVIEW_REQUIRED', 'EXPLICIT_SIX_CREDIT_SCOPE_APPROVAL_REQUIRED',
    'FRESH_PLAN_CACHE_IDENTITY_BALANCE_AND_LEDGER_RECHECK_REQUIRED', 'LEGITIMATE_OPERATOR_AUTHENTICATION_REQUIRED'],
  inventoryMismatches, newExecutionSources,
  validation: { canonicalTestsPassed: 1142, optInSkipped: 7, scriptSafetyTestsPassed: 31,
    typecheckPassed: true, paidExecutionTested: false, providerAcquisitionEvidence: 'Original approved 12-credit receipt only.' },
  automation: { paidAutomaticRefreshEnabled: false, recurringResearchEnabled: false,
    requirements: ['Stable cache-first canonical service with same-game idempotency, locks and no automatic unknown-cost retries.',
      'Original quote timestamps and per-market freshness retained; response-time expiry and explicit exclusion diagnostics.',
      'Fresh free schedule and identity receipts plus bounded permitted injury/lineup collection and unresolved coverage.',
      'Provider balance and ledger reconciliation before approved acquisition; aggregate authorization distinct from account balance.',
      'Immutable reviewed source inventory with explicit revision review after changes, not automated hash acceptance.',
      'Durable session recovery, saved paging, stale-cache visibility and rate/backoff monitoring.',
      'Separate explicit scheduling, credit caps, operator authority and kill switch approval before paid automatic refresh.'] },
  authorization: { approved: false, paidRequestsExecuted: 0, productionWrites: 0, publishable: false, deploymentApproved: false } };
await writeFile(`${root}${directory}/review-package.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ status: report.status, currentQuotes: report.currentCache.currentReceiptQuotes,
  proposedCredits: 6, inventoryMismatches: inventoryMismatches.map(entry => entry.path), paidRequests: 0,
  artifact: `${directory}/review-package.json` }, null, 2));