# NBA V2 Offline Historical Evaluation

Run from the root containing the saved evidence files, with a Node.js version
supporting native TypeScript stripping (Node 22.18+ or 24+):

```sh
node scripts/nba-v2/evaluateHistoricalOffline.mjs path/to/saved-input.json
```

The runner reads JSON and local artifact bytes only. It never imports the
network-backed backtests, calls providers, reads credentials, updates reports,
or changes publication authorization. Exit 0 means the supplied diagnostic
thresholds passed, not model approval. Missing/invalid evidence and insufficient
results exit 1. Every evaluation returns `publishable: false` and
`independentReviewRequired: true`.

## Input Contract

The exact TypeScript schema is `HistoricalEvaluationInput` in
`lib/nba/prediction/v2/historicalValidation.ts`. Top-level fields are:

- `registration`: frozen model version, model/policy evidence, training cutoff,
  freeze time, holdout start/end, and diagnostic thresholds. `minimumEv` is net
  expected units per one-unit stake (0.03 means 3%), not percentage points.
- `contracts`: historical two-sided American prices and lines, exact game/player/
  market identity, book, full-game/overtime/settlement rules, authoritative tipoff,
  requested/snapshot/market-update timestamps, and source/identity/rules evidence.
- `predictions`: one per contract ID, matching frozen model version, pregame
  generation time, explicit over/under/push probability distribution, prediction
  evidence, and feature game IDs with availability times and source evidence.
- `outcomes`: exact matching targets with authoritative tipoff, postgame settlement
  timestamp, `final` with a nonnegative integer actual value, or `void` with null.

Every evidence reference is `{ "path": "relative/local/file", "sha256": "..." }`.
Hashes must match real local bytes. Absolute evidence paths and symlinks escaping
the root are rejected. Hash verification establishes byte identity, not semantic
correctness, historical availability, or that a holdout was never examined.

Training must end no later than freeze, and freeze must precede the holdout.
Contracts must tip off within `[holdoutStart, holdoutEnd)`. Quote update <= snapshot
<= request <= prediction < authoritative tipoff. Feature availability must be
strictly earlier than prediction, and a target game's own observations are
forbidden even if mislabeled with an earlier timestamp. All records for a game
must agree on tipoff and decision time. Calibration fitting or hyperparameter
selection is deliberately not performed on held-out outcomes; supply predictions
from an independently frozen model/calibrator.

## Metrics And Limits

Selection uses the latest saved quote per book/target/line, then the highest
eligible EV per game/player/market, without inspecting settlement. Pushes refund
stake; voids are excluded from action ROI. Integer lines require explicit push
probabilities. No fuzzy player, game, or settlement-rule matching is allowed.

Metrics include flat-stake ROI, expected return, conditional non-push Brier and
log loss, ten-bin ECE/reliability, no-vig market Brier, and paired Brier disadvantage.
Deterministic 2,000-resample game-cluster bootstrap intervals cover ROI and paired
Brier disadvantage. Fewer than two game clusters gives a null interval. Calibration
uses one observation per exact target/line rather than repeating books. Different
lines for a player remain correlated within their game cluster. Game clustering
does not establish independence across games or account for model selection.

Checks enforce the supplied minimum action bets/games, ECE, point-estimate Brier
disadvantage, and positive lower ROI confidence bound. The Brier interval is
diagnostic, not an additional approval gate. Any invalid or missing required
record blocks the entire dataset; there is no valid-only fallback. Independent
review must verify source mappings, frozen calibration/training, the complete
evaluation universe, sportsbook settlement rules, and untouched OOS status.

## Existing Saved Data

`data/nba-v2/historical/2025` and `2026` contain saved sportsbook snapshots.
`data/nba-v2/cache/candidates-2025.json` contains retrospective priced candidates
and actual values, but is not this normalized evidence dataset: it lacks prediction
generation/feature-availability provenance, source hashes and exact rules evidence,
and final-settlement timestamps. Cached game logs do not establish when features
became available. A separately audited mapping plus saved frozen predictions and
settlement evidence is required. The runner must not invent these fields or treat
an already examined period as an untouched holdout.