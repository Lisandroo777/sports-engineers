# DeepSide 2.0 NBA architecture inventory

This inventory describes the local source and retained local evidence at the
start of the rebuild. It does not establish which hosted deployments, external
workers, scripts, or credentials are active. No legacy store or writer is
authorized for deletion, and no new paid acquisition or deployment is approved.

## Recovery and baseline

- The private local backup and restore instructions are outside this repository.
  The snapshot includes the dirty worktree, Git common directory, local
  application data and retained evidence. It does not include verified hosted
  state.
- The `deepside-2.0` branch started at
  `30a5177c2a2c0afcab97d18da04a503f1a1cba62` with the existing uncommitted
  work preserved. A standalone checkout from the copied Git common directory
  succeeded; this was not a full restore of all local data.
- The retained OKC-Charlotte quote bodies are expired. Their local plan,
  receipt and evidence hashes are consistent, but their original settlement
  reference and index are not present in the retained directories. Historical
  use must not claim independently authenticated settlement, current prices,
  prospective results or validated model performance.

## Execution and storage

| Existing system | Function and dependencies | Rebuild disposition |
| --- | --- | --- |
| `app/api/ai/chat/route.ts` and `app/api/nba/deepside2/research/route.ts` | Same-origin, local-development-only entry points to the DeepSide 2 historical controller. The previous chat implementation is retained at `app/api/ai/chat/legacyRoute.ts`, which is not an App Router endpoint. | DeepSide AI search no longer dispatches to the V1 chat engine. Other legacy clients and acquisition routes have not all been migrated or fenced. |
| `app/ai/legacy/page.tsx` | The old Finder page implementation is preserved at `app/ai/legacy/legacyImplementation.tsx`. | `/ai/legacy` redirects to the new `/ai` page; the old page is no longer an active route. |
| `app/api/nba/local-coordinator/route.ts` | A development-only receipt coordinator is separately invoked by the website for NBA searches. | Remove from the 2.0 search path only after the replacement is verified; do not allow it to run alongside the new controller. |
| `app/api/finder/nba/deep-search/route.ts` | Separate Finder path with process-local cache and automatic odds-refresh integration. | Retire from the new NBA workflow after callers are migrated and fencing is verified. |
| `app/api/nba/research/manual-run/route.ts` and `finder-run/route.ts` | Separate manual acquisition, research and publication pathways. | Do not connect to new execution; quarantine only after all writers and users are accounted for. |
| `lib/nba/prediction/v1FullSlateWorker.ts`, preparation worker and queue | Bounded job and checkpoint handling backed by separate state records. | Replace with one authoritative 2.0 execution state and a proven independent scheduler; preserve legacy records. |
| `lib/nba/prediction/v1HostedRegistry.ts` and `v1DurablePublication.ts` | Registry and publication heads in separate Redis records; artifacts in private Blob. | Migrate verified immutable evidence references and publication heads into one authoritative control plane, without dual writes. |
| `lib/ai/agent/sessionStore.ts` | Shared AI session records and chunks; development can use local files. | Migrate NBA delivery while preserving unrelated sessions. |
| `lib/nba/operatorSession.ts` and `operatorPasskey.ts` | Separate operator authentication and paid authorization; the current operator-session configuration requires Preview, HTTPS and durable KV. | Preserve the separation and fail-closed checks. A local demo or future Production deployment must not silently bypass authentication; its supported session configuration must be established and tested. |
| `lib/odds/persistentCache.ts` and `lib/nba/prediction/researchReceipt.ts` | Odds cache, receipts and event indexes; development can use local files. | Preserve as historical input. Verify original authority before migration; do not treat cached quotes as current. |
| `lib/nba/intelligence/store.ts`, free-history store, prospective ledger and collection stores | Additional filesystem and Redis data, job, lease and collection records. The prospective Redis adapter bypasses the common Preview namespace and disables Preview. | Inventory records and dependencies individually before migration. No bulk deletion or assumptions that these stores are fenced. |
| `lib/storage/kv.ts` and `previewNamespace.ts` | Redis REST access and Preview isolation. The shared acquisition-ledger namespace is intentionally separate. | Reuse the command boundary where appropriate; verify atomicity, isolation and failure behavior for each new operation. |
| `lib/nba/prediction/v1PrivateBlob.mjs` | Private content-addressed artifacts. | Reuse only with immutable-object verification before an authoritative reference is committed. |

## Acquisition and scheduling

The general odds client and shared ledger, V1 hosted acquisition, and
prospective collection are distinct acquisition pathways. The existing
`v1AcquisitionConsistencyGate.ts` fails closed; it must not be bypassed.
Local operator scripts are additional potential entry points, including
`scripts/run-controlled-nba-research.mjs`,
`scripts/run-next-approved-nba-research.mjs`,
`scripts/run-approved-nba-pilot.mjs`,
`scripts/run-local-approved-nba-acquisition.mjs` and
`scripts/run-isolated-nba-points-test.mjs`. Worker and data-writing scripts
also include `scripts/run-nba-full-slate-worker.mjs`,
`scripts/nba-v1-durable-capture.mjs`,
`scripts/nba-v1-outcome-processor.mjs` and
`scripts/import-nba-historical-receipts.mjs`. This list identifies migration
risks, not an exhaustive attestation of every possible external writer.
Local source inspection cannot prove that all legacy or external writers are
stopped. Paid acquisition remains disabled until all writer identities,
reservations and accounting records have been reconciled and the new authority
is demonstrably exclusive. The 300-credit per-plan cap, 1,000-credit daily
limit and 2,000-credit reserve remain mandatory.

`vercel.json` declares the separately gated prospective-validation cron.
The V1 slate worker has a protected bounded endpoint but no verified active
independent scheduler in this source inventory; the V1 cron is a
not-configured stub. Free-history and cache-only scheduling have separate
endpoints. A durable queue without an independently operating scheduler does
not establish automatic hosted continuation. No scheduling configuration or
paid recurring operation has been approved.
Local Redis restart tests cannot establish the durability, eviction policy,
retention or recovery guarantees of the hosted store.

The external dependencies found in source include ESPN public data, The Odds
API, Vercel/Upstash Redis REST and Vercel Blob. Their hosted configuration,
contents, access controls and availability were not established by this
inventory.

## Migration and retirement gates

The intended replacement is one isolated control plane for execution,
idempotency, leases, spending reservations, receipt references and publication
heads. Large artifacts may be stored separately only as immutable objects whose
verified identity is committed atomically into that control plane. A scheduler
must independently deliver work; browser polling and `after()` are not durable
workers.

Each retirement requires an inventory of its callers and actual hosted writers,
record reconciliation, a tested migration and rollback, fencing that old
writers cannot bypass, and end-to-end replacement tests. Until those conditions
are proven, existing paths and records remain preserved and acquisition stays
fail-closed. No legacy acquisition writer has passed this retirement gate.

The new historical-only execution-state primitive uses atomic Redis
transitions, a bounded discovery queue, leases and fencing in an isolated
namespace. Tests exercise concurrent ownership and recovery after local Redis
and worker restarts. Its shared Redis Cluster hash tag permits future
control-plane transactions but concentrates them in one slot. If all queue
index and anchor keys are missing, creation and discovery now fail closed:
Redis alone cannot distinguish an empty fresh store from lost indexes. There
is now a one-time operator initializer that requires a high-entropy configured
token, an exclusive bootstrap lock, a bounded scan proving the 2.0 execution
namespace contains no records, and an atomic Redis check before writing queue
authority. It never resets an existing queue, is not exposed through a website
route, and has not been run against hosted storage. This check is safe only for
the isolated 2.0 namespace: it is not evidence that unrelated legacy writers
are fenced.

A private V2 content-addressed Blob adapter now writes only to the
`deepside2/private/artifacts/sha256/` prefix. It bounds artifacts at 8 MiB,
uses private access and no-overwrite writes, and verifies readback and SHA-256
before returning a content address. Focused offline tests cover idempotent
concurrent writes, corruption and abort handling. It has not been exercised
against hosted Blob storage.

The historical-only execution controller now binds retained source bytes to
the content-addressed store before idempotent enqueue, invokes the bounded
worker pass, and returns completed results only after verifying the stored
result hash. It has no live provider acquisition capability. Its local phase
operations are wired to the pinned historical audit and result reconciliation;
they do not publish live predictions.

An independent-process scheduler loop now invokes one bounded claim pass per
tick, uses a fresh fenced worker owner per process start, and resumes polling
after a reported pass failure. The local development wrapper starts it
separately from Next.js. The genuine-audit website integration test verifies
worker processing and a separate reader process; a manual local HTTP check also
verified persisted readback after restarting both server and worker. No hosted
process manager, trigger, or production worker deployment is configured or
authorized.

## Current local historical website milestone

The new `/ai` page submits natural-language searches to
`/api/nba/deepside2/research`, polls persisted job state, restores its job key
from browser storage, and renders the four historical ranking views with
expandable evidence. `/api/ai/chat` now delegates to the same controller. The
former chat implementation is preserved outside the active route as
`legacyRoute.ts` for its existing regression tests, and `/ai/legacy` redirects
to `/ai`.

The 575-row retained audit for run
`6b116832-5186-498a-bc04-e3c612adccd9` is read from private local storage and
processed without a new sportsbook request. Through the actual Next route and
independent worker, the integration test produced `RECONCILED` results with
BEST, MOST LIKELY, BEST VALUE and LOW THRESHOLD views. Each view is capped at
25 cards; the retained archive has one game, points/rebounds/assists coverage,
and 20 rows excluded by the `-600` odds restriction. Low threshold contains
eight cards. Results survive local server and worker restart.

The UI and API mark this data historical, expired, unvalidated, not
prospective, not sportsbook-receipt authenticated, not model-binding verified,
and with settlement unverified. These results do not prove projection
calibration, current odds, all-15-market coverage or fresh research. The
integrated browser tool timed out, so local headless Chrome/Playwright was used
instead. It exercised normal search, all four ranking tabs, evidence expansion,
local-storage recovery and reload after server restart, with no browser errors
or external requests.

This vertical slice is intentionally local-development-only. It is disabled
when deployed, does not acquire quotes or make paid requests, and does not
establish Preview/Production persistence, authentication, hosted scheduling,
full legacy-writer fencing or a deployable live-research pipeline. No Preview
was deployed or hosted configuration changed. The production-packaged local
build completed, but that is not hosted acceptance.

Offline isolated-Redis tests recovered both retained OKC-Charlotte receipts
after forced worker interruptions: 14 players and respectively 238 and 240
historical candidates, with zero paid requests. First-receipt restart readback
also passed without reprocessing players. These tests verified historical
session readback, not the new website workflow or authenticated settlement.
Private copies of both outputs were checksum-compared and preserved with the
backup. Both reconstructed reports and their respective retained receipt
bytes passed the bounded points adapter offline; this does not authenticate
settlement. The existing cache-only chat and historical display unit tests
also passed with outbound TCP denied (17 tests). Those unit tests are synthetic
and do not establish the rebuilt website workflow.

An independent audit of the first receipt's four Gilgeous-Alexander points
rows matched the archived prices, 25 retained pregame game-log observations,
and projection arithmetic. It did not establish prospective accuracy or
injury clearance. The original model output and input hashes reproduced
locally, but the historical transformation changed the final output without
updating its model binding; all four final records fail that binding check.
The compact report omits the binding altogether. Consequently the 2.0
historical milestone must not label these final outputs revision-verified or
enable value ranking as though it were validated. The evaluation cutoff is
historical; report generation happened later.

A separate local verifier now checks the original raw binding and exact model
replay, then verifies a narrowly specified historical redaction without
claiming that the raw binding signs the displayed output. All four genuine
rows passed that derivation offline. This verifier is not yet connected to the
website and depends on a local model source/runtime closure; packaged
production compatibility remains unproven.

An offline Next.js production build compiled successfully, but its AI chat
trace still omitted the model TypeScript closure and a bundled chunk retained
the build-machine path to `playerModelRevision.ts`. Compilation therefore does
not resolve or prove source-free runtime revision binding.

The receipt-to-model join now re-reads independently hash-pinned report,
receipt and player-batch bytes, matches quote and identity fields, and checks
the complete derived historical rows. Independently rerun tests passed for
four retained points rows from each receipt with all networking denied. This
establishes local consistency, not authenticated acquisition, settlement, source evidence,
complete batch coverage or validated predictive accuracy. The join is not yet
connected to the controller or website.

A separate public ESPN summary captured on 2026-12-19 reported the
OKC-Charlotte game final. Its private copy and capture metadata were hash
verified offline. The new adapter does not yet consume that status, and this
observation does not authenticate sportsbook settlement or validate predictions.

The historical-only worker now serializes lease renewal and transitions,
heartbeats across async phases and artifact reads/writes, aborts cooperative
operations on heartbeat failure, caps artifacts, and verifies copied content
before checkpointing. Isolated Redis tests passed for a phase longer than its
lease, heartbeat failure, stale ownership and restart recovery; unit regressions
also verify that never-resolving phases/reads stop waiting without checkpointing.
It processes one claim per pass until concurrency memory is measured. CPU-bound
operations can block heartbeats, and arbitrary injected code/I/O is not
technically isolated; production requires killable worker isolation, bounded
adapters, paid-request/publication fencing, and an independent scheduler. None
is configured or connected to the website, and this primitive does not create
jobs or initialize the queue.

The new bounded historical adapter verifies the preserved report digest,
receipt-body digest, event, selected player ID, and original quote fields for
one player and market. It rejects duplicate quote identities even when their
prices differ, rather than choosing an ambiguous price. It explicitly reports
that model binding, evidence bytes, settlement, game completion and injury
clearance remain unverified.
The existing React cards rendered those genuine records offline with historical
disclosures; this was a server-rendering test, not a website search or an
authenticated hosted session. The cards support an explicit unverified-binding
mode that disables value ranking and hides hypothetical EV; the 2.0 workflow
must use that mode until a binding-preserving derivation is verified.
Historical cards link only to exact ESPN player profile and game-log paths for
the selected player, and state that the linked source is not authenticated.

The existing standalone historical page was also exercised in a local browser
using the retained first report. Four expired, unvalidated cards appeared
again after reload and a development-server restart; MOST LIKELY, BEST VALUE,
and the LOW THRESHOLD filter responded. This was the legacy page using a
test-provisioned local file, not the normal search workflow or persistent 2.0
publication. Its default still offers hypothetical value ranking, so it must
not be mistaken for the guarded 2.0 display. The test server and temporary
files were removed after the check.
