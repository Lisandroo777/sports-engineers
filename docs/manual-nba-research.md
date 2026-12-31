# Manual NBA research wrapper

Run `node scripts/manual-nba-research.mjs` with one subcommand. All paths must be absolute. No subcommand runs automatically, retries, or changes environment settings. Network access must be explicitly opted into for each invocation.

```text
discover --date=YYYY-MM-DD --allow-network
preflight --plan-dir=DIR --approval-file=DIR/operator-approval.json --scope-sha256=HASH --allow-network
preflight --plan-dir=DIR --approval-file=DIR/operator-approval.json --scope-sha256=HASH --sign-approval --acknowledge-billing-not-a-cap --allow-network
reconcile --plan-file=PLAN --inventory-file=INVENTORY --evidence-dir=DIR
execute --plan-dir=DIR --approval-file=DIR/operator-approval.json --scope-sha256=HASH --output-dir=DIR --allow-network
grade --run-dir=CAPTURE_DIR --outcome-dir=OUTCOME_DIR --allow-network
```

Discovery uses eligible-only discovery and may contact ESPN, the odds provider and public evidence sources. The provider reports discovery cost only after the request; zero cost is not guaranteed. It produces a plan but does not approve it. Inspect the plan, scope, expected cost and existing history before signing. Signing is a separate explicit choice on preflight and creates the one-run approval file; a subsequent failed preflight does not remove that file. Preflight makes live ESPN requests but does not dispatch odds requests. Preflight does not establish acquisition readiness.

**Execute is blocked.** Existing local and shared claim checks do not prove that records from other historical namespaces have been checked. Missing claims are not evidence of no previous acquisition. Resolving this requires a trustworthy cross-namespace history check; an operator acknowledgment alone is not proof. The intended runner invocation includes both manual paid dispatch flags, the signed approval and an output directory, but is never launched by this wrapper while that gap remains. The underlying runner owns approval custody, budget, claim and other dispatch checks. Do not retry an uncertain dispatch.

The lower-level runner and direct dispatcher also reject real manual dispatch with `NBA_LOCAL_DISPATCH_CROSS_PATH_HISTORY_UNVERIFIED`. The new manual mode requires a one-run approval file, `NBA_REAL_PAID_DISPATCH_ENABLED=true`, and both `ODDS_AUTO_REFRESH=false` and `NBA_ODDS_AUTO_REFRESH=false`; it cannot use a recurring policy. These flags do not replace the missing historical reconciliation and are not sufficient to make live execution available.

The offline `reconcile` command checks plan and scope hashes, event identities, evidence-file hashes, coverage and freshness. Its inventory uses schema `deepside-nba-reconciliation-inventory/1`; source IDs refer to `<id>.json` files in the evidence directory. This is a diagnostic only: asserted authenticity and complete coverage are not independently authenticated, and the command always reports `UNRESOLVED` and `readyForFreshAcquisition: false`. A trusted source attestation and atomic cross-path claim are still required before it can authorize execution.

The local per-run ledger now reserves the actual expected event cost, including scopes exceeding six credits. Synthetic tests exercise manual dispatch with both automatic flags off, one fake provider response, an isolated Redis reservation and duplicate rejection. The existing runner integration tests exercise synthetic acquisition through the Finder. They do not prove a real cross-namespace history check or a complete live manual run.

For reconciliation, a storage owner must provide a trustworthy read-only inventory of the relevant Preview Redis namespace, private receipt archive and any other acquisition paths, together with independent provider-side history where necessary. Reconcile pending reservations, unknown outcomes and overlapping requests before implementing a durable evidence-bound verifier. Do not share credentials in chat, delete claims or substitute an operator assertion for evidence.

Grade operates on one preserved V1 capture, can fetch public final summaries and can write outcome revisions. Results are statistical only, unvalidated, and not verified sportsbook settlement. Failures are intentionally sanitized; they are not proof that no side effects occurred.