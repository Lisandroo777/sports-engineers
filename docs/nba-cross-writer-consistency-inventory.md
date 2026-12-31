# NBA acquisition and publication consistency inventory

Status: **blocked; not a universal protocol**. This is a source inventory, not proof of
deployed code, complete credential ownership, or the absence of other clients. No
hosted storage or deployment was inspected or modified for this inventory.

## Acquisition writers and dispatch boundaries

| Entry point | Local status and outstanding participation |
| --- | --- |
| `lib/odds/client.ts`: NBA bounded operations, event odds and market discovery | Paid NBA misses check the closed gate before accounting or dispatch. Cache hits remain available. Free event discovery is separate and may write provider-balance observations. The gate is not a shared fence. |
| `lib/nba/prediction/researchAcquisition.ts`: normal and Preview points/props receipt acquisition | Uses the bounded odds client for paid requests. Finder, chat runner and prospective collection call this path; the Preview claim and retained receipt stores are separate. The custody branch is currently rejected at entry. |
| `lib/nba/prediction/v1HostedAcquisition.ts`: manual-run route and full-slate coordinator | Its independent provider transport checks the closed gate before discovery, authorization or writes and immediately before dispatch. Direct `v1HostedReceiptCapture.ts` dispatch now also checks it. These checks do not fence old processes. |
| `lib/nba/prediction/v1FullSlateExecutionCoordinator.ts` and slate worker | New and direct acquisition execution checks the closed gate before authorization or state transition; queued work is retained. Explicit publication-only recovery remains possible and is not a cross-writer fence. |
| `lib/nba/prediction/localSlatePaidDispatcher.ts`; `scripts/run-local-approved-nba-acquisition.mjs` | Checks the closed gate before claims, budget and I/O. Its filesystem claims and shared ledger are independent of hosted publication. |
| `lib/nba/prediction/v1DiscoveryProducer.ts`, `v1DiscoveryProducerServer.ts`; free events via `lib/odds/client.ts` and Preview setup | Zero-credit discovery has its own claim, archive and/or balance-observation writes. Its output and freshness must be bound to the protocol; it is not evidence that all acquisition is excluded. |
| `scripts/nba-v3/track.mjs`, `scripts/nba-v3/verifyLiveMarkets.mjs` | Direct provider calls and separate accounting under explicit execution modes. They do **not** participate in the gate or a common fence. |
| `scripts/nba-v2/downloadHistorical.mjs` | Historical paid endpoint with a separate local ledger; it can spend against the same provider account and does not participate. It must be included in account-wide spending and migration even if historical data is not current publication. |
| `scripts/run-isolated-nba-points-test.mjs` | Brokered direct provider transport and its own execution controls; not a universal fence participant. |
| `scripts/run-controlled-nba-research.mjs`, `scripts/run-approved-nba-pilot.mjs`, `scripts/run-next-approved-nba-research.mjs` | Execution wrappers and network boundaries around application paths. Their controls and any old copies must be reviewed as independent potential writers; their local scope is not a universal fence. |

Other processes, previous releases, external clients, direct provider credentials and
unknown scripts cannot be enumerated or fenced by a source search. NFL and MLB paid
operations are outside this NBA publication gate but may share provider account
capacity and must be included in account-wide budget coordination.

## Publication, visibility and supporting writers

* `v1HostedCoordinator.ts`, `v1HostedStreamingCoordinator.ts`,
  `v1SingleGameResearchBundle.ts` and `v1DurablePublication.ts` create, resume or
  revise registry heads, manifests and durable publications. Their run leases and
  publication CAS are per-run, not a cross-writer acquisition fence.
* `v1WebsiteResearch.ts` publishes, revises and recovers legacy/framed material;
  `v1FullSlateExecutionCoordinator.ts` and `v1FullSlateWorker.ts` also resume
  publication. `v1RankingSnapshot.ts` creates ranking snapshots. These writers
  must be covered, including their direct exported entry points and read-triggered
  recovery, not just the normal worker.
* `purchasedResearchIndexStore.ts`, `v1RunReceiptReference.ts`,
  `v1AcquisitionRecovery.ts`, receipt archives and the general research-receipt
  cache record evidence, index/reconcile purchases, and update publication status.
  Their independent state changes must be accounted for before visibility is valid.
* `v1SavedResearchDiscoveryCheckpoint.ts`, `v1SnapshotDiscovery.ts`,
  `v1SnapshotDelivery.ts`, `discoverSavedResearch.ts`, `v1SnapshotRunnerDelivery.ts`,
  `lib/ai/agent/sessionStore.ts`, chat/agent session paths and the manual-run route
  can persist or deliver discovered research. Existing discovery gates fail closed,
  but not all lower-level publication, session or historical paths participate in a
  shared protocol. Historic and synthetic artifacts must not become current data.

## Minimum protocol and migration proof before reopening

The shared authority must cover the provider account across Preview, Production,
local and old writers, with authenticated durable non-evicting state, a stable
namespace and explicit Redis cluster/atomicity compatibility. It must atomically
order acquisition admission/claims against publication and discovery delivery,
bind immutable plan, event, receipt, ledger and publication revisions, and keep an
uncertain dispatched outcome blocked until independently reconciled. A lease
expiry, lost acknowledgment, missing key, failed archive read, process restart or
partial migration cannot be interpreted as clean. Existing per-run leases and
two reads do not meet that requirement. A lock by itself cannot prevent an old
writer from bypassing it or prove that separately stored archives are complete.

Migration requires an authorized, verified stop/drain of every old writer and
in-flight provider request; inventory and reconciliation of all legacy claims,
receipts, shared account state and publication heads; safe initialization without
treating missing state as empty; deployment of every participating writer and
reader; and restart, concurrent dispatch/publication, lost-ack, corruption,
cross-namespace and rollback tests. This cannot be proven from this workspace
without hosted access and operational changes. No local adapter or gate toggle can
substitute for that proof. The non-configurable discovery gate must stay closed.

The Preview worker has no scheduler. Even after the consistency and migration
proof, durable automatic continuation requires separately authorized scheduling,
hosted validation, and explicit handling of expired grants and uncertain outcomes;
it must not silently renew authorization or change the 300 per-plan cap, 1000 NBA
daily/one-off bounds, or 2000 provider reserve. The generic daily default is 300;
the existing NBA daily allowance is 1000, subject to current ledger state and
other constraints.

## Uncached 15-market scope

The existing preflight estimates 30 credits per game for 15 markets in two
regions: 1/5/10/15 games estimate 30/150/300/450 credits respectively. The
15-game plan is blocked by the 300-credit per-plan cap. A 10-game scope and a
disjoint 5-game scope can each be disclosed as separate 300- and 150-credit
proposals; neither proposal is an authorization to dispatch, a promise that
the second budget remains available, or proof that the combined slate is current.
The plan response's `batches` field counts provider rate windows, not separately
approved 300-credit plans.

Offline tests exercise the real plan route with synthetic cached inputs, paid
execution disabled, no raised cap and no network. They check exact game/market
scopes and distinct plan tokens, the 450-credit rejection, and a second subset
blocked by insufficient remaining daily budget. Each future plan requires its
own fresh budget, eligibility, quote and authorization checks. No full-slate
acceptance was run.
