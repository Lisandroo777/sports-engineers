# Saved Historical Artifact Audit

Run from the current workspace, using Node with native TypeScript stripping:

```sh
node scripts/nba-v2/auditHistoricalArtifacts.mjs --output scripts/nba-v2/audit-output
node scripts/nba-v2/auditHistoricalArtifacts.mjs --output scripts/nba-v2/audit-review data/nba-v2/historical
npx vitest run lib/nba/prediction/v2/historicalArtifactAudit.test.ts
```

Choose a fresh output directory for each run. Its parent must already exist.
The command never fetches data, reads credentials, accesses remote storage,
regenerates predictions, or edits source artifacts. It does not import provider
clients or the model. Symbolic links are not traversed during discovery, and
explicit inputs and evidence references must resolve within the workspace.

Outputs:

- `inventory.json`: SHA-256 of every source file, artifact kinds, file-level
  missing-reason counts, original report counts, and unavailable directories.
- `review-rows.ndjson`: retained snapshot quote pairs and retrospective candidate
  rows, with original source path/hash, JSON pointer, and missing evidence reasons.
- `normalized.json`: only complete, admissible evaluator bundles. When none are
  eligible, registration is null and all row arrays are empty, intentionally.
- `evaluation.json`: the unmodified `evaluateLocalHistoricalFile` result on the
  emitted normalized file. No eligible data means `BLOCKED`, null metrics, and
  no fabricated registration or backtest performance. A separate
  `normalizationAudit` field includes the admission reasons and inventory paths.

Exit code 1 means blocked or insufficient evidence, not a failed artifact write.
Exit code 2 means an invalid invocation or filesystem failure.

## Admission Boundary

Raw snapshots retain bookmaker, line, side prices, provider timestamps, and
provider identity. They do not prove player identity, bookmaker settlement rules,
an original pregame request receipt, a frozen model registration, contemporaneous
prediction generation, feature availability, or exact settlement. Those gaps are
reported, never filled from filesystem times or reconstructed predictions.

Retrospective candidate caches retain `pOver` and `outcomeOver` but are not
pregame prediction receipts. A binary outcome is not an exact settled stat value.
Aggregate calibration and price reports are not row-level evidence. ESPN game
logs are not original feature-availability or bookmaker-settlement receipts.

Historical snapshots and saved live price receipts are classified separately.
Snapshot/market timestamps, unsupported markets, malformed prices, and missing
or ambiguous quote sides receive additional independent row-level reasons.

Complete explicit bundles use the contract in `OFFLINE_EVALUATION.md`. They must
pass the existing evaluator's chronology, identity, pricing, feature, outcome,
and source-hash checks. Predictions and settlements must also match records in
their declared retained JSON source, including original times and probabilities.
No field aliases or implied defaults are used for that admission path. Compatible
bundles are merged without selecting on returns; conflicting registrations block
normalization. The merged dataset is evaluated again, catching cross-file
duplicates and inconsistencies.

Even exact retained records and matching hashes cannot prove a historical file
was not fabricated. Authenticity, semantic mappings, and untouched-holdout claims
require independent review. Offline checks never authorize publication.