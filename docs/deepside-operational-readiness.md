# DeepSide Operational Readiness

Status: **NOT YET OPERATIONAL FOR FRESH PICKS**. The protected website and dedicated coordinator are deployed, the legacy ledger is retired, and one worker is waking the coordinator. One approved Oklahoma City–Houston acquisition settled for 28 credits but failed before publication. Historical observations below are superseded by the latest cutover record where they differ. The 300-credit application cap remains unchanged. An unintended separate Production deployment was created and deleted during earlier preparation as described below.

## Retained NBA results reconnection, December 28, 2026

- **Root cause:** the genuine completed V3 audit result existed as a local,
  immutable artifact, but the Preview had no job-store record for its job ID.
  A fresh `/ai` browser also had no saved ID in `localStorage`, so it had no
  result to request. This was a result-discovery/session bridge failure, not
  missing research.
- Added a read-only retained-result path for the canonical completed job. It
  accepts only development or Vercel Preview, opens the private artifact
  without following symlinks, verifies its compressed SHA-256 and V3 schema,
  and checks the expected scope/counts. The artifact is included in the
  `/api/nba/deepside2/research` function trace; it is not served from `public`.
- `/ai` now seeds and persists that stable job ID when there is no saved job,
  preserves explicit worker-session links, and falls back from a stale saved ID
  only on `JOB_NOT_FOUND`. The linked-session effect is safe when browser globals
  are unavailable. No Finder replay, research recomputation or odds acquisition
  is needed to serve this result.
- Verified artifact: 501,762 compressed bytes, SHA-256
  `fea3e0dc1f9a9b15ddfa0207ef01cb56613f85a68692f81fd7ef5941a2e0260e`.
  It contains 575 candidates; the five views contain 555 BEST, 555 MOST
  LIKELY, 555 BEST VALUE, 8 LOW THRESHOLD and 447 STRAIGHTS rows. A selected
  card carries its archived projection, probability, hypothetical EV,
  explanation, source evidence and outcome provenance. All are displayed as
  historical, expired and unvalidated; settlement and recommendation
  qualification remain unverified/disabled.
- Local verification passed: `npm run build:verify` (including TypeScript and
  the model-source manifest), the research API trace contains the artifact,
  focused Vitest (11 passed, 1 hosted-integration test skipped), and ESLint.
  The local browser showed all five tabs, 25-result defaults, 8 low-threshold
  rows, 555 eligible archived rows under Show All, supporting-source links and
  restoration of the retained job after refresh. The existing retained result
  endpoint is read-only; the artifact test fails on any attempted network
  fetch.
- **Hosted Preview:** after explicit approval, deployed the isolated
  website-only 851-file candidate with source hash
  `664c22d0c02c0efebf86267bf83da1cef62c669392c255fa912dcb372d9baf6e` as
  READY deployment `dpl_3DAZfDGwjAmitNxAPGGcT5VmvMfz`:
  [private Preview](https://deepsidee-78a08yf4g-deepside.vercel.app/ai).
  It is SSO-protected. The project-level environment store was not changed;
  this deployment has empty odds-key overrides and paid-research/refresh flags
  disabled. With later explicit approval, only the stable website Preview alias
  was reassigned to this deployment. No coordinator deployment, credential
  change, paid request or Production change occurred.
- The deployed `/ai` page loads and restores the retained job ID. The protected
  research GET returns `OPERATOR_AUTH_REQUIRED` until the operator signs in.
  Do not bypass SSO or passkey protection.
- **Passkey hostname diagnosis:** a read-only Preview Redis check found a
  credential for the existing stable origin
  `https://deepside-nba-web-20261227.vercel.app`, but none for the new unique
  deployment hostname. The WebAuthn RP ID and credential lookup key are both
  derived from the exact request hostname/origin, so the new deployment cannot
  find or prompt for the existing credential and returns 403 before browser
  authentication starts. With explicit user approval, the stable Preview alias
  was retargeted from `dpl_3XJZtbovwqyi9hytmBLjQypjMEua` to the retained-results
  website `dpl_3DAZfDGwjAmitNxAPGGcT5VmvMfz`; read-only Vercel metadata confirms
  the new target. A same-origin authentication-begin request now returns 200
  with RP ID `deepside-nba-web-20261227.vercel.app`, confirming the stored
  credential is usable for issuing a challenge on the stable origin. The
  integrated browser did not complete the WebAuthn assertion: its operator
  session remains inactive, so hosted result contents are not yet verified.
- **Remaining authorization boundary:** the user must complete the passkey
  prompt at the stable `/ai` URL in a browser/device holding the enrolled
  passkey. After it shows an active research-only operator session, verify all
  five tabs and refresh through the hosted page. This verifies archived display
  only, not fresh Finder delivery. Any fresh acquisition still requires
  separate exact-scope approval after hosted verification.
- **Subsequent user report:** the stable hosted Preview now restores December 27
  research with 715 source captures and all five tabs. This supersedes the
  earlier inactive-session observation, but is not an assistant-side hosted
  verification and does not establish that the separate 1,133-candidate
  OKC–Houston receipt is connected to those cards.

## OKC–Houston receipt-to-card handoff, December 28, 2026

- The retained receipt is the V1 Finder acquisition
  `84ff1286-71f3-4904-aaa6-33e00e92416f` (execution
  `2cc00074-932a-44b2-adb9-507a4c66f050`), settled for 28 credits. Its
  recovered archive has 1,133 historical candidates from 12 players; quotes
  are expired, probabilities and EV unvalidated, and settlement does not
  validate the research.
- The exact code-level handoff failure was twofold. `POST
  /api/nba/research/manual-run` checked the paid-acquisition feature flag before
  parsing `deliver-completed`, so the no-odds delivery action was rejected
  whenever paid acquisition was disabled. Also, `/ai-finder` redirects to
  `/ai`, but the existing `PurchasedResearchRecovery` control was not mounted
  anywhere on the current `/ai` page. The separate “Saved priced research”
  archive is DeepSide 2 pricing-snapshot history; it does not index V1 Finder
  receipts, so its empty state is not evidence that this receipt is missing.
- Local fix: the route still requires Preview and an active operator session,
  but only paid/manual actions require `NBA_MANUAL_SINGLE_GAME_RESEARCH=true`.
  The current authorized `/ai` operator panel now lazy-loads the existing
  purchased-research recovery control. Its `deliver-completed` action reuses
  the idempotent saved-session path, returns a scoped read grant, and redirects
  to the existing `SavedNBAResearchHistory` five-tab cards (25 ranked plays
  max per tab). No acquisition, pricing refresh, or Finder replay is started
  by delivery; no research, odds, ranking, presentation, or settlement
  safeguards were changed.
- Local verification: focused receipt/session/ranking/presentation/access
  tests passed (285 tests in 10 files); `npm run build:verify` and
  `tsc --noEmit` passed; scoped ESLint had no errors (one existing unused
  catch-variable warning remains). `components/researchRecovery.test.ts`
  still has six legacy source-contract failures because its assertions target
  the replaced pre-existing `/ai` implementation; it was not changed.
- **Hosted Preview deployment:** after approval, staged the website from the
  retained Preview baseline (`664c22d0c02c0efebf86267bf83da1cef62c669392c255fa912dcb372d9baf6e`)
  and overlaid only the completed-delivery flag exception and lazy-mounted
  recovery control. The isolated Next.js 16.4.6 webpack build passed with
  outbound networking disabled. Preview deployment
  `dpl_44o4GiAjx4GAgvBdphnqK5bEvpjm`
  ([unique Preview](https://deepsidee-oe39siy0y-deepside.vercel.app)) reached
  READY with Vercel Authentication protection. The approved stable alias
  `deepside-nba-web-20261227.vercel.app` now points to that deployment;
  read-only Vercel metadata confirms the mapping. Project variables,
  coordinator, worker and Production were not changed.
- **Hosted result verification still requires operator action:** the refreshed
  user reports the session is active in their normal browser, but the
  agent-controlled page still reports it inactive after reload; its WebAuthn
  attempt returned the timeout/“not allowed” privacy error. Computer Use also
  failed to initialize because macOS denied its helper-app operation. Do not
  bypass protection or transfer session credentials. The actual OKC–Houston
  five-tab receipt, refresh persistence and hosted card labels therefore
  remain unverified from the agent's browser context. A pre-existing browser
  state also displayed an unrelated retained 2026-12-08 job as “Checking”; it
  was not submitted as new research or used to verify this V1 receipt. No
  acquisition action was submitted. Once the receipt is visibly verified,
  identify the next upcoming NBA game and prepare a separate exact-scope/spend
  approval request before any fresh acquisition.
- The linked `deepsidee` worktree is on branch `deepside-2.0` with 1,161
  modified/untracked paths. Do not push or deploy this workspace wholesale;
  prepare an isolated website-only candidate from the approved Preview source
  before requesting/using deployment approval. Leave coordinator, worker,
  Production and project credentials unchanged.
- **Purchased-index lookup correction (deployed):** the recovery
  UI previously tried hosted historical reconstruction and archived-progress
  inspection before checking the durable purchased index. That slow archive
  path can fail with `V1_ARCHIVED_RESEARCH_LIMIT` despite the known-valid
  receipt/index. The root component and isolated website Preview candidate now
  query `manual-run?purchased=<runId>` first and validate the exact run ID,
  acquisition-date shape, evidence-key hash and research state. A verified
  index returns immediately; only an explicit matching `NOT_FOUND` proceeds to
  the existing local/hosted-history fallback. Blocked, malformed or mismatched
  responses stop with an unavailable message instead of triggering expensive
  archive work. Basic lookup no longer requests archived progress; the
  explicit resume action remains. Operator/Preview checks and paid-acquisition
  safeguards are unchanged.
- Correction verification: focused purchased-recovery tests passed (5 tests);
  the isolated candidate passed the Next.js 16.4.6 production build, TypeScript
  and NBA model-source manifest verification. Scoped ESLint reported no errors
  and two existing unused `purchasedDate` state warnings. No deployment,
  alias change, credential change or paid request was made during preparation.
- After explicit approval, the updated isolated website was submitted to
  existing project `deepsidee` as protected Preview
  `dpl_DVkosbe4MBdKn2GFngBGagMRGYJK`
  ([Preview URL](https://deepsidee-2a0uzwios-deepside.vercel.app)). At the
  latest status check it was `READY` (29-second build), protected by project
  SSO. The user-approved stable alias
  `deepside-nba-web-20261227.vercel.app` now points to this deployment;
  read-only Vercel metadata confirms the mapping. The deployment uses only
  per-deployment empty odds-key overrides and disabled paid-acquisition/refresh
  flags. The Vercel project environment store, credentials, coordinator,
  worker and Production were not changed. No sportsbook request was made.
  Hosted receipt display still requires an active operator session in a
  browser context the user controls.

## Consolidated private Preview candidate, December 27, 2026

- New candidates were assembled from the manifest-verified Finder recovery
  candidates, whose provenance leads to the recovered coordinator stage-3
  source and approved website stage-1 source. Only the current lease-fencing,
  worker storage-policy, stable-session, signed-result delivery and existing
  results-interface bridge deltas were overlaid. The website candidate also
  includes the URL-linked saved-results entry and the current five-tab renderer.
- The coordinator candidate contains 716 files and has source hash
  `966770dcfb1ddadabe8d8e1cb9deeebc7e3b6f3d28c29da9f8af4f45ba0aed1d`.
  The website candidate contains 849 files and has source hash
  `fce5fc1437ff81aef66e00124dd6703f6831f932cd67de0035bdf1a1281dc7ff`.
  Both manifests record `DEPLOYED_PREVIEW` and `secretsCopied: false`.
- Both candidates passed Next.js 16.4.6 webpack production builds, TypeScript
  checking, model-source manifest verification
  (`33309730a635f956cdd46ff43c2baab30828df2a14ca51d90a4e20beee084f53`) and
  targeted ESLint. The coordinator build includes its hosted-acquisition and
  slate-worker routes; the website build includes `/ai` and the rankings API.
  Existing local fixture and Redis race-test results remain as documented
  above; these builds do not verify hosted data delivery.
- Read-only Vercel checks confirm the active coordinator
  `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK` and the existing private website Preview
  `dpl_GnNS7NPHwBtXNpRkXanXtjwim58Q` are READY on project
  `prj_2CRnpPDWhD11h4qCPxVZKECqkoZX` and branch
  `deepside-nba-coordinator-20261227`. The project currently requires Vercel
  SSO for all deployments. The existing Preview `THE_ODDS_API_KEY` is present;
  its value was not retrieved. The branch-scoped bridge and protection-bypass
  secrets were not read or changed.
- The approved coordinator candidate `dpl_3A2bBij7sZQE3u8GmGMkzxTMueHL`
  (`https://deepsidee-eyvjj7cps-deepside.vercel.app`) and website candidate
  `dpl_3XJZtbovwqyi9hytmBLjQypjMEua`
  (`https://deepsidee-8l10rdcs8-deepside.vercel.app`) both reached READY as
  SSO-protected Preview deployments. The existing branch aliases now point to
  those candidates: `deepside-nba-coordinator-20261227.vercel.app` and
  `deepside-nba-web-20261227.vercel.app`. The former alias targets
  `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK`; the latter previously targeted
  `dpl_4mN2PVeJAHzhsc6aKgfuGXCe4Eqt`.
- The supported no-secret-transfer path is to deploy the staged source as
  protected Preview builds using the existing project, team scope and exact
  branch metadata. The coordinator can use the already configured Preview
  provider key. The website must retain the established per-deployment empty
  `THE_ODDS_API_KEY` and `ODDS_API_KEY` overrides, with paid paths disabled;
  this leaves the Vercel environment-variable store untouched and preserves
  the bridge's provider-key isolation. Do not run the legacy coordinator
  deployment script, which temporarily writes and removes a branch-scoped
  provider key.
- No Vercel environment-variable store mutation, credential rotation, Production
  change or paid request was made. Hosted UI/data verification remains pending:
  the local Computer Use service was unavailable, and the deployment workflow
  does not permit direct URL fetches as a substitute. The Preview website alias
  is ready for the user to open under SSO; rollback targets remain coordinator
  `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK` and website
  `dpl_4mN2PVeJAHzhsc6aKgfuGXCe4Eqt`. A fresh acquisition still needs separate
  approval after retained-data display is verified.

## Local Finder handoff candidate

- The deployed cloud worker is not a drop-in host for V1 Finder. A local,
  opt-in handoff now keeps acquisition and signed snapshot finalization on
  the coordinator and runs receipt-backed Finder recovery in an isolated worker
  thread. The coordinator checks the purchased-research index before handoff;
  the thread is denied sportsbook access and coordinator, discovery and
  signing credentials. Its network policy allows the existing content-addressed
  Preview artifact writes. Run leases and checkpoints remain in use.
- Handoff requires both coordinator `NBA_V1_FINDER_WORKER_HANDOFF=true` and
  worker `DEEPSIDE2_FINDER_WORKER_HANDOFF=true`. The coordinator also requires
  `NBA_V1_VERIFIED_RANKING_SNAPSHOT=true` before processing a handoff job.
  A mismatched handshake fails closed. Activation must exclude old coordinator
  execution and avoid overlapping workers; neither component has been deployed.
- The local handoff, route, network-policy, runner and isolated Redis restart
  suites passed 80 tests. The handoff/restart test mocks acquisition and Finder
  work. Separately, an offline synthetic 35-player test exercised actual
  receipt-backed recovery, a cooperative yield, Redis restarts and publication
  recovery with the provider and operator/discovery secrets removed during
  Finder recovery. It simulates providers and Blob and does not run Finder in
  the worker thread or prove the hosted workflow.
- The local result bridge now persists a stable V1 research session under the
  completed execution ID after signed Finder publication. Session-write failures
  leave the job retryable as `INTERRUPTED`; retrying only recreates delivery and
  does not reacquire or republish completed games. The protected status route
  can recover a missing session from the retained signed snapshots and returns
  its session ID. `/ai?sport=nba&date=…&researchSessionId=…` restores the
  retained result after page refresh/restart through the existing saved-results
  renderer.
- Snapshot-only results expose expired sportsbook prices and unvalidated
  projections, probabilities and EV as historical estimates, with validated
  metrics and recommendation eligibility explicitly withheld. The interface
  provides BEST, MOST LIKELY, BEST VALUE, LOW THRESHOLD and STRAIGHTS views,
  defaults to 25 eligible plays, and offers Show All over eligible researched
  selections only. This is local implementation and fixture verification; it
  is not proof that the hosted coordinator currently returns or persists these
  results.
- Focused local verification passed 250 tests across seven test files covering stable session
  persistence, scope fencing, retry without Finder replay, protected status
  delivery, saved ranking modes, expired-price labeling and the existing result
  renderer. The changed files passed ESLint, and `npm run build` passed with the
  website and research API routes compiled. Five Redis-backed
  lease/queue/coordinator race suites passed 145 tests. These are local/fixture
  checks, not proof of fresh hosted delivery.
  Do not treat independent DeepSide 2 repricing or historical odds as such
  proof.
- The legacy recovery path can revise already-published evidence. The worker
  now defers signing in that case; the coordinator's publication phase signs
  before completing the job. A focused test checks deferred versus normal
  signing behavior, but the complete worker-to-coordinator finalization remains
  unverified.
- Finder failure reports now carry the ownership token and epoch of the
  released Finder lease. The worker validates that exact released epoch in the
  same Redis script that marks the job failed, in addition to its own worker
  lease fence; a delayed report from an earlier Finder attempt cannot overwrite
  the next attempt. Recovery errors retain this ownership context for the
  authenticated coordinator reporter, and the report API rejects legacy
  unfenced payloads. The isolated-Redis lease and worker race suites were run
  with recovered Redis 7.4.2 test binaries; 145 targeted Redis tests passed.
- **Deployed coordinator source recovered; runtime compatibility remains
  unverified:** Vercel reports `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK` READY,
  created `2026-12-27T14:32:49.660Z`, with CLI source and branch-label metadata.
  The retained `deploy-isolated-coordinator.mjs` explicitly deploys
  `files/dedicated-coordinator-stage-3` and writes
  `activated-coordinator-deployment.json` after a successful response. That
  record names this deployment and its mtime is `14:32:50.201Z`. The candidate
  has a 715-file SHA-256 manifest; all 715 files reverified locally, with
  manifest-entry digest
  `92e5afcc31312bd55eca3bf23c4370974b9e271c52212981388bc24051868dc3`.
  Vercel's source UIDs match the staged manifest, `lib/nba/coordinatorBridge.ts`,
  `package.json` and `next.config.ts`. Its local Next build manifest lists all
  five coordinator research routes. This identifies the deployed source
  candidate; Vercel's own source listing remains partial (520/733), so it does
  not independently verify every built file or live behavior. The GitHub branch
  is only a configuration branch, not the deployed source. The later
  `finder-recovery-private-candidates/coordinator` artifact has digest
  `112562bbe504be8e39bb2df02a1e75cdad1dd1e294e67ea9b6ea7d168f0b892c` and
  status `STAGED_NOT_DEPLOYED`; it was created after this deployment.
- The recovered active candidate lacks the newer Finder lease-epoch fence and
  V1 worker-result session bridge: its lease/worker/status sources have no
  released-owner fencing, its worker and hosted-acquisition status do not
  deliver `researchSessionId`, and its `saveResearchSession` accepts no stable
  ID. The minimum coordinator update is the fenced lease/failure-report change,
  stable idempotent session persistence, session creation/recovery before
  completion, and authorized completed-status delivery of the session ID. The
  updated worker/session and website bridge still need private Preview
  integration verification and approval. No deployment, paid request or
  credential change was made.
- Local recovery no longer records an expected `V1_FINDER_YIELD` as a
  discovery failure. The isolated Redis route tests now verify that a queued
  acquisition and publication require separate wakes. The recovery, wake,
  network-policy and diagnostics suites passed 169 tests; separate receipt
  discovery, pricing, ranking and historical website integration suites
  passed 38 tests, including the retained historical audit. These checks do
  not verify a cloud-worker Finder handoff or fresh receipt-to-card delivery.
- The existing DeepSide 2 worker can perform its own public research and
  receipt-driven repricing independently of V1 Finder publication. The
  acquisition process writes an INCOMPLETE purchased-research index after
  settlement; DeepSide 2 discovers recent indexed receipts and independently
  checks receipt custody. The website ranks the resulting research in its
  five views. This is a separate path from V1 publication, not evidence that
  genuine fresh receipt-to-card delivery has succeeded.
- The deployed worker currently wakes the coordinator's slate-worker endpoint;
  the deployed coordinator runs V1 Finder itself. Updating only the worker
  would not activate the local handoff.
- The shortest existing route to test fresh cards without changing acquisition
  custody is the independent DeepSide 2 receipt-to-pricing path. It still
  requires a fresh exact-scope acquisition approval, valid source evidence,
  receipt freshness and verification of all five website views. It does not
  prove V1 Finder recovery, and a timeout or stale quote must not cause another
  purchase without authorization.

## Private deployment preparation, December 27

- Two new isolated, manifest-verified source candidates were assembled from
  the previously approved staged baselines plus the Finder recovery and
  selective-ranking changes. Both passed their own Next.js webpack build,
  TypeScript check and model-source integrity check. Neither contains copied
  credentials. The website candidate has 848 manifest-listed files and source
  hash `7873ce397816e6b2aa3e8f97b48d615f5aa1a628b8299073a59af0be067aa01f`;
  the coordinator candidate has 715 files and source hash
  `112562bbe504be8e39bb2df02a1e75cdad1dd1e294e67ea9b6ea7d168f0b892c`.
  Their manifests were rechecked after building. These are local candidates,
  not deployed versions.
- The worker-waker, route and worker contract suites passed 32 tests. The
  retained worker build context has the same wake script, live research
  pipeline, verified receipt source and model revision manifest as the local
  candidate; 19 shared DeepSide 2 modules match, while ranking differs.
  Ranking is performed by the updated website. This source comparison and
  fixture testing do not prove the running image's contents or live
  receipt-to-card delivery.
- Read-only Vercel checks on December 27 found the website alias pointing to
  READY Preview `dpl_4mN2PVeJAHzhsc6aKgfuGXCe4Eqt` and the coordinator alias
  pointing to READY Preview `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK`. The existing
  worker deployment `dpl_HWAcSZ65u2y61kRaedM7ukKqUuxq` is READY. These checks
  supersede the earlier coordinator deployment ID below; READY does not
  establish application-level health or fresh publication.
- Public ESPN scheduling at approximately 4:03 p.m. ET lists five games at
  6:00 p.m. ET, including Washington at Cleveland, game `401910196`.
  Oklahoma City at Houston is already in progress. Washington–Cleveland is
  only a tentative test target: provider event mapping, start-time agreement,
  pregame eligibility, ledger state, available markets and exact price have
  not been checked. Obtain a fresh preflight and passkey-bound exact-scope
  approval before any purchase; do not treat the expired OKC receipt as fresh.
- Deployment requires explicit approval for two protected Preview
  deployments, coordinated alias activation, and a temporary branch-scoped
  delivery of the existing provider credential to the coordinator, followed
  by verified removal of that temporary branch setting. No rotation,
  Production change, paid request or new subscription is implied. Check
  active jobs and leases before activation; preserve the existing worker,
  storage, historical data and ledger. A separate exact-scope paid test
  approval is required after preflight. No deployment, alias change, secret
  change or paid request was made during this preparation.
- Following approval, protected website Preview
  `dpl_GnNS7NPHwBtXNpRkXanXtjwim58Q` was created and reached READY; its
  paid paths and provider-key overrides were disabled. The existing website
  alias was not moved. The coordinator candidate was not deployed and no
  coordinator credential was transferred. The existing coordinator and
  single worker remain active; no new paid acquisition was made.

## Local Finder recovery candidate

- Finder now checkpoints newly processed candidates before a cooperative yield;
  resumed work replays the authenticated prefix in order. Checkpoint reference
  readback is atomic with its lease-fenced Redis write, and prefix reads use at
  most four concurrent requests. Blob hash verification and fencing remain.
  The worker requeues an acquired game after the yield rather than redispatching
  acquisition. Expected yields are recorded as continuations, not failures.
- The Finder slice is 90 seconds. The worker route starts no new step after
  60 seconds and returns after a queued step, so the next attempt needs a
  subsequent wake. The waker aborts at 240 seconds. These margins are not a
  hard end-to-end deadline: capture reconstruction, an individual candidate,
  checkpoint writes or other operations can still overrun. Receipt and
  evidence expiry remain enforced; recovery does not make old odds current.
- An isolated 35-player synthetic workflow passed with simulated providers
  and isolated Redis/private-disk storage. It forced a Finder yield after a
  saved prefix, restarted Redis, recovered the completed research and
  publication, and verified one simulated odds dispatch. A separate isolated
  coordinator/worker test requeued a simulated yield, restarted Redis and
  reached PUBLISHED with one simulated dispatch. Neither test proves hosted
  latency or current genuine receipt-to-card delivery.
- The existing historical DeepSide 2 integration delivered the retained
  575-candidate audit through all five historical views; it remains expired,
  unvalidated and has unverified settlement. Preview repricing component tests
  passed with synthetic receipts. They do not prove that the separate 1,133
  candidate OKC–Houston receipt reaches the live five-tab website, nor that
  fresh receipt-driven repricing finishes before expiry.
- Focused worker, diagnostics and Finder tests passed; the website preview and
  historical integration tests passed; TypeScript, the model-source integrity
  check and a local webpack build passed. Targeted lint reported no errors
  (one existing unused-import warning). The changes are
  local only. Do not deploy or make another paid request until separately
  approved. A private deployment candidate still needs end-to-end hosted
  verification, including the actual DeepSide 2 repricing bridge and five tabs.

## Selective results, December 27

- Local ranking changes exclude unreliable or unavailable player models from
  live rankings and exclude incomplete, unidentified, sparse or unreliable
  player estimates from historical saved-research pages. The retained audit
  also excludes sparse or unreliable estimates. These are research filters,
  not validation or an admission of wagering recommendations; LOW-reliability
  estimates may still appear as explicitly unvalidated research.
- Historical saved-result delivery now also deduplicates repeated contracts
  from the same book, using the player ID rather than spelling of the name.
  The best eligible price is selected without removing source candidates from
  stored research. The five live views already default to
  at most 25 and apply the same filters to optional Show all; historical
  saved-research pages remain capped at 25 across pages.
- These changes are local and not deployed. A read-only replay of the
  authenticated Oklahoma City–Houston archived report retained all 1,133
  candidates internally. Each of the four supported saved-research views
  returned 25 distinct eligible selections across both pages, with the best
  retained eligible price, projection, probabilities and source link. Captured
  EV was absent for all 25 in each view; BEST VALUE sorts using hypothetical
  EV. All prices are expired and all estimates unvalidated. This did not test
  STRAIGHTS, Show all, the DeepSide 2 website or current publication.
  Nine focused ranking and delivery suites passed 297 tests (two skipped);
  TypeScript and targeted lint checks passed.

## Submitted acquisition, December 27

- Read-only stage diagnostics show the timed-out invocation entered `FINDER`
  at `19:54:27.474Z` without recording its completion before the 300-second
  timeout. A subsequent read-only, scope- and hash-verified scan found a
  contiguous prefix of 1,000 Finder candidates in 125 eight-candidate
  checkpoints. The prefix is not a completion proof; it does not establish how
  many candidates remained or which Finder operation caused the timeout.
  At the time of inspection, each checkpoint save performed an archive write and two archive
  readbacks followed by a Redis write and separate readback. This was at least
  625 sequential storage operations for 125 newly saved checkpoints, in
  addition to research and final publication. Three authenticated checkpoint
  reads from the local machine took 487, 247 and 198 ms; these are not hosted
  write timings and do not by themselves establish the root cause. The
  five-minute receipt freshness limit and interrupted-job recovery must remain
  enforced while reducing or safely restructuring this work.
- The DeepSide 2 website already polls its own research job for receipt-driven
  repricing, and the pricing refresh discovers current receipts through the
  purchased-research index. This is separate from the V1 Finder publication
  state; the successful receipt does not prove that the DeepSide 2 pricing
  worker completed or that cards appeared. The retained receipt is now expired,
  so it cannot establish a current priced end-to-end result.
- A local coordinator change removes the preparation-expiry check from the
  post-acquisition publication phase and separates its scope verification
  from provider credentials and spending grants. Acquisition still requires
  the original authorization, budget, freshness and duplicate protections;
  publication still enforces receipt and evidence freshness. The coordinator
  and worker regression suites passed 98 tests, including publication after
  expiry without a second dispatch and rejection of expired acquisition
  authorization. Type-check passed. This change is not deployed and does not
  by itself resolve the Finder timeout or publish expired odds as current.
- Historical recovery completed using the existing lease-fenced per-player
  checkpoints, with network access restricted to Preview KV and private Blob
  storage. All 12 players completed, yielding 1,133 historical candidates,
  with no sportsbook request. A reconstructed session was saved in Preview
  storage as `64bd1f7f-f788-4f06-ae20-3d109d3037c7` and reloaded in a fresh
  process with all 1,133 candidates. Local saved-research pages for BEST,
  MOST LIKELY, BEST VALUE and LOW THRESHOLD each returned 20 of their top 25;
  each returned 20 distinct selections with projections, probabilities and
  source links. Captured EV was unavailable for all 20 in each view; BEST VALUE
  uses a hypothetical calculation for sorting. Prices were expired and no
  picks were current or validated. This is not verification of the deployed
  five-tab website or its STRAIGHTS tab.
  The archived report remains distinct from a current durable publication.
- Website execution `2cc00074-932a-44b2-adb9-507a4c66f050` has a verified
  signed plan for Oklahoma City–Houston and run
  `84ff1286-71f3-4904-aaa6-33e00e92416f`. The isolated ledger's event claim,
  run binding, settlement and permanent purchased-research index match. The
  settlement is **28 credits**. The saved receipt was read from private
  storage and its content hash, event, successful HTTP status, body hash and
  cost header matched the settlement. The archived plan and public-evidence
  objects were also readable and content-hash verified.
- The receipt was captured at `19:54:11.780Z`. A coordinator worker invocation
  timed out after 300 seconds at `19:59:07Z`. Following interruption recovery,
  the job became `FAILED` with `V1_SLATE_WORKER_INCOMPLETE` and game failure
  `V1_SLATE_EXECUTION_PREPARATION_EXPIRED`; its plan expired at
  `19:58:15.416Z`. The game state remains `RESEARCH_READY` and the permanent
  index remains `INCOMPLETE` for current publication. This confirms the expiration gate blocked the
  subsequent publication attempt; the cause of the earlier timeout has not
  been established.
- At `20:02:13Z`, no hosted registry, durable publication or ranking snapshot
  existed for this run. Whether pricing began before timeout is not established.
  The existing receipt is more than five minutes old and cannot be represented
  as current odds. A recovery must consume the retained receipt without another
  provider dispatch, preserve duplicate-spending and freshness safeguards, and
  explicitly label any historical output. No fresh ranked results have yet
  been verified on the hosted website.
- Inspection made no paid request and did not modify the ledger, queue or
  hosted configuration. Do not retry acquisition for this event without separate
  authorization; the existing event claim remains in place.

## Private cutover, December 27

- The corrected website Preview `dpl_4mN2PVeJAHzhsc6aKgfuGXCe4Eqt` is protected at
  `https://deepside-nba-web-20261227.vercel.app/ai`. The dedicated coordinator
  `dpl_7zbxAp6jqY9NJDkWSFjEqvk1E6W6` is READY and protected at
  `https://deepside-nba-coordinator-20261227.vercel.app`. Both use the isolated
  ledger. Authenticated authority checks verified the matching provider
  credential on the coordinator and no provider credential on the website.
- The website was deployed before the coordinator's temporary,
  write-only branch-scoped provider Secret was installed. The Secret was
  removed immediately after coordinator deployment creation; the branch
  deployment list showed no competing deployments during that window.
  The user's statement that the replacement key was not configured in older
  deployments or services remains operator-provided evidence, not proof
  against every possible direct provider writer.
- The signed website-to-coordinator bridge returned the expected 404 for a
  random, authenticated read-only job lookup. The coordinator worker endpoint
  rejected an unauthenticated request. This test used a temporary operator
  session, revoked afterward, and did not authorize or send a paid request.
- Immediately before cutover, acquisition, preparation and research queues
  were empty; 61 v1 and ten DeepSide 2 leases were inactive and well-formed.
  Three saved acquisition jobs were failed, with no active jobs missing from
  the queue. A full ledger-family scan found zero pending account balances,
  matching migration snapshots and 14 historical bindings matching settlement
  metadata. The existing atomic retirement archived the legacy account and
  installed a permanent sentinel; archive identity and isolated pending zero
  were verified. This scan does not independently verify every receipt.
- The existing worker was stopped before the cutover and returned to one
  instance without an overlapping instance. Its first deployment ignored
  wake overrides because custom-environment settings took precedence. The two
  non-secret settings were corrected in the existing worker environment, and
  the same image was redeployed as `dpl_HWAcSZ65u2y61kRaedM7ukKqUuxq`.
  The `linux/amd64` image digest remains
  `sha256:c87ea34f30f28859f54c36494c9ba2e8d438c0d9bc4e41af20a5122512c0d8f5`.
  One instance was READY and alive; two subsequent authenticated wake requests
  to the new coordinator returned HTTP 200. No interrupted job was available,
  so interrupted-job recovery was not demonstrated.
- The operator subsequently completed passkey enrollment for the stable
  website origin; the origin-specific credential exists in Preview storage.
  The existing enrollment approval helper previously rejected this approved
  alias; it now accepts that exact origin while retaining its existing scope
  and Redis checks. Nine focused helper tests passed, including rejection of a
  similar alias. The no-spend bridge check used a separately authenticated,
  temporary operator session rather than a passkey assertion. Hosted visual
  acceptance, a real
  passkey grant, receipt verification, repricing, all five rankings and
  persistent fresh cards remain unverified.
- At the earlier cutover, paid dispatch and automatic paid refresh were disabled. The preliminary
  Oklahoma City at Houston mapping and balance below must be refreshed inside
  the evidence window before an exact one-game, one-request approval can be
  requested. The current workflow supports 15 markets in `us,us2`, with a
  maximum application estimate of 30 credits; actual provider charges are
  not proven to be a hard ceiling.
- A subsequent zero-credit lookup again matched provider event
  `1d08c42d1c7e9e05aa7999caa59e843d` at `20:40Z`, reporting 19,766 credits
  remaining; ESPN listed game `401910195` as scheduled for `20:30Z`.
  The requested conservative six-hour pre-tipoff window begins at `14:30Z`.
  This lookup alone is not a prepared plan, a paid grant or proof of player
  availability.
- A preliminary authenticated hosted preparation succeeded before that
  window for execution `bb6afb36-e467-45c9-bc06-e6f0f99309a8`: the exact
  game matched, all 15 supported markets were included in `us,us2`, with
  one request estimated at 30 credits and no failures. It made no paid
  request and issued no grant; the plan expires at `07:29:49.867Z` and is
  not the final authorization. Preparation can succeed more than six hours
  before tipoff; refresh the plan, availability and evidence in the
  requested pre-tipoff window. Signed readiness inspection reported 35
  rostered players, 22 research-eligible and 21 actionable, with no stated
  limitations. Exclusions counted player-market combinations, not unique
  players. These preliminary observations are not current at tipoff.
- At the opening of the requested pre-tipoff window, fresh hosted
  preparation `d5744b6c-3f35-4284-b71d-11008c6c5707` again verified
  Oklahoma City at Houston and all 15 markets in `us,us2`, with one request
  estimated at 30 credits and no failures. Signed player readiness reported
  35 rostered, 22 research-eligible and 21 actionable players, with no stated
  limitations. The provider reported 19,766 credits remaining. The plan
  expires at `14:35:52.209Z` and its authorization evidence at
  `14:33:57.924Z`; refresh if either expires. No odds request or grant was
  made. Player-level priced projections and final rankings remain unverified
  until a genuine receipt is processed.
- The operator subsequently approved private coordinator activation and one
  Oklahoma City–Houston request for the exact 15-market, `us,us2` scope,
  estimated at 30 credits with actual charges potentially different. The
  protected coordinator `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK` was deployed
  with paid dispatch enabled and automatic refresh disabled. Its temporary
  branch-scoped provider Secret was removed, no competing branch deployment
  was observed, runtime identity matched the isolated ledger, the signed
  read-only bridge passed, and the worker reached the new coordinator with
  HTTP 200. At that activation point no paid request had yet been made.
  The subsequent website-authorized request and its outcome are recorded
  above. No automatic retry is approved.

## Private activation preparation, December 27

- The approved website and dedicated coordinator were staged separately from
  the sealed `hosted-coordinator-candidate-v3` baseline. The website stage
  overlays the approved results presentation, ranking and historical readback,
  plus the local bridge wiring. The coordinator stage exposes only preparation,
  acquisition, worker and signed bridge routes. Both completed isolated
  Next.js webpack builds and TypeScript checks with outbound networking and
  paid paths disabled; both passed the existing player-model source manifest
  verifier. Their recorded source hashes were unchanged by the builds. At
  that checkpoint neither had been deployed; see the cutover record above.
- A fresh read-only ledger inspection found permanent legacy and isolated
  accounts with zero account-level pending credits, a matching migration
  identity and matching migrated day/month spend snapshots. The 26-key scan
  found 14 permanent legacy reservation bindings, all matched to settlement
  metadata; it found no other flagged pending or uncertain indicators in the
  scanned families and no unclassified keys. It did not independently verify
  every receipt, establish a transactional snapshot or exclude direct provider
  writers. At that checkpoint the legacy account was unretired; the later
  approved retirement is recorded above.
- The locally retained coordinator key still matches the isolated ledger.
  The separate key in the local website environment matches the legacy
  identity, not the isolated identity; do not use it for the coordinator.
  A zero-credit provider event lookup using the isolated-matching key returned
  Oklahoma City at Houston, event `1d08c42d1c7e9e05aa7999caa59e843d`,
  December 27 at 20:40 UTC, with `x-requests-last: 0`. NBA's published game
  time is 20:30 UTC. This is a preliminary event match, not a prepared or
  approved acquisition. Recheck schedule, provider match, readiness, injury
  evidence, existing claims and scope immediately before requesting prices.
- The last observed deployed worker image was built from the same
  `hosted-coordinator-candidate-v3` sources. Those sources already include the
  worker pricing-parent pass; an image rebuild is not indicated solely by the
  restored website/coordinator bridge. Current worker health, active jobs and
  source compatibility must still be verified at activation. The `docker` command
  was unavailable in the current shell, so no local image inspection was made.
- The user conditionally approved private deployment and isolated-key
  placement, atomic legacy retirement, and repointing the existing worker.
  The conditions require verified coordinator-only secret delivery, stable
  protected origins, no active or uncertain jobs, and exclusion of known
  competing writers. The read-only hosted acquisition queue check found zero
  queued jobs, three failed historical jobs and no active job missing from
  that queue; this is not a complete audit of every research job or lease.
  The linked project still has SSO protection for all deployments. Two proposed
  Preview branch names have no matching Vercel deployments or remote Git
  branches. Branch-specific variables are documented by Vercel, but secure
  deployment-only key custody and all competing writers have not yet been
  established. No approved hosted action has been executed.
- The user subsequently stated that the current ledger-matching sportsbook key
  was never configured in older deployments or other acquisition services.
  This is operator-provided custody evidence, not an independent inspection
  of deployment-specific secret values; it does not by itself establish secure
  delivery to the new coordinator or prove every queue and lease is idle.
- Local Vercel CLI 65.11.0 source shows that a bare `--env NAME` can be
  populated from the CLI process environment and applied as a deployment
  runtime override, avoiding the secret in command-line arguments. A
  synthetic `--dry` run succeeded, but also succeeded with a missing
  variable, so it did not validate runtime inheritance or Vercel's treatment
  of the resulting value. This remains a candidate mechanism, not a verified
  secure deployment-scoped secret delivery.
- **December 27 recheck:** zero-credit provider discovery reported Oklahoma
  City at Houston as event `1d08c42d1c7e9e05aa7999caa59e843d` at
  `20:40Z`, with 19,766 credits remaining. ESPN listed the corresponding
  scheduled game `401910195` at `20:30Z`. This is a preliminary mapping,
  not a current authorization or a prepared acquisition; the earlier time
  is the conservative reference. The existing six-hour injury-evidence
  window has not opened at this check.
- A read-only scan found zero queued acquisition, preparation and DeepSide 2
  research jobs; 61 v1 and ten DeepSide 2 leases were inactive and
  well-formed. The ten research jobs were nine completed and one failed;
  three acquisition jobs were failed. The complete ledger-family scan found
  both account pending totals zero, 14 legacy bindings matching settlement
  metadata, no unclassified scanned keys, and unchanged migration snapshots.
  These observations are time-specific and must be repeated immediately
  before cutover.
- **Resolved Secret-path blocker:** Vercel documents write-only,
  Preview-branch-scoped Secret variables. A non-secret synthetic scope
  probe against a previously unused branch was rejected with
  `branch_not_found`; no variable was created. Vercel requires that branch
  to exist in the linked GitHub repository. The only observed remote
  branches are `main` and `main-release`, both unsuitable for a new
  coordinator-only secret. Creating a remote branch requires explicit
  authorization to push, and automatic Preview deployment behavior must be
  controlled before doing so. The earlier bare runtime override still lacks
  verified Secret treatment. Neither method is yet established as
  deployment-exclusive.
- The user approved creating an isolated remote coordinator branch. Its
  configuration-only commit disables Git-triggered deployment for that branch;
  `main` and Production were not changed. A synthetic branch-scoped Secret
  was created, confirmed write-only and removed. Vercel documents that
  existing deployments retain their original environment after changes,
  which permits deploying the credential-free website before installing a
  coordinator-only branch Secret; competing branch deployments must still
  be excluded during the short installation window.
- The coordinator was restaged with the existing authenticated authority
  endpoint for no-spend runtime identity verification. Its five-route
  candidate passed the model manifest and a Next.js webpack build and
  typecheck under the repository's outbound-network denial preload.
- A protected, paid-disabled website Preview was deployed before any
  matching provider key was installed and given the proposed website alias.
  Inspection then identified a missing isolated-ledger runtime override in
  that Preview. It was replaced by the corrected Preview recorded above
  before worker repoint and ledger retirement.
- **Approved conditionally and subsequently executed as recorded above:** deploy the two staged Preview
  candidates to the existing protected project; deliver the existing
  ledger-matching provider key only to the dedicated coordinator using a
  verified secret-scoping method; configure the signed bridge and worker
  wake target; after rechecking quiescence and excluding known competing
  writers, run the existing atomic legacy-retirement procedure; and repoint
  the existing single worker without adding an instance. Keep automatic paid
  refresh and unrelated paid paths disabled. Preserve all archives, account
  history, storage and the pinned rollback image. The website and coordinator
  need stable, distinct `*.vercel.app` origins: the coordinator pins the
  website origin and the website pins the coordinator origin. Confirm safe
  alias/branch resolution, Preview protection, secret isolation and passkey
  enrollment before changing hosted configuration. Vercel branch-scoped
  secrets can apply to multiple deployments of that branch; they are not by
  themselves proof of exclusive custody. Do not pass keys in command-line
  arguments or logs.
- **Later separate acquisition approval:** after no-spend hosted checks and
  fresh preparation, request one passkey-backed authorization for exactly
  the selected upcoming event, displayed market list, `us,us2` regions,
  one request and the prepared credit budget. The maximum possible scope in
  the current panel is 15 markets, estimated at 30 credits; the actual request
  may contain fewer markets and the provider charge is not a guaranteed
  ceiling. Do not reuse this preliminary match as a grant. Verify the receipt,
  pricing, five rankings and persistent website cards after the purchase.
  Uncertain dispatches must be reconciled before any retry.

## Current priority: fresh NBA workflow, December 27

- The user approved the updated results design. Preserve it; focus on the
  existing single-game acquisition-to-results path before full-slate work.
- The protected Preview's last observed provider credential did not match
  the isolated ledger, the legacy ledger was not retired, and other holders
  of a usable provider key were not excluded. Paid execution remains off.
  These observations are historical and must be rechecked before activation.
- The coordinator bridge and receiver have been restored locally, and the
  authenticated preparation and single-game acquisition/status routes now
  forward when explicitly enabled. Bridge errors do not fall back to local
  execution. A dedicated-runtime guard rejects direct handler calls outside
  the signed bridge, and the hosted acquisition consistency gate requires
  `DEEPSIDE2_COORDINATOR_RUNTIME=true`. These changes are not deployed.
  Preparation's single-game event discovery runs on the coordinator through
  the bridge; preservation of other uncached provider-discovery paths after
  removing the website credential is not yet demonstrated.
- A new isolated local coordinator stage was generated from the sealed
  `hosted-coordinator-candidate-v3` baseline. Its four routes include the
  restored receiver, and its authority gate and receiver match current source.
  It and a matching approved-design website stage now build locally, as recorded
  above; neither is deployed or approved for activation.
- The unfinished administrative rebind is explicitly restricted to an
  owner-controlled local Redis Unix socket. Its isolated Redis and bridge
  fixture tests passed 24 cases, including settled-history preservation,
  active and uncertain activity rejection, restart and replay handling.
  Those tests do not establish hosted support, authentic provider
  observation, safe credential custody or a production-ready rebind.
- The one-game approval panel now labels its cost as an estimate rather than
  a provider-enforced maximum. The application estimates two credits per
  refreshed market for `us` and `us2`, up to 30 for one 15-market request;
  actual charges can differ. This wording change does not authorize spending
  or alter the application budget controls.
- Local verification: 71 focused bridge, preparation and authority tests
  passed; a separate worker, hosted acquisition, live research and website
  repricing fixture suite passed 108 tests with one skipped. The bridge
  fixture and local-only rebind suite passed 24 tests. Scoped ESLint,
  TypeScript, isolated-stage TypeScript and `git diff --check` passed.
  These offline and mocked tests do not establish a genuine hosted
  purchase-to-card flow.
- Shortest remaining path: use the existing isolated-ledger-matching key if
  its binding still verifies; a rotation and hosted rebind are not necessary
  merely because the currently deployed website has a different key. Establish
  custody of that matching key and preserve free research. The previously
  tested legacy key returned 401, which supports exclusion of that key but
  does not prove that no other holder has the matching key. Recheck known
  writers and usage before cutover. Prepare and validate the matching website and
  coordinator candidates, then request approval for the exact Preview-only
  deployment, configuration and credential placement. Implement an audited
  hosted rebind only if the matching key cannot safely be reused or a later
  rotation is approved.
  With paid execution off, verify authority alignment, worker wake, saved
  research and recovery. Obtain separate passkey-backed, exact-scope
  purchase approval, perform one acquisition, and verify receipt custody,
  automatic repricing, all five rankings and persistent website results.
  Do not assume a Redis fence prevents direct provider-key use.
- Proposed activation sequence, not authorization: keep paid execution
  disabled; reconcile pending and uncertain ledger activity and preserve
  receipt and spend history; verify the previously observed exclusion of the
  known old key, review other possible holders and establish coordinator-only
  secret delivery; complete any needed audited
  rebind and retire the legacy ledger only after its preconditions are met.
  Configure the protected website with the pinned coordinator URL, origin
  digest, bridge secret and protection bypass, without either provider-key
  variable; configure the dedicated coordinator with the matching bridge
  secret and website origin, isolated-ledger binding, existing worker flags
  and `DEEPSIDE2_COORDINATOR_RUNTIME=true`. Keep the bridge forwarding flag
  off in the coordinator. Repoint the existing credential-free worker to the
  protected coordinator only after approval. Verify no-spend health, session,
  preparation, recovery and stored research before separately requesting the
  exact game, markets, region and budget approval. If any check fails, keep
  acquisition disabled, reconcile uncertain outcomes and restore the
  previous worker target without deleting ledger or receipt data.
- Vercel documents Preview branch-specific Secret variables and deployment
  runtime overrides, but branch scope affects deployments of that branch and
  is not itself proof of one-deployment or coordinator-only custody. No
  hosted configuration, secret or deployment was changed. Verify the chosen
  delivery and exclusion mechanism before requesting activation approval.

## Master baseline: results experience, December 27

- **Current priority:** complete the existing fresh NBA research,
  sportsbook acquisition, receipt pricing, ranking and publication workflow.
  The user approved the updated results design on December 27; preserve it
  and do not resume cosmetic work. Deployment, credential changes and paid
  requests remain subject to separate approval.
- **Local ranking change:** player and game selections are deduplicated by
  game, market, side, line and applicable player/team before category
  filtering. The best eligible American price is selected across books;
  different lines and opposing selections remain distinct. Current prices
  must still pass receipt, freshness, probability, EV and -600 safeguards.
  STRAIGHTS continues to require -180 or better. Low-threshold qualification
  applies to the selected best-price quote. Classification requirements
  remain unchanged; unvalidated research is not assigned a qualified tier.
- **Retained historical results:** the local-only historical search now
  produces five views with a top-25 default and Show All. Its versioned,
  gzip-bounded result preserves access to earlier four-view saved jobs; those
  older jobs retain only their original top 25 and cannot establish the best
  price across the full archive. A new local historical search is required for
  full rankings. Historical cards disclose expired odds, unvalidated
  estimates and unverified receipt authentication and settlement. Best
  archived prices do not establish simultaneous availability. Individual
  context evidence details, captured values, missing reasons and allowed
  source links are stored in shared evidence sets and rendered when a card
  is expanded; unavailable context remains labeled. The new `/3` result
  format includes captured values omitted from older saved results. Existing
  `/2` results remain readable, but a new local historical search is needed
  to display those values.
- **Approved design foundation:** targeted local changes add historical
  team logos where recognized, emphasize names, lines and archived
  sportsbook odds, compact card spacing and consolidate disclosures. The
  separate qualified-pick presentation uses purple for ELITE and green for
  qualifying low thresholds; existing tier gates remain unchanged. Current
  DeepSide 2 and retained research is unvalidated and has no qualified tier.
- The pinned genuine 575-row audit produced 555 eligible distinct line
  selections for BEST, MOST LIKELY and BEST VALUE, eight LOW THRESHOLD and
  447 STRAIGHTS. Twenty rows were below the -600 floor. The `/3` result
  with five full views and 45 shared evidence sets serialized to 10,642,570
  bytes and gzip-compressed to 501,762 bytes. These are historical data, not
  current or validated picks.
- **Verification:** the real retained audit passed the existing local worker
  and research GET integration, including saved-job readback from a separate
  process. An isolated local webpack preview on `127.0.0.1:3000` returned
  HTTP 200; its actual chat
  POST and research GET completed the pinned `/3` historical job and returned
  the five category counts and captured evidence values; a previously saved
  `/2` job remained readable. The focused archive, ranking, integration and
  injury compatibility suite passed 35 tests, and the separate qualified
  presentation suite passed 129 tests. Scoped lint and TypeScript checks
  passed. The local preview and its worker were restarted to load the
  updated result format without changing their saved data. The default Turbopack
  preview failed in its PostCSS subprocess, so only this isolated helper was
  restarted with webpack. This is not hosted or interactive visual
  verification. The local Computer Use service could not initialize because
  its application update returned `Operation not permitted`; the approved
  reference was inspected and the user approved the updated design. Assistant
  verification of interactive Show All and tab behavior remains unavailable.
- **Unchanged operational blockers:** the private Preview has paid execution
  disabled, its provider credential does not match the isolated ledger, the
  legacy authority is not retired, and exclusive provider-key custody is not
  established. The dedicated coordinator bridge is local only and the hosted
  rebind remains unfinished.
  Fresh receipt-to-ranking delivery and active-job recovery remain unproven.
  Preserve the existing storage, historical receipts, approved safeguards
  and interface when resuming the separately approved single-game cutover.

## Private Preview deployment

- The current Preview deployment `dpl_GyE7Pfo4moFiTdigzD1WiYA1a3TZ` is
  READY in the existing `deepsidee` project, with project SSO protection
  enabled. Paid execution and automatic paid refresh were explicitly
  disabled. The prior new Preview's sign-in returned 403 because no passkey
  was enrolled for its exact origin. The user subsequently enrolled and
  signed in on the current Preview. Research requests returned HTTP 200,
  but their result contents and genuine priced cards have not been independently
  verified.
- The uploaded worker image index
  `sha256:ae52744e625ee59cf16b8de99922c49ec5737885a53a9e24e0d7b1d896afa923`
  contains a `linux/amd64` manifest. The existing custom-environment worker was
  replaced with that manifest after the original instance was stopped, then
  restored to one instance. It logged READY on startup and after an idle
  restart; the previous image remains available for rollback. An active-job
  recovery test was not performed.
- A new dedicated `CRON_SECRET` was configured for Preview and the custom
  worker environment, and the existing Vercel automation bypass was
  configured only for the worker. These are sensitive variables. Automatic
  wake is enabled. Two expired queued acquisition jobs were reconciled without
  execution after signature, expiration and lease checks; their plans and
  game states were preserved in audit records. Authenticated worker requests
  to the coordinator subsequently returned HTTP 200. This confirms wake
  communication, not successful acquisition or publication. Historical result
  and Blob persistence were not independently verified.
- The shared legacy account remains unretired at the user's direction. Paid
  acquisition remains blocked by the consistency gate, and exclusivity of
  older or direct-provider writers is not established. No claim is made that
  a live acquisition, interrupted-job recovery, ranking or persistence was
  verified. Full-slate acquisition remains deferred.
- A read-only inspection located the user's saved research by the supplied
  job ID prefix `602f46c9`: the completed December 27 result contains 12
  games, zero priced rows and no saved pricing snapshots. The deployed page
  source matches the staged candidate and puts raw projections in a closed
  disclosure by default; the user reported that it was expanded. Eligible
  priced rows render compact cards in the source, but live receipt-to-card
  delivery remains unverified. A prior local retained-data replay exercised
  an earlier card layout, not a fresh hosted purchase on this deployment.

## Single-game deployment preparation

- Proposed single-writer cutover, not yet implemented or approved: isolate
  the existing acquisition coordinator in its own protected Preview runtime
  within the existing Vercel project, with the sportsbook credential available
  only to that runtime. The website and existing credential-free worker would
  use authenticated coordinator endpoints; the coordinator would retain the
  existing passkey grant, exact-scope checks and atomic isolated-ledger
  reservation and settlement. Vercel secrets are scoped to deployments or
  environments, not proven here to be isolated per route. Supplying the key
  to the existing full website deployment alone therefore would not establish
  coordinator-only credential custody. The precise secure, deployment-scoped
  injection and service integration still need implementation and testing.
- The provider documents key regeneration but does not establish in the
  reviewed documentation whether older keys are revoked immediately, whether
  independent keys or IP restrictions are available, or a hard per-request
  credit cap. The user reports that the subscription dashboard shows reveal,
  copy and apparent regeneration controls, with no visible separate-key,
  individual-revocation or IP-restriction controls. The reported balance is
  19,766 credits; no dashboard change was made. The known legacy-matching
  key returned 401 after the earlier rotation, while the isolated-matching
  replacement succeeded on free discovery. Reusing the matching replacement
  avoids an unnecessary rotation and rebind if current verification and
  custody checks pass. The 401 does not exclude other holders of the valid
  replacement. Any new rotation or credential placement requires explicit
  approval and could interrupt another consumer, including Production.
  Key custody and trusted coordinator code enforce the
  practical boundary; they do not prevent an administrator, leaked key, or
  compromised coordinator from calling the provider directly.
- The isolated account is bound to the current credential fingerprint.
  Rotation cannot use the existing initialization routine: it requires an
  empty isolated namespace, and the observation and reservation scripts
  reject a different fingerprint. A separately implemented, atomic and
  audited rebind must preserve spend, reservations, claims and receipts,
  require no active or uncertain dispatch, verify a fresh zero-credit
  provider observation, and fail closed on mismatches. Reconcile unresolved
  outcomes and establish rollback before changing the binding. Do not copy
  over a larger balance or treat a fingerprint as a provider account ID.
- On December 26 at approximately 23:10 ET, the saved December 27 slate
  included Oklahoma City at Houston, ESPN game `401910195`, scheduled for
  15:30 ET. Free provider event discovery matched event
  `1d08c42d1c7e9e05aa7999caa59e843d` at 15:40 ET and reported zero credits
  consumed. The provider reported 19,766 credits remaining. This is a
  provisional test target, not a prepared or authorized request; source,
  event, budget and injury freshness must be checked again near tipoff.
- The hosted single-game client specifies one event request across `us` and
  `us2`, with up to 15 markets and an application estimate of 30 credits.
  Returned markets may change the actual charge; an independent provider-side
  hard per-request spending cap has not been established. A fresh exact
  passkey grant and separate spending approval remain necessary. The
  [provider documentation](https://the-odds-api.com/liveapi/guides/v4/)
  describes usage accounting by returned markets and regions and exposes
  usage response headers. Its
  [unexpected usage guidance](https://the-odds-api.com/manage/troubleshoot-unexpected-usage.html)
  documents dashboard key regeneration, but does not establish the number
  of independently valid keys or IP restrictions.
- Read-only ledger inspection found zero account-level pending credits in
  both accounts. A 26-record scan found 14 permanent legacy bindings with
  matching settlement metadata and no other flagged pending or uncertain
  indicators in the scanned families; this does not establish writer
  exclusivity or independently verify every archived receipt. The legacy
  account remains unretired.
- The Vercel project lists at least 30 READY deployments. General Preview
  project defaults include `NBA_FULL_SLATE_PAID_RESEARCH=true` and
  `PAID_RESEARCH_PRIVATE_DEPLOYMENT=true`, although the current protected
  candidate explicitly overrides both to false. An older READY Preview has
  the provider-key and paid-path variable names in its deployment metadata;
  their effective values and whether its paths can spend are unverified.
  Project default changes would not by themselves change existing immutable
  deployments. No GitHub Actions workflows were reported for the repository.
- A hosted Redis probe executed the exact retirement Lua against uniquely
  named temporary test keys and deleted those keys within the same script;
  it returned `RETIRED`, preserved the synthetic archive and installed the
  synthetic fence. This verifies that execution at the probe scope, not the
  safety of retiring the actual account. The locally stored legacy-matching
  provider key received HTTP 401 on the free events endpoint; this does not
  prove that every other deployment or direct writer lacks a usable key.
  The user checked the protected Preview's read-only authority endpoint:
  storage binding matched but `providerCredential.matches` was false. The
  current Preview therefore cannot use the isolated ledger for paid work.
  The Preview-scoped provider variable was last updated before the recorded
  provider-key rotation; its exact runtime value remains undisclosed. The
  isolated-matching replacement is held locally and its zero-credit event
  lookup succeeds. The existing provider-key project variables in both
  `deepsidee` and `sports-engineers` predate that rotation; no provider-key
  project variables were listed for the three diagnostic projects. No known
  local coordinator or retired pilot process was running at inspection.
  These checks do not exclude deployment-specific overrides, other machines
  or direct provider writers. No credential was changed during this
  investigation.
- The user conditionally approved legacy retirement, a protected Preview
  deployment with the existing isolated key scoped only to that deployment,
  and repointing the existing worker. Those actions remain blocked until all
  competing writers are verified excluded. The new Preview must first prove
  `bindingMatches` and `providerCredential.matches` with paid execution off.
  Separate approval for an exact fresh paid request remains required.
- Recovery plan: stop and reconcile any uncertain acquisition before making
  changes; preserve the immutable receipt and ledger archives. If a new
  Preview or worker fails, disable its paid execution and restore the
  previous protected Preview and pinned worker image after verifying there
  is no active job. Do not remove the retirement fence or reactivate any
  legacy writer while isolated activity is pending or unknown. Reopening the
  legacy account requires a separately approved and reconciled procedure;
  no automatic fence rollback is assumed.
- Full-slate acquisition is not a prerequisite for the first controlled
  single-game test. The existing active panel remains single-game; full-slate
  work follows a successful single-game workflow.
- A read-only check of the existing shared Redis endpoint found both the
  legacy and isolated accounts present with zero account-level pending
  credits. The legacy account has not been retired. The migration snapshot
  matches the legacy day and month totals, and the locally held replacement
  credential matches the isolated account identity. The Preview deployment's
  effective sportsbook credential has **not** been compared.
- The retirement scan incorrectly treated 14 permanent historical V1
  reservation bindings as pending reservations. All 14 read-only metadata
  checks matched permanent run and settlement records with no active
  reservation; this is not independent verification of the archived receipts.
  The local retirement script now accepts a binding only when its permanent
  run and settlement identities match, its receipt reference and cost are
  valid, and the active reservation is absent. Missing, mismatched, uncertain
  or active records continue to block retirement. Local Redis regression
  tests passed; the hosted account remains unchanged.
- Read-only checks found both existing Production deployments and the
  protected Preview deployment still READY, and the existing research daemon
  reports one ready, alive instance using its previous pinned image. These
  observations do not verify every service or an active end-to-end job.
- An attempted read-only Vercel environment command was misinterpreted by the
  CLI and unintentionally created a separate protected project and Production
  deployment. Its deployment file inventory contained only the diagnostic
  script, and its project had no environment variables. The user deleted the
  unintended project; subsequent project and deployment lookups returned 404.
  The existing linked project, Production aliases and worker deployment were
  not replaced. Do not use `vercel env run` for this inspection.

## Hosted coordinator: local implementation history

- The Preview-only hosted coordinator, passkey-backed queue endpoint and
  worker wake loop were deployed as described above. The research worker continues to reject sportsbook
  credentials; the separately configured Preview coordinator handles dispatch.
- Saved-research discovery and ranking follow-ups now use a separate,
  date-bound, cache-only consistency scope. It checks the Preview storage
  binding and retired-legacy fence, and rejects a changing acquisition index.
  It does not provide acquisition authority. The formerly failing synthetic
  follow-up passes locally, including with the existing Preview slate flags.
  These checks assume every paid writer is indexed or retired; a Redis
  sentinel alone cannot stop direct provider calls or old deployed code.
- The active `/ai` operator panel prepares and queues one selected game with
  an exact passkey grant. An uncertain queue response is not retried.
  Background slate preparation can use the read fence without acquisition
  authority; a real-Redis fixture verifies preparation and result reading
  without spending authority. A separate legacy chat workflow now obtains
  hosted event-bound proof for a paid game before batch authorization and
  queueing, and the worker obtains a separate proof for each acquired game.
  However, the active chat route does not call that legacy workflow, and the
  active panel and preparation endpoint accept only one game. Multi-game
  acquisition through the website is therefore **not implemented**. Genuine
  hosted passkey, acquisition, ranking and persistence remain unverified.
- The local cutover archives the legacy account and replaces it with a
  permanent retirement sentinel. Isolated reservations require that fence,
  a V1 event binding, a scoped one-off authorization and atomic budget checks.
  Generic and other-sport reservations using the isolated namespace are
  rejected. Historical accounting is retained, but legacy account readers and
  all legacy paid paths using that account would stop working. Direct provider
  calls bypassing the ledger are not fenced; old deployments and standalone
  writers must be disabled or otherwise excluded before claiming sole
  authority. The expired local pilot launcher is now unconditionally retired
  before it reads the plan, creates reports or starts its credentialed
  runtime. This cannot retire existing copies or deployed code. Read-only
  Vercel inventory still shows at least ten READY deployment records, including
  the existing worker deployment; their individual writer capabilities and
  access are not established. Hosted Redis command compatibility and cutover
  are unverified.
- Activating the fence, changing credentials, and purchasing odds require
  separate approval. Rollback must not reopen a legacy writer while isolated
  reservations are pending or their outcomes are unknown. No hosted changes
  have been made to retire the legacy account.
- Local verification: the final Next.js Preview build, model manifest,
  TypeScript and scoped lint passed. After updating a fixture for the new
  handoff and limiting test concurrency, the combined run passed 677 tests
  with two skipped, including the real-Redis preparation fence case.
  The suites include synthetic fixtures and mocked gates and are not a hosted
  end-to-end purchase proof.
- A new isolated website candidate overlays 63 changed files on a verified
  prior Preview baseline. Its credential-free Next.js build and model manifest
  passed, and its source hashes remained unchanged after the build. Its
  Next.js configuration does not carry forward the old candidate's
  build-time forced-off acquisition flags; deployment environment flags must
  remain disabled until a separately approved safe activation. A local
  `linux/amd64` worker image built from the same staged sources runs as `node`;
  462 image files match the staged worker context, offline imports pass, and
  startup rejects sportsbook credentials. The website candidate and worker
  image were subsequently deployed and uploaded, respectively, as described
  above. This is build validation, not a complete release or security audit.
- Additional focused tests cover separate hosted event proofs and rejection
  of ambiguous event bindings; 98 coordinator, chat and worker tests passed.
  The legacy pilot retirement test also passed. These use synthetic or mocked
  inputs and do not prove hosted spending or recovery.

### Proposed Preview-only cutover, not yet ready for activation

1. Inventory all reachable old Preview deployments, automated jobs and
   standalone writers using the legacy sportsbook credential, including direct
   calls that bypass Redis. Agree on how to revoke or otherwise exclude every
   competing writer and assess the effect on other sports before any change.
2. Verify the actual Redis endpoint and ACLs support the cutover operations,
   reconcile pending and unknown reservations and retained records, bind the
   isolated account to its approved provider identity, and archive the legacy
   account before installing its permanent sentinel. A missing key or
   reservation is not proof of no purchase.
3. On the protected Preview only, set `DEEPSIDE2_ACQUISITION_LEDGER=isolated-v1`,
   `DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE=deepside:odds:coordinator:v1:`,
   and `DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256` to the verified
   existing endpoint fingerprint. Enable
   `DEEPSIDE2_HOSTED_COORDINATOR_ENABLED=true`,
   `NBA_V1_HOSTED_SLATE_WORKER_ENABLED=true`, and
   `NBA_V1_DURABLE_WORKER_SEARCH=true` only after the remaining blockers are
   resolved. Acquisition execution additionally requires
   `NBA_FULL_SLATE_PAID_RESEARCH=true`. Leave `ODDS_AUTO_REFRESH`,
   `NBA_ODDS_AUTO_REFRESH`, `ODDS_ALLOW_PAID_REFRESH`,
   `NBA_PROSPECTIVE_COLLECTION_ENABLED`, `PAID_RESEARCH_PRIVATE_DEPLOYMENT`,
   and `NBA_V1_HOSTED_SYNTHETIC_PROOF` disabled unless their separate effects
   are explicitly reviewed and approved. The coordinator requires its
   authorized `THE_ODDS_API_KEY`; the research worker must not receive
   sportsbook credentials.
4. On the existing single worker, configure
   `DEEPSIDE2_COORDINATOR_WAKE_ENABLED=true`,
   `DEEPSIDE2_COORDINATOR_WAKE_URL` to the pinned protected Preview
   `/api/nba/research/slate-worker`,
   `DEEPSIDE2_COORDINATOR_WAKE_ORIGIN_SHA256` to that origin's fingerprint,
   and matching `CRON_SECRET` and `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS`
   credentials. Preserve existing Preview storage and private access.
5. After establishing writer exclusivity, obtaining separate approval and
   verifying the final exact candidates, deploy privately for a single-game
   test. Multi-game website support is a later phase. Then
   verify free saved-result, queue and restart recovery paths, and observe
   worker health. Stop and reconcile on uncertainty. Only then present a
   fresh, exact game, market, request and credit scope for separate purchase
   approval. Restore prior code if needed, but do not reactivate old spending
   credentials or writers until isolated pending and unknown outcomes are
   reconciled.

## Worker and free preparation: December 26, 2026 ET
- The local passkey client now refuses a hosted test grant when its one-off
  identity is missing or different, its accounting is uncertain or pending,
  or its remaining budget does not cover the request. Focused tests passed,
  including a local browser virtual-authenticator test. This is not a hosted
  passkey or acquisition verification.
- The acquisition coordinator's market-scope helper was moved out of the
  frozen player-model dependency graph without changing its behavior. The
  existing model source manifest verifies unchanged, and the complete local
  live-research pipeline tests pass. This does not resolve cloud dispatch.
- Receipt-index discovery now queues deterministic, no-purchase repricing
  locally through the worker, with custody verification and recoverable saved
  job links, without depending on a website read. A
  collapsed, paginated archive can retrieve individual saved snapshots,
  including earlier games and expired prices, with their original capture
  times and explicit freshness labels. Expired prices remain excluded from
  current rankings. These changes have only been verified locally.
- A subsequent approved Toronto–Orlando execution did not dispatch an odds
  request. Its terminal-issued grant lacked the separate passkey-backed
  one-off test authorization required by the canonical acquisition plan, so
  signing failed during `PREFLIGHT` and the run was marked
  `RECONCILIATION_REQUIRED`. Read-only checks found no dispatch claim,
  acquisition manifest, receipt reference, scope claim, pending credits or
  unknown credits. The provider's zero-credit balance remained 19,766.
  The local paid-dispatch flag has been disabled again. The existing `/ai`
  page exposes passkey sign-in but does not expose the one-off budget approval
  controls; the inspected browser showed a WebAuthn timeout. No paid retry or
  hosted end-to-end result is verified.
- A local, collapsed operator panel reconnects the existing passkey session
  and one-off budget controls, with a six-credit, one-request default and no
  passkey enrollment option. The new hosted flow bridges an exact-scope grant
  to the isolated coordinator; creating a budget alone cannot dispatch a
  request. It has not been deployed or verified against a real passkey.
- The existing local `linux/amd64` image was uploaded without rebuilding to the
  existing private registry. The uploaded index matches the local image digest
  and resolves to the ready amd64 manifest
  `sha256:ff25d15a195ba87cfd2d84ef24cc30327a83142bc7bf4dadb474947bf475eb3f`.
  The prior pinned image remains available for rollback.
- The existing custom-environment daemon was stopped before the prebuilt
  deployment `dpl_5ioKbxB6kniLn3RYGSWhvbzH1Wcn`, then restored to its
  configured single `iad1` instance. It reported ready after deployment and
  again after an explicit instance restart. The queue was empty; recovery of an
  interrupted research job was not exercised. Logs include an extra-certificate
  file warning, so successful live source collection is not yet established.
- Free Toronto–Orlando preparation completed for points, rebounds and assists:
  one proposed event request, estimated six credits and zero paid requests.
  At discovery the provider reported 19,766 credits remaining. The preparation
  expires at 22:00:38 UTC and must be refreshed if stale; an explicit separate
  purchase approval is still required. Verified pricing, ranked cards and
  hosted end-to-end delivery remain unproven.
- The user subsequently approved that exact single request, with no paid
  retries. A fresh preparation remained estimated at six credits and reported
  21 research-eligible players, 19 actionable players, and exclusions for
  unavailable players and insufficient history. Its evidence expires at
  22:17:02 UTC. A new zero-credit observation still reported 19,766 credits.
  No paid request has been made; user approval does not override the existing
  operator-grant and paid-dispatch controls.
- The existing protected website Preview is ready, but the inspected browser
  session requires passkey sign-in. No Production website change was made.

## Worker and free preparation: December 25, 2026 ET

- The original amd64 build timed out while installing npm dependencies. An
  offline install using the existing local npm cache succeeded inside the same
  Linux/amd64 Node base; the staged image was then assembled locally without
  credentials. The image is `linux/amd64`, runs as `node`, and its 450 included
  staged source files match the source manifest. Offline imports and the
  credential-free startup guard passed. An approved upload timed out; some
  layers reached the existing private registry, but no new image manifest was
  created and no deployment occurred. A later hotspot retry reused the image
  and existing layers but failed when Docker Desktop's proxy closed the
  upload connection; the original worker remained running.
- A free Spurs–Knicks preparation reached evidence saving, with 27 successful
  Redis operations, but failed the game-line evidence gate. A separate public
  capture recorded 34 player histories and an official injury report, while
  a team schedule and other ESPN requests timed out and the game projection was
  `INSUFFICIENT_DATA`. This is not a completed acquisition plan.
- Local context collection now retries a transient optional source failure once
  within its existing request budget; collector integrity failures still
  propagate. Focused source-capture and readiness tests passed. This change has
  not been deployed and does not guarantee sufficient game evidence.
- A fresh scoped preparation with that change exceeded the launcher's
  270-second limit and was terminated before producing a plan. Its trace
  recorded 30 successful Redis operations and player-source timeouts; no paid
  request was dispatched. Earlier reusing the execution ID also encountered
  invalid discovery evidence, so a new ID was used for this attempt.
- Player preparation now uses four continuously scheduled slots instead of
  waiting for each batch's slowest player. Focused capture and provenance
  tests pass; this does not establish that live preparation completes.
- The local coordinator accepts an explicit `--markets=` subset on preparation
  and execution. For example, `--markets=player_points,player_rebounds` limits
  the two-region estimate to four credits and avoids collecting full game-line
  contexts. The same scope must be used for both actions and separately
  approved; there is no automatic purchase or silent fallback. Game-line
  markets still fail readiness when their evidence is insufficient. Offline
  tests cover scope validation, player-only readiness, and exact-scope
  authorization after an isolated Redis restart, not a live plan or provider
  settlement. The preserved worker image does not include this change.
- A separate offline framed-publication restart test failed with
  `V1_FINDER_RESULT_INVALID`: its synthetic archive includes candidates with
  null projections, which the restart reader rejects. The writer and reader
  apply different checks. No eligibility or validation safeguard was relaxed;
  this test does not establish that fresh or historical results will publish.
- Free Miami–Boston preparation timed out after public collection, and a
  subsequent attempt encountered Redis timeouts before preparation. Free
  Philadelphia–Lakers preparation reached the game-line evidence gate but
  failed with ESPN summary and profile timeouts. Neither produced a plan or
  dispatched a paid request. The provider's zero-credit discovery matched
  Philadelphia–Lakers and reported 19,766 remaining credits at that time.
- The previous worker image remains ready in the private registry. The existing
  custom-environment daemon was observed ready with one instance. Vercel's
  standard daemon rollout briefly overlaps old and new instances; avoiding
  overlap requires stopping the worker before deployment. Rollback by
  redeploying the retained pinned image has not been tested for this update.

## Local results interface: December 24, 2026 ET

- The five live ranking views default to at most 25 eligible current prices;
  each offers Show all when more qualify. Cards show source-backed player
  identity, matchup and time, receipt-verified price, estimates and expandable
  evidence. Unvalidated research has no qualified tier or score.
- A local browser replay using synthetic duplicated prices exercised all five
  views, Show all, source expansion and refresh. It does not establish a fresh
  sportsbook purchase, a hosted priced result or server-restart persistence.
- The prior preparation timeout remains unidentified: its trace grouped storage
  with other requests. A local diagnostic now distinguishes Redis, Blob and
  other requests without logging credentials or request contents; it has not
  been run against the live preparation. No updated worker image was built or
  deployed.

## First live test preparation: December 23, 2026 ET

- ESPN and zero-credit provider discovery agree on Spurs at Knicks, December 25
  at noon ET. The isolated coordinator's balance and consistency checks passed;
  the provider reported 19,766 credits remaining.
- Free public preparation did not finish: one attempt timed out and another
  terminated in the local Node/ICU runtime. A player response-body timeout fix
  passed local tests but is not deployed; it did not establish game readiness.
- The private cloud worker remains active. Existing receipt-driven repricing
  requires authenticated website polling; a fresh receipt-to-website run and
  daily automation have not been verified. No paid odds were requested.

## Latest local integration

- Completed archive readback now rejects duplicate candidate IDs replacing
  another report entry in both full and presentation modes. Thirty-eight
  focused archive, evidence-refresh and synthetic Finder tests passed, and
  lint passed. Both retained OKC receipt restart tests also passed again
  offline (238 and 240 expired historical candidates); these tests do not
  establish fresh publication or hosted delivery.
- Both retained OKC receipts completed isolated offline crash/restart replay:
  238 and 240 historical candidates, with exact receipt-quote checks and
  compact historical website-session readback. The worker termination and
  index were local test fixtures, not the original hosted incident; no current
  publication or browser delivery was established.
- Player revision `NBA_PLAYER_EVAL_CUTOFF_R2` carries source, runtime, input
  and output bindings. It remains unadmitted for ranking and publication.
  Legacy outputs are not silently reclassified; compact historical website
  sessions retain available bindings. Archived report and full publication
  revision binding are not complete.
- Game-line identity remains unresolved without an authenticated provider
  receipt. Plain or forged supplied event fields cannot enter game-line
  research rankings; visible cards remain research-only.
- A local paid-disabled production build succeeded with TCP egress denied,
  but its bundled player revision scanner embeds the build-machine source path
  and the chat-route trace excludes the model source closure. The build alone
  is not a deployable revision-safe candidate.
- Combined offline integration: 628 passed, one skipped. The separate Node
  suite passed 117 and failed eight, including seven frozen inventory/source
  mismatches and one missing locally pinned Vercel CLI file. Historical
  inventory hashes were not rewritten.
- The full Vitest command did not pass: 6,049 tests passed, 79 failed and 82
  skipped; 70 files failed overall and there was one unhandled loopback error.
  The run denied outbound TCP, which also blocked loopback/browser tests and
  nested sandbox checks. Other failures include closed-gate route expectations,
  source-pinned historical fixtures, missing artifacts and tests collected by
  Vitest that use a different runner. Not every failure has been resolved.
- After correcting the synthetic schedule and player-resolver fixtures, the
  focused Finder/chat evidence tests passed four cases, and the retained trial
  identity-quarantine tests passed two. The synthetic Finder pipeline passed
  all 22 cases after its context snapshot supplied the required `missing`
  array. The earlier omission caused context construction to throw. Its
  ranking expectations now explicitly require the unadmitted R2 probabilities
  to remain blocked. These mocked-context tests do not establish genuine injury
  availability, model admission or hosted research delivery.
- The cross-store writer gate remains closed, old hosted writers are not proven
  drained, and no durable hosted scheduler is configured. No new deployment or
  paid request was made.

## Preparation and verification: December 17–18, 2026 ET

- Deployed private Preview: `https://deepsidee-lfs0bpxfr-deepside.vercel.app/ai?sport=nba&date=2026-12-18`, deployment `dpl_29XCkXh3WTAekQWZMZ7oaoVFoKdB`, target `preview`, READY, with Vercel authentication and deployment protection. This is not Production.
- Hosted passkey verification passed on the corrected Preview with a virtual authenticator: enrollment returned `200 {"enrolled":true}`, activation began and returned `{"authorized":true}`, and `/api/nba/operator-session` returned the research-only session for this hostname.
- Hosted refresh/restart verification passed on the corrected Preview: after browser reload, `/api/nba/operator-session` remained authorized for the same origin and the search/manual-acquisition controls remained available. The 15-market first-game plan returned `estimatedCredits: 30`, `estimatedRequests: 1`, `providerAvailable: 3860`, and `PAID_RESEARCH_UNAUTHORIZED` until a separate passkey acquisition grant is approved. No odds purchase occurred.
- Live acquisition reconciliation: the authorized OKC–Charlotte dispatch was followed by a second, **unauthorized** request incorrectly treated as cache-only recovery. The observed ledger charged 30 credits for each and rose to 60 daily and 252 monthly. Read-only inspection verified both retained receipt hashes, event bindings, HTTP 200 responses and settlement evidence; each receipt records 26 credits, so the difference from ledger charges remains unreconciled. Both receipt indexes remain `INCOMPLETE`; publication and current quotes are unverified. A 504 preceded recovery. Reported failures include `V1_BUNDLE_NO_PUBLISH_CAPTURE_RECONSTRUCTION` and `V1_CHECKPOINT_ARTIFACT_INVALID`. The virtual browser authenticator was removed and its session revoked, but server-side test credentials were not verified removed; the personal passkey is unverified.
- Clippers–Miami: ESPN game `401910134` is at `2026-12-19T01:00Z`; The Odds API lists that matchup at `2026-12-19T00:10Z`. This remains a hard identity mismatch and is not mapped or substituted. Local changes support partial-slate planning with explicit exclusions and subset binding; focused tests also block complete and partial plans exceeding the 300-credit cap. Browser disclosure before approval and the actual remaining slate are unverified.
- Local safety changes reject misplaced cache-only flags and conflicting NBA paid authorization, and block direct hosted acquisition within a cache-only context. These changes are not deployed and do not implement a cumulative limit across separate authorizations. Paid acquisition must remain stopped.
- Local one-off test authorization now binds a passkey-approved credit/request cap to a persistent shared-ledger identity across hosted replans. Pending or uncertain outcomes and overages block subsequent reservations for that identity. Focused Redis and normal-search tests pass, but genuine hosted enforcement and browser passkey verification remain untested. A provider charge can exceed an estimate and already-dispatched requests cannot be recalled.
- Local receipt-index recovery and website publication/recovery now enter a cache-only scope themselves; focused tests reject a nested paid authorization. This is defense in depth, not proof that every independent provider transport is guarded or that the deployed Preview has these changes.
- The standalone local dispatcher now rejects real dispatch unless explicitly enabled, and test-mode dispatch accepts only the synthetic test credential. It retains separate local authorization and is not covered by the hosted one-off test budget. Its cache-only, dispatch-gating and shared-budget tests pass locally.
- A local Preview-operator-only execution receipt lookup reads the signed execution plan to map an execution ID and slate date to its run IDs, without starting research or dispatching odds. The existing per-run receipt lookup must then independently verify each receipt; a run ID alone does not establish settlement or freshness. The execution lookup is not deployed.
- The local environment does not contain the private Blob token or all discovery signing settings required by the existing signed-plan reader. Both receipts were inspected through separate authorized read-only infrastructure; complete reconstruction and historical publication remain unverified.
- Both purchased OKC–Charlotte receipts were retrieved read-only from private storage and replayed offline with the corrected selected-book provenance. Each receipt produced two identical fresh-process results: 238 and 240 player-prop candidates respectively, with zero timestamp mismatches. Four game-line markets remain outside that replay; the expired results are historical, unpublished, and not verified after an interrupted genuine run. No provider requests or hosted writes occurred.
- Both genuine replays were repeated successfully after the later quote-selection fix; the candidate counts and zero timestamp mismatches were unchanged.
- Eight isolated synthetic crash-recovery tests and seven receipt/replay tests pass after fixing the test harness. Receipt, index and settlement records show 26 credits each; the previously observed 30-per-run ledger charges remain unreconciled.
- Local Preview worker changes add leased preparation and execution jobs, with separate approval for paid execution, plus cache-only background discovery with signed, scope-bound checkpoints and synchronous delivery-time revalidation. Legacy discovery jobs without the full filter fail closed. Permanent queue registries detect lost or corrupted active queues; bounded migration of legacy jobs requires Redis Lua `SCAN` support and old workers to be drained. Isolated Redis tests cover interruptions, migration and selected transient preparation failures. No scheduler is configured or active; hosted continuation and migration compatibility remain unverified.
- The Preview packaging script now requires the worker and discovery sources and their built route. It removes cron configuration and labels its output staged, not operationally verified; a successful build does not provide a scheduler or authorize deployment.
- Cross-store atomicity remains unresolved: Preview-scoped acquisition indexes and queue state cannot be atomically checked with shared-ledger claims, and receipt archives and eligibility are separate. A new claim could appear between reconciliation and checkpoint publication. Delivery-time revalidation is not proof that this race has been eliminated.
- A local conservative consistency gate now blocks current discovery and ranking paths while cross-store consistency is unproven. This prevents unsafe delivery but also means those gated paths are not operational. Focused isolated Redis race and restart tests passed, confirming the gate remains closed; they do not prove a universal writer fence.
- Local NBA pricing now rejects invalid American prices and malformed probability triples rather than calculating implied probability, no-vig comparison or EV from them. The pricing, projection and admission suites passed 82 tests. V2 readiness now distinguishes its historical aggregate gate from unproven prospective model calibration and reports the metrics from the actual retained report; nine focused V2 tests passed.
- Normal-search request handling now derives player/game market filters from explicit query terms when the user has not selected markets, and preserves that scope during preparation and recovery. Unsupported period or attempt queries fail closed rather than substituting full-game markets. The focused filter/request suites passed 86 tests; actual website integration remains unverified.
- A public-only local capture on December 18 archived all 12 individually requested games under `/private/tmp/deepside-dec18-public-vTzuq9`; game `401910139` initially failed with `NBA_PUBLIC_PREPARATION_FAILED` and succeeded on a later diagnostic retry, without an established original cause. Two captured games recorded an unavailable public source, and some players had no history logs. All captures expire five minutes after observation and require refresh; these are neither hosted preparation nor proof of readiness. The capture reported zero paid requests and no shared-storage writes.
- A sequential archive audit verified all 12 capture hashes. The 425 unique roster players have 425 verified profiles and 423 history records, of which 413 have logs. The latest captured official injury report contained 123 matched and two unresolved rows; two ESPN game logs returned HTTP 500. Context summaries were bounded to 15 games per team. These captures contain no player-prop prices and do not validate probabilities or EV.
- The sequential public capture, including its retry, spanned more than five minutes, so it did not demonstrate that all 12 games can be kept simultaneously fresh. A bounded concurrent refresh and the hosted scheduler remain unverified.
- An isolated Redis run passed 148 consistency, restart and worker tests, and 80 tests covered broad-game query clarification. The worker now handles preparation as well as execution when run locally, but no hosted scheduler is configured and the cross-store consistency gate remains closed.
- The source-bound evidence suite passed 34 tests; four targeted synthetic single-game refresh cases also passed. This is local regression evidence, not proof of a hosted fresh-odds workflow.
- The website recovery unit suite passed 31 tests, including nested paid-authorization attempts during cache-only recovery and publication. These mocked-path tests do not establish that every independent raw provider dispatcher participates in a universal fence.
- A local NBA paid-dispatch barrier now blocks the general odds client and standalone dispatcher while consistency is unproven, without blocking verified cache hits or free-event paths. Focused barrier and other-sport regressions passed, but broader tests still fail and earlier free-event discovery can update provider-balance accounting. Hosted V1 and external writers do not yet share a universal fence.
- The direct hosted V1 acquisition transport now also checks the closed gate before discovery, authorization, diagnostics or storage, and rechecks immediately before dispatch. Synthetic prepared/unprepared tests show no side effects; existing cache-only behavior is retained. This is a local barrier, not cross-writer participation or a safe migration. External writers and pre-existing in-flight operations remain unproven; no scheduler is configured. Focused local suites passed 36 tests; scoped lint passed. A wider run passed 75 tests and failed one snapshot-discovery player-coverage expectation. Three Redis-gated suites collected but skipped 65 tests because isolated Redis binaries were unavailable. Project TypeScript reported errors in `v1MarketCoverage.ts`.
- With the supplied isolated Redis binaries, 99 hosted acquisition/worker tests passed. Direct receipt capture now also checks the closed gate, and direct slate acquisition checks it before authorizing or transitioning a ready job. Explicit publication-only recovery remains separate. Concurrent direct acquisition attempts left a synthetic queued job unchanged across a Redis restart; these barriers are not a universal fence. The source-based writer and migration inventory is in `docs/nba-cross-writer-consistency-inventory.md`. Independent legacy scripts, old deployed writers and cross-store archive/ledger ordering remain unproven; the gate remains closed and no scheduler was enabled. A wider receipt/ledger run passed 104 tests and failed five canonical-plan fixture tests at grant verification before receipt capture.
- The five canonical-plan fixture failures were corrected by binding synthetic one-off authorization to the synthetic grants; the canonical-plan and receipt-boundary rerun passed 16 tests. This changes neither the real authorization policy nor the closed gate.
- Offline plan-route and preflight tests passed 21 cases with no raised cap: uncached 1/5/10/15-game, 15-market scopes estimate 30/150/300/450 credits. The 15-game plan is blocked; separate disclosed 10- and 5-game proposals remain unauthorized and subject to fresh budget and eligibility checks. The route's rate-window `batches` count is not separate approval. No full-slate acceptance ran.
- Final selected offline planning, receipt, ledger and direct-gate component run passed 133 tests, including isolated Redis. Scoped lint reported no errors and one unused-import warning in `v1FullSlateExecutionCoordinator.ts`; the workspace-wide TypeScript errors in `v1MarketCoverage.ts` are outside this work.
- Follow-up barrier validation passed 102 focused tests and nine isolated process-interruption tests. Subsequent fixes for 300-credit test scopes, client mocks, cached-plan fixtures and price selection passed an independent 84 tests across the previously failing suites and provenance checks. The unmocked saved-session follow-up still receives a 503; operational readiness remains unproven.
- Operator passkey and client suites passed 14 local tests; they do not verify the user's personal hosted credential or removal of any hosted test credentials.
- Operator-session status now distinguishes a verified missing session (401) from unavailable configuration or storage (503), and the UI offers a retry instead of presenting an outage as an invitation to re-enroll. Malformed or platform-generated 401 responses are treated as unavailable; a nonresponsive status request is stopped after ten seconds. Sixty-seven focused tests passed. A loopback-only browser check confirmed the unavailable state, retry and timeout; inactive/active responses were simulated. This did not verify a hosted personal passkey, actual passkey enrollment, or a paid authorization.
- The full synthetic single-game bundle suite had 69 passes, one skip and one failure: a saved-session chat follow-up expects 200 but receives `V1_ACQUISITION_CONSISTENCY_UNPROVEN` (503). The fail-closed gate is intentional, but the normal follow-up acceptance test remains unmet.
- ESLint on that integration test file also reports two pre-existing `prefer-const` errors and two unused-variable warnings; these are separate from the consistency failure.
- Ranking-snapshot and research-delivery regression suites passed 66 tests locally, including odds restrictions and freshness behavior. This is not a genuine or hosted ranking verification.
- Player-prop coverage now requires identity-matched candidate evidence for every quoted player; legacy aggregate-only coverage no longer establishes completeness. Forty-five focused coverage and discovery tests passed. This is synthetic coverage evidence, not proof of genuinely researched or calibrated plays.
- A later 15-market audit found that ranking could admit a mismatched player/game market contract, and game-line identity admission could rely on display strings alone. Local changes reject mismatched contracts and require matching source-bound game/team/tipoff proof; the bridge can construct proof from an ESPN scoreboard and a uniquely matching supplied provider event. Provider-event provenance and genuine hosted game-line publication remain unverified. Negative totals and conflicting moneyline/spread team selections now fail closed.
- The player engine now excludes game-log dates at or after evaluation, and normal-distribution probabilities are withheld for nonpositive lines. The effective cutoff is carried through provisional and forward output. This does not prove when a final result became available. The unchanged `NBA_MODEL_V1` label does not distinguish this source revision; frozen source-closure/exact-replay checks may reject old outputs, and version-only diagnostic evaluation could mix revisions. Do not start a new frozen collection or pool revisions until source-bound revision isolation is established. Preserve all old archives and frozen sources.
- Final mixed website/ranking/recovery regression: 240 passed, two skipped and one failed; the saved-session follow-up still receives the intentional `V1_ACQUISITION_CONSISTENCY_UNPROVEN` 503. A combined model, bridge, identity and game-market run passed 230 synthetic tests, and 12 isolated Redis/process recovery tests passed. No genuine 15-market website publication or model calibration was established.
- Framed-bundle and archived-batch tests passed 20 cases with one skipped; this does not establish restart recovery of the unavailable purchased receipt bundles.
- The candidate-preparation script now stages all paid and automatic collection flags disabled, including full-slate paid research. An offline, credential-free staging attempt failed at the Vercel CLI dry-run authentication check before building or uploading; no candidate was produced or deployed. Enabling paid acquisition later requires separate authorization and an operationally verified release.
- The combined local worker, authorization and dispatch suites pass 366 tests. A webpack verification build also passed with paid paths disabled and no provider key supplied. These fixture tests and the build do not establish hosted execution, genuine receipt recovery or deployment readiness.
- A later local webpack build also passed with outbound networking blocked and the paid flags explicitly disabled. Next.js loaded the workspace `.env.local`; the build does not verify a credential-free staged artifact. Its isolated build output was removed afterward.
- Hosted logs confirm the original chat request hit Vercel's 300-second runtime timeout. A trace lookup returned not found, so its slowest stage is unknown. Later diagnostics show Finder reported `V1_BOUNDED_FINDER_SCOPE_UNSUPPORTED` and capture reconstruction reported `V1_CHECKPOINT_ARTIFACT_INVALID`; an earlier recovery reported `V1_SLATE_EXECUTION_PREPARATION_EXPIRED`. These later errors do not establish the original timeout's precise cause.
- A local 12-game, 15-market simulated-provider coordinator test completed initial publication, but failed restart readback: four games remained available instead of twelve after approximately 477 seconds. The fixture uses a separate `redis-cli` process for each Redis command, so its timings do not establish hosted latency; its results do not prove data loss or justify relaxing freshness checks. Reliable full-slate delivery within the freshness window remains unverified.
- In that profile, 3,040 Redis evaluations totaled 274.8 seconds and 1,019 local archive writes totaled 69.9 seconds; these measurements overlap and include fixture transport overhead. Finder stage median was 27.2 seconds with simulated transports. Neither number establishes hosted latency or pure model CPU time.
- The local performance fixture now uses a persistent Unix-socket Redis connection rather than starting `redis-cli` per command. Focused tests verify pipelined ordering, Redis errors and AOF restart. The 12-game workload has not yet been rerun with this transport; neither its prior timing nor future fixture timings represent hosted latency.
- A one-game, 15-market isolated coordinator test with the persistent transport passed normal chat-route delivery and Redis restart readback in 38.6 seconds overall, with synthetic public and odds responses and no TCP attempts. The Finder span was 17.9 seconds; 246 Redis evaluations totaled 0.85 seconds. These overlapping measurements do not measure hosted or real-provider performance, browser behavior, or genuine receipt recovery.
- Hosted normal search reached the NBA chat route and correctly failed closed: no paid odds request was made. It identified `401910134` (LA Clippers at Miami Heat) as `START_TIME_OR_DATE_MISMATCH`. Zero-credit provider discovery found the provider event for that matchup at `2026-12-19T00:10Z`, while ESPN schedule data lists game `401910134` at `2026-12-19T01:00Z`.
- First genuine single-game candidate: OKC Thunder at Charlotte Hornets, ESPN game `401910133`, provider event `a62f407f6e1208dcff81d624346911e9`, provider start `2026-12-19T00:10Z`. The hosted exact-cost UI reports 6 credits and 1 request for the three manual markets Points, Rebounds and Assists. The 15-market plan estimates 30 credits for this game (15 markets x 2 regions); this is a pre-approval estimate, not a signed charge or acquisition.
- December 18 slate public evidence: 12 scheduled games were discovered by public ESPN scoreboard data. Individual strict evidence captures passed for game IDs `401910133`, `401910135`, `401910139`, `401910136`, `401910137`, `401910138`, `401910134`, `401910140`, `401910141`, `401910142`, `401910143`, and `401910144`. The Lakers–Timberwolves capture preserves one 500 gamelog response, and Houston–Memphis preserves one 500 gamelog response; Utah–Boston, Minnesota–Lakers and Minnesota–Memphis also retain unresolved injury identities. These captures are historical after each five-minute validity window, contain no paid odds requests and must not be presented as live results.
- The next synthetic browser candidate is `/private/tmp/deepside-private-preview-5wv6yZ/source`, SHA-256 `616bde324c8f7f3354e7060d9a4f822ec783ab57874fe17c2b2a95ec0384b201`. It passed network-blocked build, PDF bundling and typecheck and is scoped to `2026-12-18:401910132` only for synthetic browser verification. It has not been deployed and must not be treated as a live acquisition or hosted result.
- Realistic eight-book, 20-player, 15-market browser verification reached successful publication 30 seconds after Finder began and completed in approximately 31.8 seconds of Finder, 2.6 seconds of finalization and 3.2 seconds of publication. It did not complete the browser harness's later refresh/restart wait within the bounded run. Separate framed recovery and website-readback tests passed: 47 tests across receipt matching, framed recovery and restart readback; 36 source-binding and schedule tests also passed.
- Candidate pricing is now collapsed to one projection per player-market-line-side across bookmakers. Alternate-line calculations and cross-book threshold evidence remain receipt-backed and complete. The best quoted odds and sportsbook are retained per side; no odds are fabricated and no paid purchase occurred.
- As of 21:02 ET, Atlanta–Denver has passed the no-purchase pregame cutoff. No Atlanta–Denver refresh or paid odds request was made. The retained evidence and prior receipts remain historical, and no live result can be claimed.
- A realistic 20-player, 15-market, eight-book isolated fixture reduced per-candidate Finder processing from approximately 240 seconds to approximately 25 seconds by collapsing identical player-market-line-side research across bookmakers. The best posted price remains the candidate quote, while alternate-line and cross-book threshold analysis retain the complete prop set. A publication-stage run completed and preserved the exact best-book candidate identity; a later rerun was blocked safely because the synthetic fixture crossed its pregame cutoff.
- The next exact candidate is staged at `/private/tmp/deepside-private-preview-gffWog/source`, SHA-256 `862777ecffb7d3d2889664ce5925b72177ccd556608a4ad8d7348c90406f93bf`. Its network-blocked build, PDF bundling and typecheck passed. It has not been deployed. Focused receipt, framing and recovery tests passed; a genuine hosted or paid test remains required.
- Atlanta–Denver only: candidate SHA-256 `ed7c6b52541f1e63732bf9f6f65aa706ddc7d8b146f1916cdf3c9d1a7fffeb06` passed a 20-player, 15-market simulated browser fixture with passkey authorization, rankings, refresh and restart under a 128 MiB V8 old-space limit. A larger eight-book fixture failed: Finder took approximately 260 seconds and publication rejected expired evidence. A later game-scoped candidate `c2ba84a7c536554ffafa565d1dbcd9c7475e4fd51011334acb6614b8f268f709` passed network-blocked build, PDF check and typecheck, but the larger fixture still failed with expired evidence after Finder took approximately 240 seconds. Framed recovery then reported `V1_FRAMED_COMPLETED_READBACK_NOT_READY`. Neither candidate has been deployed. Synthetic tests do not establish genuine workload size, freshness or hosted operation.
- Two existing Atlanta–Denver purchases cover all 15 markets but had no current retained quotes at the last check. Their receipts contained 3,418 and 3,383 outcomes. The read-only planner estimated 30 credits for a two-region refresh; this is not a signed plan or guaranteed charge. Public evidence, provider balance and discovery must be refreshed before a separately approved acquisition.
- The latest private Preview is `dpl_9QuwVukVvsuaeQcXfXFo24dpRXgK`, at [deepsidee-ptswhji89-deepside.vercel.app/ai](https://deepsidee-ptswhji89-deepside.vercel.app/ai). It is READY with Vercel authentication required. Its hosted NBA filter showed all three games, selected by default, and single-game selection worked. Operator passkeys are hostname-bound; the user confirmed enrollment and activation on the new hostname. Genuine hosted result delivery has not passed.
- Public-only archives were prepared separately for Portland–Indiana, Dallas–Philadelphia and Atlanta–Denver, with player, team, injury and game-line context. They are historical after their individual five-minute cutoffs, approximately 03:41 UTC on December 17; they must be recaptured and validated before use. Three players had no usable game logs and one injury identity was unresolved.
- At 04:19 UTC, a verified zero-credit response using a local provider credential listed Dallas–Philadelphia and Atlanta–Denver but not Portland–Indiana. The credential has not been independently bound to this Preview's runtime. Missing provider mapping is not proof that the game or its markets will never be listed.
- A fully uncached three-game request for 15 markets in two regions has a 90-credit theoretical maximum. This is not an executable exact estimate: current event mapping, retained coverage, ledger state and the hosted provider balance must be verified immediately before a scoped authorization. No additional odds were purchased.
- Locally, single-game and normal full-slate preparation retain signed, verified missing-event observations and retry discovery only after their freshness window; uncertain dispatches remain fenced. Isolated Redis tests cover restart, concurrent retries and changed event IDs. The chat route and client pin relative-query dates across midnight. Full-slate rediscovery is bounded to three refresh generations, not an unattended daily scheduler.
- A synthetic coordinator test published all three games for a 15-market scope and exercised game-line searches, the 25-result limit, price/classification safeguards and Redis restart. It did not establish player-by-player market coverage, start from the actual browser or use genuine odds. An earlier attempt queried “today” against a fixture whose scheduled games were tomorrow ET; the test now uses its explicit fixture date instead.
- A separate isolated three-game, 15-market browser test passed normal search, server-verified virtual passkey enrollment and authorization, replay rejection, all 45 game/market coverage entries, ranking controls, refresh and server restart. It made exactly three synthetic quote dispatches under an exact 90-credit synthetic consent; no genuine provider odds were requested. This does not establish hosted operation or repeatability when evidence and quotes expire.
- The deployed private Preview was built from candidate source SHA-256 `9210eaa7958e06ba721dcc676da99ffa38b9dc5aaab7e834495f0a208f5b60e9`. Its network-blocked production build, bundled PDF check and typecheck passed. Automatic collection remains disabled; scoped slate acquisition remains gated by server-verified authorization and the existing credit controls.

The following observations and tracker entries are historical unless explicitly dated otherwise; older Preview links, flags and open failures do not describe the latest deployment.

## Earlier hosted Preview verification

- The latest protected Preview is [deepsidee-7odp6ihky-deepside.vercel.app](https://deepsidee-7odp6ihky-deepside.vercel.app), deployment `dpl_5tPfvhJvyiqFDaxnDaBvrjmD7vqF`, READY with Vercel SSO protection enabled for all deployments. The Preview paid-research flags remain false. Its isolated source passed a webpack production build and typecheck; the research-only operator session was activated without paid authority and survived refresh. Production was not changed.
- A normal natural-language search for December 8, 2026 automatically discovered retained research without manual run IDs. The hosted page returned 975 archived candidates, displayed 927 after the -600 odds floor and duplicate filtering, and displayed 448 with LOW THRESHOLD. BEST, MOST LIKELY, BEST VALUE and LOW THRESHOLD responded; reloading restored 927 rows. Cards exposed projections, probability estimates, captured EV, explanations, source links and explicit limitations. The first card showed `EXPIRED`, `UNVALIDATED`, an unverified opponent and partial/low supporting evidence; its expanded details linked to ESPN injury and game-summary sources and disclosed missing availability/research coverage. The page reported zero currently eligible selections, no validated probabilities or EV, and no validated betting tiers. The specifically named 575-candidate run was not separately verified in this hosted check.
- The current-day natural-language query “Best NBA plays today” now returns `NBA_SLATE_PREPARATION_INCOMPLETE` before any quote request because the estimate exceeds the unchanged 300-credit allowance/batch ceiling and paid research is disabled. The response explicitly says **“No quote request was made.”** No sportsbook acquisition occurred. The previous `V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_TOO_LARGE` failure is no longer the observed blocker. The deployed source contains the bounded compressed-blob handling fix; hosted logs did not independently confirm that a particular oversized snapshot was compressed.
- The private content-addressed blob store compresses logical snapshots above 32 MiB while retaining the original SHA-256 key and returning verified original bytes on read; decompression is bounded by the existing 64 MiB restoration limit, secret checks run before compression, and legacy raw blobs remain readable. Focused preparation/blob tests and local build/typecheck/lint passed before deployment. This fix does not bypass preparation, freshness, source-integrity or paid-acquisition guards.
- The 15-game synthetic workflow delivered all games, but its aggregate diagnostic artifact showed 14 completed `PUBLISH` events and an unmatched start; the associated durable publication was found, but the old event cannot be mapped confidently or retroactively marked successful. The diagnostic timeout test proves a completion-write timeout can leave an `unknown` start while delivery succeeds, but it does not prove that was the cause of the historical event. The local browser verifier now retains unknown events with their run/attempt IDs and checks for a corresponding durable-publication record in future runs. Hosted full-slate execution, paid refresh, current ranking delivery, and prospective validation remain unverified or approval-gated.

The local, disabled-by-default `NBA_V1_SLATE_SEARCH` path connects operator searches with explicit verified player-market filters to the execution coordinator. It binds the date, query and markets to the signed plan; paid acquisition requires an exact terminal-approved grant, and cancellation or a mismatched scope does not dispatch. An isolated two-game test uses the website request helper, actual chat handler, shared ledger, V1 custody, Finder and publication with simulated providers and broker approval; it is not an actual browser or hosted test. The default all-market search remains explicitly blocked in this experimental path: mixed-market game-line publication has synthetic coverage, but complete all-market browser and large-slate delivery have not passed. Do not enable the path for operational use. Historical discovery remains available with the flag disabled. No deployment or paid odds acquisition was performed.

In earlier simulated production-component workloads, two, five and ten games completed; only the two-game case initiated through the website request helper. A 15-game test published 11 games and left four ready with `V1_SLATE_EXECUTION_RATE_WAIT`; its approximately 305-second duration also exceeded the hosted route's 300-second limit. Local changes now support a separately signed batch grant with an explicitly approved expiration of at most 180 seconds, bounded by the signed preparation expiry. Acquisition remains sequential and rate-limited, while publication uses four workers with renewable game leases. The browser now retains the exact pending search and execution ID, but not the grant, to resume the same execution; server-side authorization retains its original expiration. These changes do not extend a one-run grant, change spending limits or establish hosted readiness.

With the batch grant and parallel publication, isolated 5-, 10- and 15-game production-component workloads completed all games and verified Redis restarts without duplicate simulated acquisitions. The 15-game test took approximately 265 seconds overall on the local fixture. These workloads used only player points and invoked the coordinator directly before checking the chat route; they were not hosted performance or browser tests. The two-game request-helper and chat-route workload also passed with the batch grant. Focused isolated tests cover the exact grant scope, expiration, retained authorization, concurrent execution and lease renewal.

An isolated two-game, 15-market test restored a completed synthetic slate through the actual browser and Next backend, without sending a grant on resume, then verified successful rankings revalidation after browser refresh and Next server restart. It did not initiate preparation or acquisition in the browser; it is not a hosted or live-provider test. The browser's all-market initiation guard remains in place. A later ten-game all-market run took approximately 289 seconds, close to the five-minute freshness window and 300-second hosted route limit; reliable full-slate freshness and a 15-game all-market workload are not established.

An isolated source-copy candidate, with only the all-market initiation guard relaxed for the test, completed empty-session two-, five- and ten-game, 15-market browser searches with simulated providers and broker approval. The two-game case reloaded during acquisition and recovered without a second simulated dispatch for either event; BEST, MOST LIKELY, BEST VALUE and LOW THRESHOLD were exercised, and rankings were revalidated after refresh and server restart. A busy game lease exposed a recovery race, now handled by bounded exact-execution rechecks without resending the grant or repeatedly rediscovering published research; uncertain acquisitions are not automatically retried. The ten-game run took approximately 249 seconds on the local fixture. These checks do not establish hosted performance, live research, complete classification validation or 15-game all-market execution. The workspace guard remains in place pending the required verification.

The corresponding empty-session 15-game, 15-market synthetic browser request estimated 450 credits and was blocked before authorization or any simulated odds dispatch by the unchanged 300-credit ceiling. Subsequently, the user authorized a 450-credit limit **only in an isolated synthetic source copy and ledger**. The production limits remain 300. In repeated isolated attempts, all 15 games reached publication and the initial globally ranked research cards appeared, with 15 distinct simulated provider dispatches. The full browser acceptance test still failed: changing ranking modes did not receive a revalidated response within 30 seconds; refresh and restart after that step were not verified. Another run returned only seven games as current after evidence or quotes expired. These results do not prove reliable 15-game freshness, all-market coverage, hosted runtime or deployment readiness.

Local changes overlap bounded game publication with sequential authorized acquisition and retain the exact globally ranked prefix in the initial response, avoiding an immediate redundant ranking reload. Full server revalidation remains required for sorting, pagination and recovery; expired selections are still excluded. Large responses now preserve all game coverage entries rather than truncating them to 12. The all-market workspace guard and disabled-by-default slate flag remain in place pending full acceptance. The local synthetic run's timing and Redis transport are not evidence of hosted performance.

Publication readback now consumes the independently approved, hash-verified temporary artifact spool rather than downloading the same Finder and plan artifacts again. The registry binding and freshness are checked again after consumption. Focused publication tests passed, and isolated empty-session all-market browser tests passed for two, five and ten games, including ranking controls, refresh and restart. In two subsequent 15-game attempts, initial results reported 15 games, but MOST LIKELY revalidation did not respond within 30 seconds. On the instrumented attempt the ranking request was sent after approximately 278 seconds, leaving little of the unchanged five-minute freshness window. The 15-game acceptance test remains failed, and the 300-second hosted chat limit remains a separate unresolved risk. The latest local read-only shared-ledger probe could not find matching existing credentials; retained coverage, remaining credits and an executable live cost are still unknown. No paid request or deployment was made.

The approved Finder document and plan are now reused within that same verified read, avoiding a second Finder-document decode without caching approval across requests. A focused test confirms one decode, and the isolated two-game browser workflow passed again. A new 15-game attempt still failed: a ranking revalidation returned HTTP 503 with `NBA_PREPARED_CAPTURE_REQUIRED` recorded during discovery. That code also covers invalid evidence, so it must not be treated as expiry without verification. The existing macOS Keychain entries were readable, but the stored URL was not a valid HTTPS URL matching the read-only utility's required endpoint; the ledger check remains deferred. No credentials were printed or changed.

If that evidence error occurs after the previously stored publication deadline has actually passed, readback now reports the publication as stale; before the deadline it remains an integrity failure. Focused tests cover both cases. The final isolated two-, five- and ten-game browser tests also require every game's coverage to remain current through ranking changes, LOW THRESHOLD, refresh and server restart; all passed. A further 15-game attempt again reported 15 initial games but timed out after 30 seconds waiting for MOST LIKELY revalidation, approximately 306 seconds after search initiation. Full 15-game freshness, hosted execution and Preview readiness remain unproven.

Ranking delivery now avoids building a second, unused full-slate ranking summary and indexes candidate lookups while preserving the independent publication read and normal ranking calculation. Focused tests compare ranking-page output for every sort before and after the change, including expired quotes. A compact signed snapshot is not yet safe to substitute for revalidation: the stored publication deadline does not alone cover individual prepared-history expirations, availability transitions and model-context/source freshness. A snapshot would need independently approved bounds for those inputs and registry revisions, and equivalent dynamic ranking behavior. No snapshot is used as current evidence.

An isolated 15-game retry with the first ranking optimizations did not complete: synthetic acquisition authority became unavailable and several completed publications became stale. The browser test waited for completion rather than recognizing the partial response; the harness now fails promptly on a terminal incomplete response and records stage timings from the isolated ledger. These are local synthetic results, not hosted performance or evidence of live provider costs.

After removing the redundant initial ranking summary as well, the isolated all-market browser workflows passed again for two, five and ten games, including the two-game interruption, ranking controls, refresh and restart. In the ten-game run, recorded Finder stages totaled approximately 90 seconds and publication stages approximately 41 seconds; these are overlapping per-stage durations, not elapsed wall time. Some diagnostic writes timed out under local load, so the recorded aggregates are incomplete.

A subsequent 15-game retry completed all 15 recorded Finder and publication stages and initially displayed current results, but a game had become stale during ranking revalidation. The test failed its complete-current-coverage assertion after approximately 320 seconds; refresh and restart acceptance were not reached. Recorded Finder stages totaled approximately 155 seconds and publication stages approximately 90 seconds, overlapping and with some diagnostics missing. This exceeds the hosted chat route's configured duration and does not establish a reliable 15-game workflow.

The durable coordinator can resume checkpointed work, but the normal execution call still runs within the chat route's 300-second limit. Next.js `after()` uses the same route duration and does not provide a durable worker or automatic redelivery. A separately scheduled, authorized worker and progress/recovery path must be verified before claiming that long-running hosted execution is independent of the request.

The chat route awaits saved-research recovery before planning, then prepares public evidence for each selected game before creating an execution job. Either stage can exhaust the hosted request budget before worker dispatch; a 504 alone does not identify which stage timed out. The configured 300-second route duration does not establish the deployment's effective platform limit. Hosted progress polls trigger only the requested queued execution through `after()`; polling must continue to trigger further steps, and the callback can be interrupted. The standalone worker is local-only and refuses Vercel. No independent hosted planning or execution worker is established here, and no cron or recurring operation was enabled.

A local worker foundation now persists signed job scope, queue state, per-game failures and fenced worker leases. It advances one game acquisition or publication per step, prioritizes authorized acquisitions before publication, and preserves uncertain acquisitions for reconciliation. The local process entry point is disabled unless `DEEPSIDE_LOCAL_NBA_WORKER=true` and refuses execution on Vercel. An isolated two-game, 15-market test launched the actual worker and coordinator in a separate process with simulated providers and storage, killed it after an eight-candidate Finder checkpoint, and confirmed that the restarted process read that checkpoint, completed both games and made exactly one simulated dispatch per game. It took approximately 159 seconds, including the lease-expiration wait; it did not begin from a website request and is not hosted performance evidence.

An isolated source-copy browser test subsequently started a two-game, 15-market search from an empty session using the opt-in worker path and a simulated approval broker. Both games reached publication; BEST, MOST LIKELY, BEST VALUE and LOW THRESHOLD revalidation, an acquisition-time browser refresh and a Next server restart passed, with one simulated dispatch per game. A repeat also verified the worker's progress response and visible game counts. Preparation took approximately 3 seconds, execution and initial delivery 29 seconds, and individual ranking requests 3–5 seconds in the first local fixture. This test did not interrupt the worker process and does not establish hosted performance or complete all-market acceptance.

The same isolated worker/browser checks passed for five and ten games. Preparation and execution-to-delivery took approximately 9 and 70 seconds for five games, and 34 and 162 seconds for ten; ten-game ranking requests each took approximately 13–14 seconds. The tests checked the requested 15-market scope and published game counts, but do not independently establish complete player-by-player market coverage or hosted performance. Stage timings overlap: the ten-game fixture recorded approximately 63 seconds in Finder and 14 seconds in publication across games.

The fifteen-game isolated worker/browser attempt used a 450-credit ceiling only in the synthetic source copy and ledger. All 15 games were published and there were 15 simulated dispatches, but delivery returned `NBA_SLATE_EXECUTION_INCOMPLETE`: all 15 publications were stale when revalidated. Preparation took approximately 77 seconds and execution plus attempted delivery 351 seconds; recorded Finder and publication stages totaled approximately 96 and 33 seconds respectively and may overlap. Ranking, refresh and restart acceptance were not reached. This demonstrates that the worker alone does not solve full-slate freshness; no live spending limit was changed.

The prepared-evidence availability resolver can calculate an exclusive player-availability and history deadline from the quote deadline, exact-game eligibility, verified roster and injury sources, prepared history and participation. Experimental per-candidate bounds and compressed, signed per-game snapshot storage are implemented behind `NBA_V1_VERIFIED_RANKING_SNAPSHOT`; capture is attempted after publication by the durable coordinator. Snapshot reads verify the blob hash and the publication and registry bindings, filter expired records, and retain exclusion reasons. Focused mocked tests cover expiration, missing availability, registry/publication changes and tampering; these do not establish end-to-end independent verification. At that stage, snapshots were not connected to website delivery.

The local `NBA_V1_BOUNDED_FRESH_CAPTURE` flag opts ordinary fresh capture into framed storage and requires `NBA_V1_VERIFIED_RANKING_SNAPSHOT`; a mismatch blocks acquisition. Both flags remain disabled by default. A one-game, 15-market synthetic workflow passed, but a three-game run exhausted a 128 MiB V8 old-space limit. Manual single-game delivery and hosted freshness remain unverified; do not enable this path operationally.

On December 17 at approximately 19:48 ET, zero-credit discovery matched Atlanta at Denver, with a conservative 21:00 ET cutoff. Fresh public preparation captured 36 profiles and 34 histories with logs; all 13 injury-report identities matched. The 15-market readiness check found 19 eligible players, with availability and history exclusions preserved. This evidence expires after five minutes and must be refreshed before use. Two verified earlier purchases covered all 15 markets, but no retained quotes remained current; the read-only planner estimated 30 credits to refresh them in two regions. The actual provider charge is not known in advance. The shared ledger had no pending or unknown charges, but its balance observation was stale.

A one-game, 15-market local browser test with 20 synthetic players passed bounded framed capture, passkey authorization, ranking controls, refresh and restart with a 128 MiB V8 old-space limit. It took approximately 151 seconds from execution to delivery and used simulated sources and odds; it does not establish genuine workload size, hosted timing or fresh research. An isolated Preview source was built with outbound network disabled, but remains undeployed and leaves the bounded capture and snapshot flags disabled.

When the experimental snapshot flag is enabled, game-line research and independent publication replay can rebuild official injury claims from the bound report, index and roster captures. Missing lineup or stable participation proof still excludes a selection; an injury report alone does not establish a confirmed lineup or healthy roster. Experimental records bind shared and player-specific source revisions; comparison against a newer strict evidence capture invalidates changed selections without extending their deadlines. A local aggregation function ranks revalidated per-game records before applying the 25-result limit and reports missing games and excluded candidates. Focused tests include independently bound synthetic captures, but do not establish that fresh capture, aggregation and revalidation are integrated into delivery. Snapshot expiration cannot make old quotes current.

Snapshot aggregation distinguishes complete publication from complete research: a snapshot for every game does not prove that every player and market was researched. Until that coverage is independently established, research and current-coverage completeness remain unverified. Binding checks also recheck all candidate deadlines after the last concurrent registry read. Game availability now includes applicable secondary injury-feed and individual report freshness deadlines, rejecting inconsistent timestamps; duplicate candidate identities fail closed even when a duplicate is excluded. The seven focused evidence and snapshot test files passed 71 tests, and scoped lint and TypeScript checks passed. These checks do not supply missing official lineup evidence or establish browser acceptance.

With the experimental snapshot flag enabled, completed worker results and the ranking endpoint now reconcile acquisitions, load compact snapshots, compare their source revisions against newer strict public evidence, and recheck publication bindings and deadlines before returning results. An isolated production-build candidate, with the all-market guard relaxed only in that copy, passed empty-session two- and five-game browser workflows using synthetic providers. The two-game run included acquisition interruption, ranking modes, refresh and server restart; preparation took 1.9 seconds, execution and initial delivery 27.7 seconds, and ranking requests 0.8–1.2 seconds. The five-game run exercised ranking modes, refresh and restart; preparation took 8.1 seconds, execution and initial delivery 79.7 seconds, and ranking requests 3.4–3.9 seconds. Neither result proves complete player-by-market coverage, game-line availability proof or hosted readiness. Complete all-market acceptance is unresolved. The worker website path and snapshot flag remain disabled by default; do not enable normal all-market search or deploy on the basis of these tests.

A subsequent isolated ten-game snapshot-path browser attempt failed: preparation took 28.7 seconds, execution and attempted delivery took 305.9 seconds, and only two games remained current. Diagnostics recorded stale and invalid prepared snapshots during discovery; discovery still loads full publication archives before the initial snapshot response. A later two-game browser run changed one synthetic player game-log source after publication and confirmed that the ranking endpoint removed that player's affected selections while retaining an unaffected player's selection. Initial responses and ranking pages now disclose unverified coverage and snapshot exclusions. The ten-game failure, complete player-by-market coverage, independent game-line lineup proof and 15-game current delivery remain unresolved.

A second ten-game attempt without concurrent validation reached the ranking controls and refresh, but returned HTTP 503 after the Next server restart, so it also failed acceptance. Preparation took 36.0 seconds, execution and initial delivery 199.7 seconds, and ranking changes 10.7–13.1 seconds; evidence refresh accounted for 9.4–11.7 seconds of each ranking request. The failure diagnostic did not identify a specific cause, so it cannot be attributed conclusively to expiration. No 15-game snapshot-path acceptance has passed.

Completed worker jobs can now discover independently bound snapshot references directly, without replaying full research archives for initial delivery. Snapshot-only follow-ups revalidate scoped evidence and publication bindings before restoring the original research and check bindings again afterward. An isolated ten-game browser run using this discovery path passed ranking controls, refresh and Next server restart: preparation took 28.3 seconds, execution and initial delivery 200.9 seconds, discovery 0.62 seconds and snapshot delivery 9.17 seconds. This preceded the subsequent worker concurrency change and does not prove complete player-by-market coverage.

The worker now publishes up to three games concurrently after sequential authorized acquisitions. Focused worker tests and an isolated two-game browser workflow passed. In a subsequent isolated 15-game browser run, all 15 games published with 15 distinct simulated dispatches, but the response contained no current picks and acceptance failed before ranking controls, refresh or restart. Preparation took 63.9 seconds, execution and attempted delivery 323.0 seconds, discovery 0.87 seconds and snapshot delivery 35.3 seconds. Recorded Finder stages totaled 315.8 seconds across 14 completed diagnostic records and publication stages totaled 75.1 seconds across 15; these durations overlap and diagnostics writes failed for some records. Inspection of the 15 saved synthetic snapshots showed every record deadline had passed before the run ended, and each snapshot excluded ten game-line candidates for unverified availability. Thus concurrent publication did not establish full-slate freshness or game-line proof. The 450-credit ceiling applied only to the isolated synthetic copy and ledger; no live limits or spending changed.

After the concurrency change, an isolated ten-game browser run passed the existing snapshot-path checks for sorting, LOW THRESHOLD, refresh, Next server restart and one simulated dispatch per game. Preparation took 31.4 seconds, execution and initial delivery 185.9 seconds, initial discovery 0.65 seconds and snapshot delivery 10.1 seconds. Ranking requests took 11.4–13.3 seconds, largely strict evidence refresh; refresh took 11.8 seconds and restart recovery 12.0 seconds. Diagnostic stage totals overlap and omit some events. This still does not establish complete player-by-market coverage, game-line availability proof, worker interruption in this particular browser run, or hosted performance. A first attempt was blocked without dispatch because the test copy's all-market guard had inadvertently been restored during synchronization; the guard was relaxed again only in the isolated copy for the successful run.

When a verified evidence-refresh checkpoint is reused, an unchanged player projection can now be repriced for a fresh quote at the same line without recomputing the projection. A source-bound synthetic Finder test compares the result with a full recalculation after the old quote expires; changed lines and changed model inputs still require recalculation. The synthetic quote in that test is supplied directly, not acquired through the authorization and settlement pipeline. Strict-policy research can also refresh expired public evidence while retaining its existing official-report readiness requirements; synthetic tests exercise refresh during research, after research and after interruption. These changes do not implement automatic quote acquisition, cross-receipt checkpoint discovery, independently bound game-line lineup proof or complete worker-to-snapshot refresh.

Subsequent local changes verify a previous settled acquisition and publication before reusing unchanged player projection inputs across receipts. The website can request a separately approved quote-refresh proposal when no current selections remain and expired quotes are identified; this does not automatically purchase quotes or cover partially expired slates. Synthetic component tests exercised cross-receipt reuse, separate approval and duplicate-dispatch fencing, but have not yet demonstrated the complete refresh lifecycle through the browser. Evidence-only renewal and independently replayable game-line lineup proof remain incomplete.

After those changes, isolated all-market worker/snapshot browser tests passed for two and five games, with synthetic providers and simulated operator approval. Preparation and execution-to-initial-delivery took approximately 2.2 and 24.3 seconds for two games, and 8.1 and 64.7 seconds for five. Ranking controls, browser refresh and Next server restart passed; the two-game test also interrupted the browser and selectively invalidated a changed source. A ten-game attempt failed on server-restart recovery with `V1_SNAPSHOT_EXPIRED`, after preparation took 30.4 seconds and execution plus initial delivery took 184.4 seconds. Ranking requests took 15.2–20.2 seconds; other validation commands overlapped the run, so these timings are not an uncontended baseline. Quote expiration is now recorded when it occurs during snapshot capture, evidence revalidation or ranking, and binding verification checks deadlines for the records actually delivered. These changes do not renew evidence, extend deadlines or establish full-slate acceptance.

A subsequent fifteen-game browser attempt failed before delivery: twelve games published and three remained research-ready after `V1_PUBLIC_RESEARCH_NOT_READY` during capture/finalization. Preparation took approximately 66.9 seconds and execution plus attempted delivery 407.0 seconds. Retained evidence showed 66 availability conflicts in one failed game: the refreshed synthetic injury report was compared against live public ESPN rosters. The worker's native named HTTPS import bypassed the synthetic preload, so this and earlier worker/browser results cannot establish complete provider isolation. The synthetic odds provider and isolated ledger were used; no live sportsbook purchase or budget change occurred.

After the snapshot-expiry changes, a ten-game synthetic browser rerun passed the existing ranking-control, refresh and Next server-restart checks. Preparation took 29.0 seconds, execution and initial delivery 200.3 seconds, and ranking requests 11.1–17.2 seconds. It does not establish current coverage of every player and market, automatic renewal or fifteen-game acceptance.

The test preload now synchronizes native HTTPS named exports, rejects unlisted HTTPS and HTTP requests, and applies synthetic source revisions to both HTTPS and fetch. A separate process test verifies interception and rejection. Prior browser runs remain historical observations, not proof of fully isolated execution; acceptance must be repeated with the corrected preload.

With the corrected named-export interception, another 15-game browser run failed: one game remained research-ready after publication reported `STALE`, and only one game's results were delivered as current. Discovery also reported `V1_PUBLICATION_QUOTE_INVALID` while verifying some publications. Preparation took 71.4 seconds and execution plus attempted delivery took 352.9 seconds. This does not establish a complete refresh lifecycle or current full-slate delivery. Subsequent runs used stricter HTTP/HTTPS interception.

With the stricter interception, the existing two-, five- and ten-game browser checks passed, including ranking controls, refresh and Next restart; the two-game case also interrupted the browser and exercised source-change invalidation. Preparation and execution-to-delivery took 3.4 and 31.4 seconds for two games, 8.1 and 67.1 seconds for five, and 28.9 and 218.5 seconds for ten. The ten-game ranking requests took 10.6–14.2 seconds. These checks do not prove complete coverage, automatic quote renewal, or game-line lineup proof.

Focused synthetic tests now exercise reuse of completed and interrupted, unpublished research checkpoints across separately settled receipts. Reuse verifies settlement, receipt and game scope, archived evidence hashes and checkpoint integrity; affected research is recalculated. Active research also rechecks source revisions after each recalculation, with a bounded refresh limit. At that stage, these component tests did not prove the complete two-game refresh lifecycle.

An isolated two-game, 15-market browser test subsequently forced original quotes to expire, changed a synthetic injury report, killed and restarted the worker, and obtained separately approved replacement quotes. Both games reached current snapshot delivery, the changed price appeared, ranking controls and server restart passed, and the isolated ledger recorded four simulated dispatches. Recovery now preserves the specific no-fresh-quote failure and evaluates settled receipts at their original capture time before excluding currently expired markets. This test does not prove reuse of completed individual research, expiration of public evidence, complete market coverage or independently replayable game-line lineup proof. It used the synthetic-only source copy with the all-market guard relaxed; no live purchase or deployment occurred.

A second isolated two-game browser scenario interrupted the worker after a durable Finder checkpoint and verified that the replacement execution read that prior checkpoint after separately approved quote reacquisition. It also checked current snapshot delivery, ranking controls, server restart and four simulated dispatches. This establishes checkpoint readback, not that every unaffected projection avoided recomputation. Public-evidence expiry and full-slate acceptance remain unverified.

An additional two-game scenario paused research for more than five minutes to expire public evidence and quotes. After correcting expiry classification and a browser navigation race, it reached current snapshot delivery using separately approved synthetic replacement quotes, with changed injury evidence, ranking controls and server restart. Initial preparation took 1.9 seconds and execution plus delivery took 339.2 seconds, including the deliberate delay. The workspace source changed during this run; the isolated browser candidate was not rebuilt during it. Finder failed during the original execution, so this does not establish evidence-only renewal, unaffected projection reuse, or worker restart during that delay. The response explicitly reported partial coverage; independently replayable game-line lineup proof and complete market coverage remain unverified. Publication-stage receipt expiry is now validated and propagated as a specific failure; a missing or mismatched publication alone does not qualify a failed job for a quote-refresh proposal.

A subsequent two-game synthetic browser run on the rebuilt candidate interrupted the worker, read a prior Finder checkpoint after separately approved quote reacquisition, and reached current snapshot delivery with ranking controls and server restart. It took 167.7 seconds overall and also reported partial coverage. Checkpoint readback does not establish that all unaffected projections avoided recomputation.

## Original 16-phase completion tracker

Status reflects the original operational acceptance criteria, not whether individual components exist.

Current operational target: ten games across all 15 supported markets; fifteen-game stress testing is paused. Earlier browser runs used differing fixtures and do not establish live hosted acceptance. A later fifteen-game `STALE` result used inconsistent application and Redis clocks and cannot establish actual quote expiry. The later six-credit Milwaukee–Houston purchase was recovered as expired, unvalidated historical research without repurchase; current hosted publication remains unverified. The 300-credit application cap remains unchanged.

A fresh current-clock synthetic ten-game browser run on the pre-integration candidate passed on December 16: all ten games reached verified-snapshot delivery, all 150 game/market pairs were reported as researched or not posted, and all ten publication spans completed without unmatched diagnostics. It exercised normal search, ranking controls, the 25-result and price checks, browser refresh and server restart. The isolated ledger recorded 300 simulated credits. Preparation took 66.0 seconds, execution through delivery 183.5 seconds, and individual ranking requests 8.3–8.7 seconds; stage durations overlap. It did not deliberately expire evidence or quotes, restart the worker, prove genuine sources, or test the subsequent integrated agent changes.

The integrated synthetic candidate subsequently passed the ten-game browser workflow, including restart; an earlier restart attempt failed with an obscured navigation error. The harness now handles its concurrent response wait without an unhandled rejection. The successful run reported all ten publication spans with no unmatched diagnostics. Preparation took 22.0 seconds, execution through delivery 164.4 seconds, and rankings 7.2–7.4 seconds; evidence revalidation accounted for about 6.5 seconds per ranking request. Deliberate expiry and genuine hosted acceptance remain separate checks. The sealed Preview build keeps paid research disabled; it is not proof of an operational live search.

On the same pre-final candidate, a separate two-game synthetic browser run deliberately expired initially current evidence and quotes for over five minutes, changed an injury source, and obtained separately approved replacement quotes. Current player research reached ranking delivery and survived browser and server restarts. The affected game's four game-line markets were correctly reported as unverified, so this is not complete-coverage acceptance. Four synthetic provider dispatches were recorded, two per event. Another fixture intentionally produced three separately signed acquisition rounds by combining already-old quotes with the long stall; its six dispatches were not duplicate claims within a plan.

The prior browser fixture made worker interruption mutually exclusive with its quote-refresh setting, so its combined interruption/checkpoint-reuse path could not be inferred from that fixture. A corrected two-game synthetic browser scenario subsequently verified worker interruption, expired quotes, a separately authorized refresh and a checkpoint read bound to a different receipt. It delivered results after two dispatches per game. Lineup proof now preserves conflicting archived claims and binds content changes while retaining stable revisions for identical re-fetches; genuine availability remains unverified.

With the lineup-proof changes built into the isolated website and worker, a serial ten-game synthetic browser run passed complete market coverage, ranking controls, refresh and server restart under the 300-credit synthetic cap. Preparation took 22.5 seconds and execution through delivery 177.9 seconds. All ten `PUBLISH` spans completed; one `ARCHIVE` diagnostic start was unmatched. A prior concurrent run failed after its authorization expired and exposed partial coverage, so this pass does not establish reliability under contention or genuine hosted operation.

After the partial-current publication-recovery correction, another integrated ten-game synthetic browser run passed the same coverage, ranking and restart checks with one simulated dispatch per game. Preparation took 28.0 seconds, execution through delivery 177.1 seconds, and rankings 8.5–8.7 seconds. All ten publication spans completed without unmatched diagnostics. These are isolated synthetic results, not evidence of live provider coverage.

On the final integrated source, a separate two-game synthetic browser run interrupted the worker after a checkpoint, waited for quotes to expire, and obtained separately approved replacement quotes. It verified a checkpoint read across distinct receipts, current snapshot delivery, all 30 game/market pairs reported as researched or not posted, ranking controls, refresh and server restart. Each game had two synthetic dispatches, one for each separately approved acquisition. Execution through delivery took 152.2 seconds. This scenario did not expire or change injury evidence, and a checkpoint read alone does not establish that all unaffected projections avoided recomputation. Two interrupted Finder diagnostic starts were unmatched; both later publication spans completed.

A fresh isolated Preview candidate passed a network-blocked production build, bundled PDF verification and typecheck. Its source SHA-256 is `3d7fe7e674e42a13a7512cffff62a7a9a1b0a03e456d792f8ef1f76bc56a2092`; automatic paid research is disabled and it was not deployed. It does not provide operational live search. On December 16, the supplied Keychain entries authenticated to the expected ledger endpoint; the read-only authority reported 30 December credits, zero current-day spend and zero pending credits, with a stale provider-balance observation. Inventory found five earlier six-credit settlements accounting for those 30 credits and outstanding reservation records. The deployed Preview's ledger binding and provider billing history remain independently unverified, so the later authorized Preview run cannot be conclusively reconciled or safely retried. No counters were modified.

On a further read-only check, the Keychain endpoint matched the expected fingerprint and authenticated to the shared ledger. The local authority read confirmed the expected namespace, 30 December credits, zero current-day spend or pending credits, and a stale provider balance; no provider credential was present in that process, so its credential-match result cannot establish an account mismatch. A documented zero-credit provider request reported 19,970 remaining and 30 used, but its local credential has not been independently bound to the stalled Preview. Vercel metadata confirmed that the stalled Preview deployment belongs to the expected project and is READY; current variable names do not prove the deployed runtime's endpoint or provider account. Computer Use could not initialize because macOS denied the app replacement operation, so the protected runtime authority endpoint could not be inspected. Provider request history, outstanding reservation records and the deployed runtime binding remain unresolved.

The user subsequently activated the research-only operator session in Chrome using the existing one-use broker and reported that the hosted authority for `dpl_BD7ojeXf9sG1P92da8MBJGzM1Hq9` confirmed the expected endpoint, namespace, binding and provider-credential match. The user also reported a provider dashboard balance of 19,970 remaining and 30 used this period, consistent with the local zero-credit provider check and the ledger's monthly total. These are user-observed hosted and dashboard results; request-level provider history and individual outstanding reservation records remain unreconciled. Safari blocked the existing HTTPS-to-HTTP loopback broker as mixed content; Chrome activation worked without changing browser security. Safari compatibility remains unresolved. The broker and operator-session route tests passed 4 and 15 cases respectively, and the broker now logs whether its one-use grant was issued or expired without logging grant material.

A December 16, 18:01 UTC non-atomic read-only inventory of the unprefixed shared ledger found five binding markers consistent with five runs and settlements, no non-binding reservation records and no runs with a December 16 day key. Pending counters were zero. Binding marker values were not fully verified, the stalled execution was not identified, and provider request-level history is still necessary to reconcile it; no absence of a dispatch is inferred from this scan. At 18:02 UTC, separate zero-credit local-provider discovery matched all 13 ESPN-listed unstarted games for December 16. The local provider credential was not independently bound to the hosted runtime, and no retained-coverage or exact full-slate cost was established. The ten-game operational target is not permission to silently exclude the other three eligible games, and the 300-credit cap is unchanged.

A subsequent local authority read found that the local provider credential's domain-separated fingerprint matches the shared ledger's stored credential fingerprint. Together with the user's hosted `providerCredential.matches` observation, this connects the local and hosted runtime credentials to the same stored fingerprint; it is not an independent provider billing-account ID. The ledger's provider-balance observation remains stale and `accountingReady` remains false. No paid request or ledger write was made.

The provider's [usage-troubleshooting guidance](https://the-odds-api.com/manage/troubleshoot-unexpected-usage.html) documents per-response usage headers and monthly dashboard totals, but does not document a request-history view. The reported dashboard total alone cannot identify the stalled run; available retained response records or provider assistance are needed for request-level attribution.

For the 13 matched games observed at 18:02 UTC, a fully uncached request for 15 markets in two regions would estimate 390 credits under the existing event-times-market-times-region formula, exceeding the 300-credit cap. This is an upper-bound scenario, not an executable plan: current retained quotes, actual eligible games and per-game refresh scope still require preflight verification.

A local Safari activation alternative now opens a separate loopback window instead of fetching insecure content from the protected HTTPS page. It retains the hosted challenge, exact origin and window checks, short-lived one-use grant and secure session cookies. Focused broker, popup and operator-session tests passed 25 cases, including simulated browser messaging and replay rejection. This has not been deployed or verified in Safari; popup blocking or browser opener isolation may prevent it from working.

An updated isolated Preview candidate including that alternative passed the network-blocked production build, bundled PDF verification and typecheck. Its source SHA-256 is `e7c682c15f32f7141013b7e57acfe54efc301e5324579067920da7f2230d4e70`; paid research remains disabled, it was not deployed and it is not evidence of operational live search.

The previously failing game-line regression tests had stale expectations for Finder's eligibility callback and the full research-filter market count. After aligning those expectations with the existing interfaces, the game-line suite passed 354 tests with two skipped. The larger filter is distinct from the 15-market operational slate scope; no market was added or removed.

On December 16, a verified zero-credit provider observation refreshed the shared ledger without resetting counters or increasing its conservative 6,022-credit balance. The user verified the hosted authority reported matching bindings and `accountingReady: true`; that observation expires after five minutes. A subsequent read-only estimate matched 13 games and found no reusable current market coverage: 15 markets in two regions, up to 13 requests and 390 credits. The user approved that exact one-time maximum, conditional on complete preparation and reconciliation, without quote refresh. No paid request has been made. The local preparation-only route and transport guards have synthetic coverage but are undeployed and not verified against the hosted runtime; local execution lacks the Preview discovery secrets. The existing hosted search can advance shared queued work and must not be used as a substitute without resolving that risk.

| Phase | Status | Evidence or remaining acceptance |
| --- | --- | --- |
| 1. Technical failures | IN PROGRESS | Publication expiry errors are classified more precisely; an older unmatched `PUBLISH` span and a later unmatched synthetic `ARCHIVE` span are not attributable. Hosted worker delivery remains unverified. |
| 2. Automatic full-slate research | BLOCKED | Missing-event rediscovery has isolated server and client coverage; a three-game synthetic browser search passed. Genuine execution requires authoritative spend reconciliation and approval. |
| 3. Multi-game execution | IN PROGRESS | The integrated current-clock ten-game browser run delivered complete synthetic game/market coverage; deliberate expiry and genuine operation remain to be verified. |
| 4. Individual research quality | IN PROGRESS | Synthetic Finder runs cover all 15 markets and current per-game evidence; genuine full-slate player coverage and prospective research quality remain unverified. |
| 5. 25-result limit | IN PROGRESS | Synthetic browser assertions enforce the limit; verify it after complete ten-game research and on genuine hosted results. |
| 6. Global rankings | IN PROGRESS | Smaller synthetic workflows exercised verified snapshots and ranking controls; complete current ten-game coverage and genuine hosted rankings remain unverified. |
| 7. Odds restriction | IN PROGRESS | Synthetic browser assertions enforce the -600 floor and reject duplicates; genuine hosted current-result acceptance remains outstanding. |
| 8. Classification system | IN PROGRESS | Research is labeled unvalidated; premium tier claims need sufficient prospective evidence. |
| 9. Main website integration | IN PROGRESS | A three-game synthetic browser search passed with passkey authorization and restart. The latest Preview shows the three-game slate, but genuine current result delivery remains unverified. |
| 10. Result presentation | IN PROGRESS | Synthetic results and hosted historical results exercised cards, ranking controls and unvalidated labels. Current, genuine hosted results and complete source evidence remain unverified. |
| 11. Freshness and recovery | IN PROGRESS | Separate two-game synthetic runs exercised changed injury evidence and quote refresh, and worker interruption with cross-receipt checkpoint read and refreshed quotes. Their combined full-slate acceptance and genuine operation remain pending. No freshness window was extended. |
| 12. Prediction validation | IN PROGRESS | Existing evaluation components do not establish prospective calibration or validated profitability. |
| 13. End-to-end testing | IN PROGRESS | The integrated ten-game synthetic browser run passed complete coverage, rankings and server restart; a separate two-game quote-expiry and worker-recovery run also passed. Combined ten-game expiry/recovery and genuine hosted execution remain outstanding. |
| 14. Private deployment | IN PROGRESS | Preview `dpl_9QuwVukVvsuaeQcXfXFo24dpRXgK` is READY and protected; new-host passkey enrollment and hosted research preparation remain to be verified. |
| 15. Genuine full-slate verification | BLOCKED | Hosted verification, authoritative ledger reconciliation and separate paid acquisition approval are required. |
| 16. Automatic daily operation | BLOCKED | Repeatable live slates and separate recurring paid authorization are required. |

## NBA Operational Completion Roadmap

The following are required system behavior and completion criteria, not optional modes or keyword-triggered features. They do not authorize any paid acquisition, deployment, credential change, Production change or recurring activation. Keep the website private; NFL expansion, unrelated features and redesign remain paused.

1. **Full-slate research by default:** At the research-engine level, identify every NBA game on the requested date and research every eligible game that has not started. Exclude started, finished or canceled games and explicitly excluded games; narrow scope only for an explicitly requested player, team or matchup. Do not impose arbitrary pregame windows or require manual game selection or run IDs for normal searches.
2. **Individual research:** Research each eligible game, player and supported market individually using available, sourced performance, minutes, usage, opportunity, availability, lineup, coaching, rotation, matchup, scheme, assignment, pace, rest, travel, environment, history and split evidence. Include supported projections, uncertainty, probability, EV and traps; disclose missing or unverified evidence rather than inventing it or substituting generic summaries.
3. **Results limit:** Research the complete eligible scope before selecting results. Default to at most 25 qualifying selections, honor explicitly requested smaller quantities, rank them numerically and never force selections to reach 25. The display limit must not restrict the games, players, markets or candidates researched.
4. **Slate-wide rankings and classifications:** Compare candidates across the completed slate for BEST, MOST LIKELY, BEST VALUE and independently classified LOW THRESHOLD. Preserve NUKE (gold), ELITE, SHARP, EDGE, LEAN and PASS only where their criteria are scientifically supported; distinguish unvalidated research from recommendations. Exclude displayed prices below -600, retain raw excluded quotes for audit, and prevent cross-book duplicates from occupying ranking positions.
5. **Automatic delivery and recovery:** The existing search must resolve the request and date, determine eligible games, discover and reuse valid purchased research, identify gaps and initiate additional research only when authorized. Research games and players individually, combine results, rank globally and deliver them in the main interface. Preserve completed per-game research through partial failures, refreshes, interruptions and server restarts; report incomplete coverage and its causes. Purchased Research and run IDs remain administrative recovery mechanisms.
6. **Existing publication fixes:** Complete fresh-publication reliability, automatic discovery, current-result revalidation and pagination without rebuilding working components. Clearly distinguish current, expired, historical and unvalidated research.
7. **Verification:** Use retained genuine data and isolated tests before any additional purchase. Exercise 2-, 5-, 10- and 15-game slates, staggered starts, started/canceled and explicitly excluded games, specific player/team/matchup scopes, individual evidence, global ranks, the 25-result and -600 limits, classifications, categories, duplicates, partial failures, resumption, freshness, publication, refresh and server restart. Verify the actual website and backend together without intercepted browser responses.
8. **Operational completion:** After local verification, prepare one consolidated private Preview for separate deployment approval. Verify the hosted website after approval, then prepare a separately approved genuine full-slate acquisition and demonstrate fresh individual research and global ranking through search. Establish repeatability before preparing automatic daily operation; recurring paid activation requires its own authorization.

**Current evidence and gaps:** Historical delivery using the retained 575-candidate single-game archive remains preserved; 555 historical rows passed the price guard. Alternate archived-batch research is now automatically discoverable too: actual local and approved hosted verification found both genuine retained runs, totaling 975 candidates across two games and 927 price-eligible, deduplicated historical rows. A separate current-clock isolated workflow exercises fresh publication and recovery through the real production-mode local website and backend, without intercepted browser responses. It verifies all ranking controls, numerical results through #25, the price restriction, exact-price provisional EV arithmetic, refresh, actual Next server restart and unauthorized denial. Its source/provider responses and receipts are explicitly synthetic, not genuine fresh NBA research. Full-slate acquisition-to-publication integration, genuine hosted fresh verification and prospective predictive validation remain incomplete. No further deployment or paid operation is authorized by these checks.

**Approved hosted verification, December 9:** The one approved private Preview is [deepsidee-3y7tl03jb-deepside.vercel.app](https://deepsidee-3y7tl03jb-deepside.vercel.app), deployment `dpl_3gUhgcNtHZTZAGmJ6G9et51jfN7Z`, with sealed source SHA-256 `1c066993f5e02a293f0540ff29db1068283d1b7fbe665a880e17c4c78445282b`. Ordinary search with December 8 selected automatically retrieved both completed runs without run IDs. Actual hosted requests and the interface verified BEST, MOST LIKELY, BEST VALUE, 448 LOW THRESHOLD rows, prices no shorter than -600, numerical ranks through #25, disabled pagination beyond #25, source/projection/uncertainty details, expired/unvalidated labels and restoration after browser refresh. No browser responses were intercepted. This is historical-data verification, not a fresh purchase or a hosted server-restart test.

Vercel Authentication remains enabled for all deployments, and the Production deployment was unchanged. Application operator activation used the existing one-shot broker; no credential was changed. The read-only hosted authority confirmed the shared-ledger binding, but reported stale provider balance, `accountingReady: false` and `paidDispatchAuthorized: false`. Its retained provider remaining count (6,022) differs from the local zero-credit observation (19,970); local observations must not overwrite hosted account authority or be assumed to identify the same provider account.

The Finder excludes started, finished, canceled and postponed games and reports unknown or conflicting official status as incomplete coverage. Named team and matchup exclusions propagate through search and Finder; unresolved exclusions require clarification. Official eligibility is rechecked before approved receipt acquisition and each actual paid Finder prop-discovery dispatch. Simulated 2-, 5-, 10- and 15-game slates exercise initial eligibility, not complete individual research or end-to-end slate coverage. Other acquisition pathways still require review.

The Finder retains distinct sportsbook quotes for the same selection instead of discarding all but the first book; ranking deduplicates eligible cross-book selections. It reports incomplete research when individual player identity or history is missing, or when requested-market quote coverage is not verified. These changes do not establish that all supported markets or players have been researched.

Full-slate preflight now uses uncached official game status, excludes canceled or started games and includes eligible postseason games. Unknown status or an invalid start time blocks approval and identifies the affected games; Finder likewise reports an invalid start time as incomplete rather than treating the slate as finished. These safeguards do not establish full-slate publication or resumable individual research.

After these changes, the production build and isolated real-route historical browser test passed again on desktop and mobile, including refresh, restart and unauthorized denial, with no paid requests or remote writes. A concurrent regression run had one presentation-test timeout during the build; that complete 123-test file passed when rerun separately. This does not verify a genuinely current publication or the missing full-slate workflow.

Website publication approval now requires scheduled status in the captured official evidence and rechecks the current official game identity, status and start time when publishing or revalidating a current publication. An ineligible or unconfirmed game fails closed with `V1_PUBLICATION_GAME_UNAVAILABLE`; schedule retrieval errors also fail closed. An isolated retained-data historical-clock replay still publishes 575 candidates without sportsbook requests or remote writes; this does not prove live fresh publication or explain the original missing exception.

Operator search now attempts publication recovery for verified completed captures whose existing receipt and public evidence remain current, before falling back to historical research. It also resumes interrupted individual research when a current retained purchase and verified input checkpoint exist, using the existing individual-candidate checkpoints. Recovery uses the existing fenced publication lease, approval, immutable registry and readback; it does not dispatch another odds acquisition. Official eligibility and explicit game exclusions are applied before recovery begins. Expired purchase timestamps bypass repeated current-publication recovery attempts. Completed-capture verification downloads each archive artifact once into a hash-verified temporary spool rather than downloading it again for parsing. Acquisition failures preserve their internal cause and persist allowlisted diagnostic codes, including source, checkpoint and reference failures; successful receipt diagnostics are not recorded before the permanent discovery index is saved. Publication-read failures retain sanitized discovery diagnostics and log only an allowlisted code and a compiled numeric chunk location, never raw exception text or source bodies.

A current-clock isolated 35-player workload interrupts individual research after eight durable candidate checkpoints, restarts AOF Redis, resumes research, interrupts publication before registry creation, restarts again, and submits `Best NBA plays of the day` to the actual chat route with operator authorization. It recovers current research, handles a lost publication acknowledgement, displays at most 25 results and verifies authenticated pagination and another Redis restart, without a second simulated acquisition. Public requests after acquisition are restricted to official eligibility rechecks. Its optional Chrome harness uses the actual built Next server, an isolated Redis socket and private local artifact transports. Browser responses are not fulfilled or replaced, and backend fetch/native Blob SDK networking is restricted to fixture transports. The actual interface exercises BEST, MOST LIKELY, BEST VALUE, independent LOW THRESHOLD, #21-#25 pagination with no #26, supported source/projection/uncertainty output, exact-price EV recalculation, no fabricated premium tiers, refresh, server restart, mobile overflow and unauthorized denial. This remains synthetic local verification, not genuine hosted verification.

Separate 2-, 5-, 10- and 15-game discovery/recovery tests retain the complete eligible candidate pool before a requested top-one display limit. Started, finished, canceled, unknown-status and explicitly excluded games are not resumed. A concurrent recovery lease on one game no longer prevents another independently completed game from being delivered; missing coverage is explicitly disclosed. Integrity failures still fail closed. These tests do not establish genuine individual full-slate research, authorized multi-game acquisition or multi-slate repeatability.

If every retained current game is already being recovered, the chat route returns an explicit recovery-in-progress response instead of a generic provider failure. The original website search rechecks that exact response automatically, without forwarding spending approvals or grants; authorization, acquisition, integrity and generic provider failures are not retried. Rechecks are canceled on a new search, reset or unmount and stop after five minutes with the explicit pending-recovery message. This bounds the browser request lifecycle; it is not a pregame research restriction. The actual Chrome/Next test holds a real isolated Redis publication lease, observes the recovery response, restores the completed publication and verifies automatic delivery without another user action or intercepted API response.

Archived-batch discovery reads the original full player checkpoints, not incomplete report rows cast into Finder candidates. It requires the complete player set, settled original receipt, exact date/game/event, verified plan and public evidence, matching report identities and immutable report hash. It cannot run new player research or purchase odds. Saved provenance identifies this report format explicitly, and the normal current-candidate adapter continues to reject historical replay. Genuine retained-data verification recovered all 400 Boston candidates, preserved all 575 original candidates and verified ordinary search, smaller requested counts, the 25-result ceiling, expired labels, sources and idempotent isolated session delivery. No hosted storage was changed.

At `2026-12-09T18:24Z`, the official ESPN scoreboard identified 13 scheduled December 10 games. Strict advance public preparation independently completed and archived hash-verified individual evidence for all 13, using 1,138 public requests, zero paid requests and zero hosted writes. These archives are advance evidence, not current quotes, predictions or validated recommendations; changing availability and freshness require revalidation. The December 9 scoreboard still returned no games; this is not independently confirmed as an off-day.

Actual hosted search for `Best NBA plays tomorrow` resolved December 10 and reported all 13 games: seven uniquely mapped provider events required authorization and six lacked a unique provider mapping. No candidates or mappings were manufactured. The deployed Finder's 26-market missing-data estimate was 364 credits for the seven mapped games, exceeding the unchanged 300-credit daily cap; no scope was purchased or silently narrowed.

**New local changes, not deployed:** General full-slate preflight now includes connected blocks and steals, totaling 14 markets with the four game-line markets. Turnovers remain excluded from this general receipt pathway; the separate existing 11-player-market local engine and its retained receipts are preserved. Exact cost, approval, batching and duplicate-prevention tests use the corrected scope. A full 13-game, 14-market acquisition would estimate 364 credits and must not bypass the existing daily cap. Generic signed-slate validation and the loopback confirmation broker now accept 2-, 5-, 10- and 15-game scopes within the existing 300-credit batch ceiling, rather than imposing the former nine-game/216-credit pilot limits. Exact event, market, request-count, cost, signature, expiry, confirmation and one-shot-delivery checks remain required; dated legacy Preview proof scopes and hosted paid flags are unchanged. This does not complete multi-game V1 custody integration. Zero-credit schedule discovery no longer drops games within an arbitrary 17-minute window, and Finder coverage explicitly explains unavailable provider mappings without making requests for them.

Preflight no longer converts a failed retained-receipt read into a missing receipt and a new purchase estimate. The real planning and ordinary chat routes fail closed before acquisition or approval consumption, retain the original internal cause and emit sanitized `nba-receipt-read` diagnostics. Planning returns `NBA_RESEARCH_RECEIPT_UNAVAILABLE`; chat returns `RESEARCH_STORAGE_UNAVAILABLE`. Schedule/provider binding requires a unique one-to-one match, excludes malformed or conflicting provider identities and preserves numeric team-name identity. Finder likewise refuses to choose the first ambiguous event, retains independently matched games and reports the affected game as unfetched.

The December 9, 19:22 UTC zero-credit discovery returned seven uniquely matched December 10 games and no event sharing either team for the other six. This describes that observed response only; it does not establish why the events were absent or whether they appeared later. Local planning now distinguishes no team in the available event list, matchup or time differences, ambiguous schedule identities, and ambiguous or invalid event identities. It identifies retained-event fallback and labels the cost as covering matched games only when the requested scope is incomplete. A full 13-game, 14-market estimate remains an uncached upper bound of 364 credits, not an executable proposal; exact reuse, current mappings, hosted account balance and pending claims still require verification.

The December 9, 20:33 UTC zero-credit discovery again returned seven matched games. Neither team appeared in the available event list for Detroit–Philadelphia, Cleveland–Miami, Portland–Dallas, Denver–Golden State, Utah–LA Lakers or Minnesota–Sacramento, including common nickname aliases. The provider did not disclose why; this does not prove a permanent coverage gap. The script's 154-credit estimate covers seven games and a different 11-player-market scope, not the 14-market full-slate V1 requirement. Its observed 19,970-credit balance is local and is not verified as the hosted account. No paid odds request was made.

At `2026-12-09T22:27Z`, another verified zero-credit event response listed Detroit–Philadelphia, bringing the matching December 10 schedule to eight of 13 games. Neither team appeared in that response for Cleveland–Miami, Portland–Dallas, Denver–Golden State, Utah–LA Lakers or Minnesota–Sacramento; the provider did not explain their absence. At 14 markets and two regions, an uncached eight-game upper bound is 224 credits and the 13-game upper bound remains 364 credits, 64 above the unchanged 300-credit daily ceiling. These are not executable quotes: coverage, retained receipts, claims and hosted account authority remain unverified. The local response reported 19,970 credits, while the read-only local ledger held a stale 5,858-credit balance; neither establishes the hosted provider balance.

At `2026-12-09T23:17Z`, zero-credit discovery listed Cleveland–Miami and Portland–Dallas as well, yielding ten uniquely matched games out of 13. Neither team from Denver–Golden State, Utah–LA Lakers or Minnesota–Sacramento appeared in that response; the provider did not say why. At 14 markets and two regions, ten mapped games have an uncached 280-credit upper bound and all 13 have a 364-credit upper bound. The discovery script's 220-credit estimate instead covers 11 player markets for the ten mapped games, including turnovers, and is not an executable V1 full-slate proposal. The observed 19,970-credit balance is local, not verified hosted authority; retained coverage, claims and actual executable costs remain unresolved. No paid odds were requested.

At `2026-12-10T00:01Z`, another zero-credit event discovery still matched ten of the 13 scheduled games. Neither team in the three remaining matchups appeared in that response; the provider did not explain their absence. The script's 220-credit, 11-player-market estimate is not an all-market V1 authorization or an exact executable cost. Hosted authority, retained coverage and pending claims remain unverified. No paid odds were requested.

At `2026-12-10T00:29Z`, zero-credit discovery again matched ten of 13 scheduled games. The provider listed 11 events, none involving either team in Denver–Golden State, Utah–LA Lakers or Minnesota–Sacramento; their absence remains unexplained. The script's 220-credit estimate covers only 11 player markets and is not an all-market proposal. No paid odds were requested.

At `2026-12-10T00:53Z`, zero-credit discovery listed Denver–Golden State as well, matching 11 of 13 games. Neither team in Utah–LA Lakers or Minnesota–Sacramento appeared in the 12-event response; the provider did not explain their absence. The script's 242-credit estimate covers only 11 player markets. At 15 markets in two regions, an uncached 11-game upper bound is 330 credits and the 13-game upper bound remains 390; neither is an executable proposal. Retained coverage, claims and hosted account authority remain unverified. No paid odds were requested.

At `2026-12-10T01:31Z`, a fresh zero-credit event discovery matched all 13 scheduled games, including Utah–LA Lakers and Minnesota–Sacramento. Their previous absence was therefore not evidence of a mapping defect; the provider did not explain the listing delay. The script's 286-credit figure covers only 11 player markets. The uncached 15-market, two-region estimate is 390 credits, exceeding both existing 300-credit daily and batch ceilings. It is not an executable proposal: reusable receipts, claims, account authority and available daily budget remain unverified. No paid odds were requested.

**Local mixed-market work, not deployed:** Receipt-bound V1 game-line modeling now uses captured team history and the actual post-receipt prediction time. Publication independently replays the captured sources and recomputes the model, quotes and recommendations; stale or altered game-line outputs fail approval. Current-result discovery retains verified game-line candidates and their scoped quotes. Synthetic tests cover tampered output and interrupted mixed-market recovery. Isolated two-, five- and ten-game production-component tests cover all 15 full-slate markets, including turnovers; the two-game case retrieves each of the four game-line markets through the actual chat handler and recovers publications after a Redis restart. The ten-game repeat completed in approximately 267 seconds. An earlier ten-game 15-market run published all ten games, but after approximately 325 seconds only five were returned as current: earlier quotes or evidence had exceeded their five-minute freshness limit. The chat route now reports partial coverage when completed publications are unavailable. These are not browser tests or live verification, and the timing variation leaves hosted runtime and freshness unproven. Game-line-only execution, complete all-market browser initiation, 15-game verification with the 15-market scope and automatic restart discovery remain incomplete; the normal-search all-market restriction remains enabled.

The expanded 15-market scope has an uncached upper bound of 390 credits for all 13 currently mapped games, before retained-receipt reuse. This is not an executable quote: hosted account authority, current coverage and outstanding claims have not been verified. The existing 300-credit daily and batch ceilings are unchanged.

A completely uncached 15-game, 15-market synthetic slate would require 450 credits at two regions per market, exceeding both existing 300-credit ceilings. A valid mixed-retained workload must use genuinely fresh, settled receipts and preserve their original accounting; no cap was bypassed for testing.

The `v1FullSlateExecutionCoordinator` prepares mapped games with player markets through the existing strict-evidence and mixed-custody preflight and can invoke the existing authorized V1 acquisition and publication functions. It stores a signed slate plan and fenced per-game states; an uncertain dispatch is not retried. A fully retained game can be recovered when one verified receipt covers the requested markets; a composite-only retained scope remains unsupported. Isolated Redis tests with mocked preparation, acquisition and publication exercise 2-, 5-, 10- and 15-game state transitions, retained and missing games, concurrent calls, a restart, mapping omission and plan tampering. An additional isolated two-game test uses the real preparation, shared accounting, acquisition, Finder and publication components with simulated providers; the actual chat route then retrieves both games. That earlier test initiated the coordinator directly; the later opt-in search-helper test is described above. Neither exercised an actual browser. The current coordinator detects the existing request-rate limit before dispatch and does not retry an uncertain request. Game-line-only execution, default all-market search initiation, realistic complete all-market delivery, automatic recovery discovery and a consolidated Preview remain incomplete. No deployment or sportsbook acquisition was performed.

After a confirmed acquisition, the coordinator now checkpoints `RESEARCH_READY` before publication, so a Finder or publication failure can be retried without misclassifying the settled purchase as uncertain or dispatching it again. Slate-specific failures are retained as sanitized diagnostics. The Finder event matcher also recognizes both official Clippers name forms while still rejecting ambiguous matches. These changes do not connect the coordinator to normal search or establish full-slate readiness.

When a provider rate window can reopen before both the signed grant and preparation expire, execution waits for it, renews its game lease and rechecks the rate and authorization before dispatch. It does not extend an expired grant or bypass shared accounting; games that cannot safely wait remain ready for a separately authorized continuation.

An isolated production-component 15-game attempt exceeded the five-minute test timeout while other local checks were running. A separate 224-second attempt published ten games and left five `READY` with `V1_SLATE_EXECUTION_RATE_WAIT`; it did not complete the slate or exercise chat delivery. The existing 60-second grant lifetime, shared ten-request rate window, sequential execution and five-minute freshness bounds remain a batching dependency. Neither increasing a test timeout nor silently extending authorization establishes hosted readiness. The Clippers alias fix has a focused matcher test, but its affected game was not reached in this attempt.

Separate isolated two-, five- and ten-game simulated-provider workloads completed through production preparation, acquisition, Finder and publication components, followed by chat-route retrieval and Redis restart. The two-game workload includes the Clippers alias. They still invoke the coordinator directly, use player-points-only fixtures, and do not establish browser initiation, all-market coverage or 15-game completion.

Local receipt parsing recognizes authenticated game-line quotes, and preflight can identify fresh retained markets from settled, identity-bound archived receipts. Mixed-receipt readback reconstructs player-market inputs for Finder, checkpoint recovery and publication approval. Hosted acquisition verifies the settled receipt chain, binds retained sources and any explicit repeat-market intent to the signed plan token, and atomically transfers the event fence only from the exact settled predecessor. Missing or uncertain history fails closed. Isolated Redis tests exercise chained simulated acquisitions and the prepared acquisition path with verified mixed custody; the manual preparation route has not yet been connected to that path. Game-line research is not connected to V1 publication, and the normal-search coordinator still recovers existing publications only. No full-slate acquisition or website delivery is established by these changes.

Isolated Redis tests now verify that one selected game can be bound to exact signed 2-, 5-, 10- and 15-game preflights through V1 capture and settlement. In a separate two-game concurrent test, one game settles despite an uncertain dispatch for the other, and a new run cannot redispatch the uncertain event. This is not a full-slate workflow: the production preparation, authorization and execution path remains single-game and the general runner is not connected to V1 custody. The separate one-game preparation and its safeguards remain unchanged.

The official injury index no longer incorrectly requires the PDF publication date to equal the requested game's slate date. A report published tonight can contain tomorrow's games. Selection still rejects future publications and reports dated after the requested slate; exact game-date/matchup rows, identity, report freshness and source integrity remain independently required. A real-parser current-clock fixture exercises this cross-midnight boundary without treating missing availability as confirmed.

Current research BEST uses an explicitly unvalidated equal-weight percentile heuristic combining supported probability, hypothetical EV, evidence completeness, relative uncertainty and matchup evidence; it does not validate betting edge or premium tiers. Provisional value sorting additionally requires a coherent over/under/push distribution and push-aware EV consistent with the exact quoted price. Missing or inconsistent estimates do not qualify for value sorting. Approved multi-game acquisition reports missing receipts as incomplete rather than discarding other received games. Verified V1 input and candidate checkpoint resumption has isolated coverage, but its integration with the general full-slate acquisition path remains incomplete.

When one previously discovered current publication expires or becomes ineligible, rankings can retain other independently revalidated games and report the unavailable game as incomplete. Integrity failures still fail closed; this recovery has isolated route and component tests, not a genuine current multi-game hosted demonstration.

If a game becomes stale or unavailable during publication recovery, current search preserves other independently verified games and discloses the affected game instead of failing the entire result. At that stage unexpected recovery and integrity failures still propagated; the subsequent change below isolates them by game. Local verification passed 313 focused regression tests, typecheck, scoped lint, a production build and the actual website/backend synthetic recovery scenario without intercepted browser responses; one optional recorded-clock case was skipped. The new partial-failure case itself has isolated tests, not a genuine fresh multi-game hosted demonstration. These changes are not deployed.

Subsequent local recovery changes also preserve independently verified games when another game's publication verification fails, with the failed game excluded and diagnostics recorded. An unresolved acquisition prevents a current publication for that same game from being presented; if no independently verified current game is available, a relevant pending or failed acquisition is reported rather than hidden behind historical results. Rankings restoration rechecks those acquisitions after refresh, retaining unaffected games and disclosing affected games, or explicitly returning the reconciliation error when none remain. Historical research remains available when no relevant unresolved acquisition exists. The new permanent date index covers acquisitions created after the index was introduced, not older unindexed manifests. A focused 214-test run, TypeScript check and isolated single-game Finder/custody/restart workflow passed; one optional recorded-clock workflow was skipped and scoped lint retained one existing warning. These tests use simulated providers and do not verify a connected multi-game coordinator, live research or a hosted deployment.

The local normal-search path now delegates per-game V1 publication read and recovery to a slate coordinator. It runs separate games independently, serializes multiple retained runs for the same game, and uses the existing durable purchase index, fenced run checkpoints and publication registry as its authoritative state. This is only the retained-research portion of the coordinator: automatic preparation, authorized multi-game acquisition, mixed-receipt provenance and V1 game-line publication are not connected. It is not a full-slate implementation or a Preview-ready candidate.

Free individual-player readiness now evaluates the ten supported full-slate player markets using their actual required historical statistics; combined markets require every component. This does not widen the existing paid manual scope, connect game-line V1 research or establish full-slate orchestration. Mixed player-market receipts are reconstructed for V1 publication; prepared acquisitions require a signed custody digest and revalidate the settled chain. The manual preparation route does not yet create such a plan. These changes are not deployed.

An isolated audit recomputed the captured push-aware EV at the recorded price for all 575 retained candidates and found no arithmetic mismatches. The largest captured estimate, 230.4%, used a +2200 alternate price and an unvalidated 14.37% over probability; arithmetic agreement does not validate that probability, tail calibration or the apparent advantage. No verified individual matchup assignments were found in this capture.

Earlier hosted update (December 2): the separately approved single private Preview `dpl_CthworCLb9fHXeWZQKCp3LYCxcJy` was READY with the sealed source, approved Preview-only signing settings, unchanged Production and Vercel Authentication. Actual Redis health confirmed the intended endpoint and retained unprefixed shared-account view with automatic refresh disabled. At that time, the local operator secret differed from Preview, so application-private authority/preparation/results checks were blocked. See [the deployment report and operator action](../reports/nba-private-preview-deployment-2026-12-02.md); this historical report is not evidence of the current hosted configuration.

## Acquisition

- **Forward pathway deployed, fresh authority unready:** Legacy event evidence is preserved and the five known unresolved event IDs are explicitly quarantined at the existing reservation boundary. They do not impose an automatic account-wide ban on unrelated future events. The existing shared account requires matching provider-credential identity, conservative authenticated quota observation and atomic bounded reservation. The approved Preview exposes the authenticated read-only authority and zero-credit preparation path. Its binding was verified, but current provider observation/accounting readiness and fresh authorization remain outstanding. See [the earlier approval proposal and pilot sequence](nba-private-preview-live-approval-2026-12-02.md) for historical context, not a new approval. Historical reconciliation remains open without being falsely marked complete.
- **Partial:** The existing local NBA and hosted V1 paths verify bounded approvals, reserve credits, claim dispatch and capture receipts. Their isolated tests cover failures and restart scenarios.
- **Implemented, configuration-gated:** Local signed-slate, hosted NBA Odds API, and V1-bound reservations now claim the same permanent provider-event key inside the existing atomic Redis daily/account reservation. The credit reservation and event claim commit together; duplicate or uncertain event attempts stay blocked. The local filesystem claim is now read-only legacy evidence, not a new authority. Real event dispatch additionally requires explicit `DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256` and `DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE` bindings to match the active Redis endpoint and namespace.
- **Local history reconciled, global history unresolved:** A read-only local scan found 14 Redis event claims, 2 scope claims, and 2 hash-chain-valid local acquisition ledgers. The Nov. 28 and Nov. 29 runs account for 308 reserved and 258 provider-reported actual credits; all 14 local response files match the ledger hashes and request metadata. Fourteen of 18 machine-local event claims correlate to Redis; four older Nov. 23–24 filesystem-only claims have no retained plan/ledger and remain unresolved. The November hash records 374 spent including Nov. 1–2. See [the sanitized reconciliation report](../reports/nba-acquisition-reconciliation-2026-12-01.md). This is local evidence only; provider billing history and Preview event-level inventory are still absent.
- **Access verified; deployed binding and history unresolved:** The dedicated Redis credential authenticated and the December 2 read-only inventory completed for local history, the shared endpoint's unprefixed ledger, and historical Preview-prefixed data. No outstanding reservation or nonzero pending/unknown field was observed in the inspected ledger hashes. Four legacy filesystem claims, one permanent Preview dispatch marker, provider billing coverage, and the actual deployed shared-ledger binding remain unresolved. Repeating the same supplied connection under two role names is not independent hosted verification. Keychain setup is no longer an outstanding task. No live authority was switched or Production variable changed. See [the current readiness report](../reports/nba-shared-ledger-website-readiness-2026-12-02.md).
- **Incomplete:** Historical, pending and unknown outcomes must be reconciled against the actual stores, private receipts and provider records. Missing keys are not proof that a purchase did not happen. Follow [the owner runbook](nba-acquisition-history-owner-runbook-2026-11-30.md).
- **Incomplete:** Local raw receipts initially reside in a temporary execution directory; durable custody across failure, zero-result runs and partial acquisition is not established end to end.
- **Partial:** The automatic collection path now requests only points, rebounds and assists in two regions and reserves the corresponding six estimated credits. It remains disabled until separately authorized, and its custody and cross-path coordination are not established.

## NBA Research And Website

- **Local price guard and research ranking:** NBA presentation excludes American odds below -600 and deduplicates identifiable cross-book ranking selections, without deleting archived quotes. The 575-candidate completed capture yields 555 historical rows after this guard; the excluded 20 remain archived. Historical estimates remain expired and unvalidated. Multi-factor heuristic ranking, automatic current discovery and publication recovery have local tests and current-clock synthetic website verification; genuine fresh full-slate publication and validated premium classifications are not established.
- **Partial:** Actual Finder, strict public source replay, injury binding and archived publication have synthetic integration coverage. Estimates are unvalidated research; unavailable identity, availability, matchup, scheme, quote, probability or EV must stay unavailable rather than be inferred.
- **Verified synthetically:** The real `/api/ai/chat` route, runner and Finder consume synthetic responses for two games and the three priority player markets; the page contains 12 unique ranked research contracts (one per game/market/side), stores supported NBA V1 projections/probability/EV diagnostics, and keeps every row research-only with zero validated recommendations. AOF Redis restart plus a cold rankings-route import restores all 12 rows as expired research-only history. A concurrent local/hosted reservation race permits one event claim and one settlement. No external provider calls occur in these tests; this does not establish the hosted Redis binding or authorize live spend.
- **Fixed:** Approved acquisition previously stored the durable NBA receipt but ran the Finder cache-only without passing that receipt into the Finder. The runner now converts the validated receipt into `NBAReceiptPropSource` and evaluates it through the real Finder, instead of returning quote-only cards with no rankings.
- **Partial:** Explicit URL sport/date and an explicit saved-session ID now win over conflicting browser session state, verified in desktop and mobile browsers with API calls blocked. Manual ranking rows now stop displaying as current after their quote expires or the matched game starts.
- **Partial:** The main Finder now mounts server-backed saved-history recovery for an explicit NBA session link. It reads only `SAVED_SNAPSHOT`, binds access to a URL-fragment token, rejects query-string credentials and mismatched session IDs locally, and preserves unrelated browser state. Desktop/mobile browser fixtures cover expiry, 121-row pagination, reload and no chat/refresh calls. Browser `sessionStorage` separately restores at most 40 research-only cards with prices marked expired. The browser fixtures mock the snapshot API; they do not prove private storage durability across a real server restart or a real authorized hosted session.
- **Incomplete:** Complete genuine player-level evidence for minutes, usage, role, injuries, rotations, opponent tendencies, scheme, pace, fatigue, rest and travel remains dependent on source availability and explicit provenance. `MOST LIKELY`, `BEST VALUE` and `LOW THRESHOLD` must not imply validated picks or invent missing estimates.

## Predictive Validation

- **Partial:** V1 pricing and push-aware EV calculations, research ranking and statistical outcome grading have offline tests. Statistical grades are not verified sportsbook settlement. A read-only December 9 audit applied the existing exact-identity grader to the original 575 retained selections and archived the final public boxscore: 535 raw rows were statistically graded (203 wins, 332 losses), while 40 Ty Jerome rows were rejected because the final boxscore lacked that player. Absence does not establish a sportsbook void. Cross-book and alternate-line rows are correlated; these raw counts are not independent samples, a registered prospective cohort, profitability or validated tier evidence. No hosted record was rewritten.
- **Implemented locally, diagnostic only:** The existing validation report now includes model and no-vig market log loss alongside Brier score and calibration. Both log-loss metrics use integrity-verified win/loss records with actual outcomes; pending, push, void, ungradable and missing-actual records are excluded. Empty eligible cohorts return unavailable metrics, not zero. Existing unvalidated, legacy-settlement and reconstructed-cohort limitations remain unchanged.
- **Partial:** Prospective V2 capture now rejects integer lines because its frozen model does not provide push probability. Half-point capture and the V1 handoff are tested without network or paid access.
- **Incomplete:** [The November 28 V2 report](../reports/nba-v2/validation.json) uses historical reference lines, not matched sportsbook contracts or an untouched prospective cohort. It reports 4,596 predictions, Brier 0.2361 versus a 0.2468 prior-only baseline, log loss 0.6648 versus 0.6868, and calibration error 0.0229. These are exploratory retrospective metrics, not validated probabilities or returns. Some model constants differ from the report and require reconciliation.
- **Incomplete:** A registered future cohort, immutable original predictions and evidence, outcome linkage, push/void handling, market and tier breakdowns, baseline comparisons and uncertainty analysis are required before validation or any NUKE/ELITE/SHARP claim.

## Automation And NFL

- **Incomplete:** Manual real website acquisition, shared authority, restart recovery, monitoring and no-retry reconciliation must be proven before automatic daily collection can be activated. The V1 cron reports not configured; no recurring paid activation was performed.
- **Incomplete:** NFL is independent and follows NBA. Its live one-shot custody, exact-scope authorization, candidate capture, kicking-market grading and validation remain unverified.

## Latest Local Acceptance

- The corrected isolated Chrome/Next workflow passed for two games across all 15 supported markets. Its active execution deliberately waited 305 seconds so prepared evidence and initial quotes expired, then used a separate simulated operator approval to refresh and delivered complete, current verified snapshots. BEST, MOST LIKELY, BEST VALUE, LOW THRESHOLD, the 25-result cap, the -600 price floor, browser refresh and Next-server restart passed; the synthetic dispatch guard confirmed no more than one replacement request per event. Preparation was 1.7 seconds and execution/delivery 334.6 seconds, including the deliberate delay. This is synthetic/local evidence, not genuine fresh NBA research or hosted verification.
- The latest failed preparation was traced to inconsistent synthetic source timestamps: the scoreboard event began at `2026-12-15T04:30:00Z`, while its target ESPN summary still claimed `2026-12-14T23:21:11.790Z`. Game-line readiness correctly rejected the resulting `INVALID_INPUT` projection as `GAME_LINE_EVIDENCE`; no freshness or evidence guard was weakened. The fixture now binds both sources to the same start time. Five-, ten- and fifteen-game reruns after this correction remain pending. The failed response also incorrectly said shared accounting was unavailable when no game prepared; the chat route now reports that only when accounting is explicitly false, with a focused regression test.
- The 5/10/15-game workflows cited in earlier records used isolated synthetic credit headroom, not the live ledger. Main-workspace `NBA_FULL_SLATE_BATCH_CREDIT_CAP` remains 300; no paid sportsbook acquisition, credential update or Production change occurred.
- The Redis-backed multi-game coordinator suite passed 22/22 cases, including concurrent 2/5/10/15-game execution, interrupted-worker recovery, duplicate-spend prevention and retained-game reuse. The combined coordinator and game-line availability regression run passed 81/81 tests. Evidence-only republication, original receipt preservation, current-quote reuse and snapshot revision tests passed 24 selected cases across five files.
- The availability chat test now explicitly stubs schedule lookup and fakes only `Date`, avoiding a frozen retry timer during offline route tests. This changes test isolation only; production availability still requires independently verified, current injury and lineup evidence.
- The browser verifier accepts either supported quote-expiry response contract: HTTP 503 with `NBA_SLATE_QUOTE_REFRESH_CANDIDATE`, or HTTP 200 with `quoteRefreshRequired: true` and `currentCoverageComplete: false`. In either case the interface withholds stale rankings and enters the separately authorized refresh flow.
- Hosted Preview verification, genuine paid acquisition, validated prediction performance and recurring operation remain unverified and approval-gated.

## Latest Local Checks

- The prior snapshot-size failure is fixed at the storage boundary: `v1PrivateBlob` compresses logical evidence objects above 32 MiB under their existing content-addressed key, verifies/decompresses them on read with a 64 MiB output bound, and continues reading legacy raw objects. `v1ManualPreparation` now uses that same 64 MiB bound as strict restoration; it preserves raw evidence hashes, secret scanning and readback verification. Focused preparation and blob tests pass 22/22; the production build, TypeScript, and scoped ESLint pass. This fix is included in the current Preview. Its hosted normal-search attempt now reaches the no-quote credit guard; no runtime log confirms that the particular oversized-object path was exercised.
- The main workspace and isolated candidate's `build` and `build:verify` scripts now use Next.js's documented webpack mode: Turbopack failed to resolve `@vercel/turbopack/postcss`, and the registry has no such package. Both production build commands passed using the candidate's existing local dependencies; this fix adds no dependency, and no deployment occurred.
- The 15-game timing artifact contains 14 completed `PUBLISH` spans and one unmatched start while the browser acceptance delivered all 15 games with current coverage. The completion-timeout regression shows how diagnostic persistence can remain unknown despite successful delivery, but the specific historical event is still unattributed and is not counted as a successful span. The verifier now preserves each future unknown event's run ID and attempt ID and checks whether a durable-publication record exists.
- December 9 final selected regression: 336 tests passed across 26 files, plus eight Node tests. Coverage includes retained receipts, the preserved 11-market local engine, full-slate scope, unique event binding, fail-closed receipt outages through actual chat/planning routes, bounded signed grants and real loopback confirmation for 2/5/10/15-game fixtures, permanent duplicate fences, canonical acquisition with isolated real Redis, outcome grading and diagnostic model/baseline log loss. TypeScript, scoped ESLint and the final-source isolated production build passed.
- The final built website separately passed the current-clock synthetic 35-player real Chrome/Next/backend workflow again: interrupted candidate recovery, competing publication lease, rankings, LOW THRESHOLD, prices, #25 pagination, refresh, server restart and unauthorized denial, without intercepted browser responses. One optional recorded-clock capture scenario was skipped because no replay capture was supplied. This is not genuine fresh NBA acquisition or deployment of the local changes.
- December 8 final selected regression: 709 tests passed and 2 conditional scenarios skipped across 27 files, including actual isolated Redis restart tests. Current-clock actual Chrome/Next verification separately passed with interrupted individual research, competing publication recovery, all ranking controls, #25 pagination, refresh, server restart and unauthorized denial. The production build and typecheck passed; scoped lint has no errors and existing unused-symbol warnings. Genuine retained-data actual-route verification separately preserved 575 candidates and automatically discovered 975 candidates across both completed runs, with no purchases or remote writes. These checks do not prove genuine hosted fresh research or complete full-slate acquisition.
- Earlier forward-path verification: 542 tests across 31 files, 55 adjacent safety tests across 6 files, 22 Node reconciliation/grading tests, and 4 desktop/mobile browser cases passed. The earlier sealed 710-file private Preview candidate passes an exact-source offline production build and isolated typecheck. Hosted authority comparison and real fresh NBA results are not yet proven; approval is required for the proposed Preview-only signing settings, one protected deployment and free preparation. Paid research remains a separate exact-scope approval.
- Latest December 2 consolidated run: 458 tests passed across 22 files, 17 focused Node tests passed, and 3 desktop/mobile browser cases passed using historical real inputs or explicit fixtures. TypeScript passed. LOW THRESHOLD now excludes stale/started/unavailable/identity-conflicted diagnostics from current research. Redis restart recovery preserves original quote contracts and cannot bypass durable publication proof for current probability/value rankings. See [current evidence and blockers](../reports/nba-shared-ledger-website-readiness-2026-12-02.md).
- December 2 authentication investigation confirms the existing Upstash resource and its Preview/Production project connection, but live credential reuse and the read-only inventory remain blocked. The user's direct HTTP 401 is not a namespace/wrapper error; built-in read-only tokens also restrict SCAN. No secret decryption, token rotation, deployment, or live-storage write was performed. See [the diagnosis and executed checks](../reports/nba-redis-authentication-diagnosis-2026-12-02.md).
- December 2 isolated verification: 63 website/operator/cache-only tests, 176 broader website/storage/presentation tests, 53 real isolated Redis/shared-ledger/website-restart tests, 4 loopback broker tests, and 9 diagnostic/wrapper tests passed. The initially skipped real-Redis website test passed when rerun with the existing isolated Redis build. These checks do not prove current live hosted access or genuine priced NBA results.
- Offline research, pricing, rankings and grading: 156 tests passed.
- Scheduler, disabled-by-default activation and manual ranking freshness: 46 tests passed in the broader sweep; focused cost-alignment checks passed separately.
- Isolated Redis local budget and crash recovery: 31 tests passed after correcting a UTC month-boundary test assertion. Authentication and rankings tests passed in the same broader sweep; the original sweep had one month-boundary failure, now fixed in the focused rerun.
- Cache-only prospective capture and V1 handoff: 17 tests passed, including integer-line rejection.
- Explicit URL scope browser check: desktop and mobile passed with research APIs blocked.
- Shared acquisition ledger and local dispatcher: 38 focused tests passed, including real-Redis contention, endpoint/namespace binding, restart persistence and fail-closed dispatch.
- Real chat-to-Finder-to-Redis-restart integration: 1 two-game test passed with synthetic provider responses; it verifies 12 unique ranked research-only rows across three markets, supported model diagnostics, zero validated recommendations, per-event claims/cost accounting, durable session restore, and expired-quote labeling after restart.
- Concurrent acquisition isolation: real isolated Redis test races local and hosted paths for one event and verifies a single winner, charge settlement and permanent duplicate fence.
- Latest shared-ledger, two-game website/restart, full-slate/chat, and dispatch-safety run: 96 tests passed across 6 files; final `npx tsc --noEmit` passed. Frozen V2 hash and focused V2 tests were rechecked separately.
- Saved NBA history, presentation, recovery, rankings route and V2 projection/diagnostic checks: 209 tests passed; `npx tsc --noEmit` passed. Both frozen V2 source hashes now match `reports/nba-v2/prospective-freeze-v1.json` exactly (`earlySeason.ts`: `7ef116fc0238897c9637b811f43103d71bb28cb1b4c6b4c4cdc3397da7d701f7`; `diagnostics.ts`: `0d82ab763958d3ce678b591023bcaa7cdcd44241cf4d7a2949a4fb8ab7a528b5`). Whole-number prospective V2 capture remains blocked because the frozen model has no push probability.
- `components/researchRecovery.test.ts`: 30 tests passed. These verify recovery contracts and browser-session behavior, not a live server-restart journey.
- Saved-history browser replay: desktop and mobile passed both original-rows and synthetic 121-row pagination cases; explicit scope browser replay passed. Requests were fixture-intercepted against the local workspace's Next server, with zero chat or provider calls.
- These checks use synthetic or offline data. They do not establish live deployment readiness, predictive performance or end-to-end paid acquisition.

## Approval-Gated Next Steps

1. Inside the requested six-hour pre-tipoff window, refresh the game mapping, public and
   injury evidence, balance, eligibility and duplicate claims. Prepare the
   exact one-game market scope and expiry without purchasing odds.
2. Obtain the operator's separate website budget and exact-scope passkey
   authorizations for the approved one-time acquisition. Preserve all
   budget, passkey, receipt and duplicate-request controls. Never retry an
   uncertain dispatch without reconciliation.
3. After authorization, verify genuine receipt-backed pricing, rankings,
   hosted cards and persistence. Full-slate operation is not a prerequisite
   for the first controlled game.
4. Preserve original pregame prices, predictions and evidence; evaluate
   calibration and baselines before making reliability claims.

## Consolidated receipt-to-website candidate (current baseline)

- Three clean candidates are staged under the session workspace at
  `nba-delivery-consolidated-candidate-v2/`. Their source hashes remain
  unchanged and no secrets were copied into the candidate trees. The final
  coordinator and website are deployed as protected Previews, and the worker
  image is deployed to the existing `deepside2-worker` custom environment.
  No project environment-store or provider-credential changes, Production
  changes, or sportsbook requests were made.
- The website starts from the previously deployed retained-results Preview
  (`664c22d0c02c0efebf86267bf83da1cef62c669392c255fa912dcb372d9baf6e`) and
  includes the current purchased-research delivery, saved-session filters,
  and five-tab result changes. Its 851-file candidate hash is
  `50348dcd4fe74cce8b2b5e2a6f94f6b7f749a8cf51b4256ebefe9f77338ce03f`.
  It contains the retained 575-candidate audit unchanged: 501,762 compressed
  bytes, SHA-256
  `fea3e0dc1f9a9b15ddfa0207ef01cb56613f85a68692f81fd7ef5941a2e0260e`.
  That audit remains historical, expired and unvalidated.
- The 716-file coordinator candidate is based on the recovered,
  manifest-verified `dedicated-coordinator-stage-3` source (baseline digest
  `92e5afcc31312bd55eca3bf23c4370974b9e271c52212981388bc24051868dc3`) and
  has candidate hash
  `2315a83325ace6b073555f1c08a5e5a67d8b8b6a7e8794cd505cbe32ff759796`.
  Its minimum backend overlay is the hosted-acquisition and worker routes,
  stable session persistence, V1 checkpoint/progress and streaming recovery,
  fenced worker/result delivery, and the new `v1WorkerResultSession.ts`.
- The 836-file worker candidate uses the existing v4 baseline
  (`9a2ab34203c32cd76e5f31c6fea622e828d7944acad6337dd3e2daa6c3e8f388`) and
  has candidate hash
  `238af6ee025f2d49aba166b37fe6e94a5b27999ae8e11c7f93daac6f4996b953`.
  It includes the Finder runner/thread and coordinator waker, protected
  artifact network policy, matching V1 recovery sources, and the daemon
  Dockerfile. Its player-model source manifest now matches the website and
  coordinator at `33309730a635f956cdd46ff43c2baab30828df2a14ca51d90a4e20beee084f53`.
- Each candidate passed `npm run build:verify` with Next.js 16.4.6 webpack,
  TypeScript, and model-source integrity checks. The V1 handoff/session,
  worker, wake and route tests passed 52/52 across five files; the preceding
  saved-results/filter verification passed 265 focused tests. Post-build
  cleanup restored source manifests and all candidate trees reverified with
  no unlisted files or hash mismatches.
- **Protected Preview deployments:** coordinator `dpl_9VAxq953XH1hLFf2nLTxSnCwhgKj`
  is Ready with the worker handoff and verified-ranking snapshot enabled.
  Paid-research and auto-refresh flags remain disabled. Website
  `dpl_GvpaqPE7rpAi2CbpdhR2JwsuKDLT` is Ready and the approved stable Preview
  alias `deepside-nba-web-20261227.vercel.app` points to it. The website uses
  the coordinator branch so the already-configured bridge secret and
  protection-bypass secret are available at runtime; both were blanked at
  build time. Website sportsbook keys were blanked at build and runtime.
- **Existing worker updated in place:** custom-environment deployment
  `dpl_9Nn5dRh1PASScGiHPXRdK24xn5Ju` is Ready in `deepside2-worker`, retaining
  one `iad1` instance requesting `2Gi`. Its wake URL is the final coordinator
  Preview; `DEEPSIDE2_FINDER_WORKER_HANDOFF=true`. The Docker Desktop binary
  already present on the host was used; no Podman or additional infrastructure
  was installed. Existing VCR images were still available, but their source
  predated this consolidated candidate, so the staged worker was built and
  pushed without storage or sportsbook credentials. The deployed image is
  `sha256:f5ca11409145e9ef908912822ce0373736acc74383124853213b0b1a786db912`.
- The worker emitted `READY` and had no daemon error-level logs. The final
  read-only queue/lease check found zero queued, running, interrupted,
  malformed, or orphaned jobs; zero active leases; 66 leases scanned; and 15
  expired leases. It made zero storage writes, read no provider credential,
  and issued zero paid requests. Production remains on
  `dpl_APmfyNJ1RxNwHzqtEDVHgctZ1SWF`; only the approved Preview alias changed.
- Operator-confirmed hosted historical display: the December 8 view shows 25
  ranked selections from the 575 archived candidates in all five tabs, with
  odds, projections, probability estimates, EV, and expired/unvalidated labels.
  Opponent identity remains unverified, and individual-tab behavior plus
  refresh persistence still need confirmation. The archive remains historical,
  expired, and unvalidated; it is not fresh research or validated model output.
- **December 28 slate acquisition scope: approved by the operator, not yet
  passkey-authorized or dispatched:** the public
  ESPN scoreboard listed four scheduled games. A zero-credit provider events
  lookup (`x-requests-last: 0`) reported `x-requests-remaining: 19738` and
  unambiguously matched two games at a 10-minute start-time offset:
  - ESPN `401910207`, Toronto Raptors vs. New Orleans Pelicans, `2026-12-29T00:30Z`;
    provider event `ceaad85f17bd8cb38c3d891b53f18dc7`, `2026-12-29T00:40Z`.
  - ESPN `401910208`, Boston Celtics vs. Cleveland Cavaliers, `2026-12-29T01:00Z`;
    provider event `c8af0d9a043ca46ba977a5446546b950`, `2026-12-29T01:10Z`.
  Phoenix Suns–Golden State Warriors and Denver Nuggets–Minnesota Timberwolves
  had no provider event match within 30 minutes and are excluded until identity
  and timing can be revalidated. The operator approved only the two mapped
  games and acknowledged that the 60-credit estimate is not a hard cap.
- Proposed scope is two event-specific odds requests, regions `us` and `us2`,
  American odds, and the 15 existing markets: `h2h`, `spreads`, `totals`,
  `team_totals`, `player_points`, `player_rebounds`, `player_assists`,
  `player_threes`, `player_blocks`, `player_steals`, `player_turnovers`,
  `player_points_rebounds_assists`, `player_points_rebounds`,
  `player_points_assists`, and `player_rebounds_assists`. The estimate is
  30 credits per event / 60 total based on the last prepared per-game quote;
  this is not a guaranteed spending cap. Proposed guardrails are no retries,
  no extra games or markets, and stop if the fresh coordinator quote exceeds
  60 credits or either mapping is ambiguous. The earliest-event cutoff is
  `2026-12-29T00:30Z`. Final ledger budget and scope must be revalidated before
  a separate passkey grant. No paid odds request, execution ID, or passkey
  grant has been created for this scope.
- The next verification target is automatic receipt-backed research, pricing,
  ranking, and publication from the approved December 28 acquisition through
  the existing worker to the five-tab interface. It remains pending separate
  passkey authorization; no fresh acquisition has been made. The operator
  approved the two-game scope and understands the 60-credit figure is an
  estimate, not a hard cap.
- The deployed website control accepts one researched game per prepared plan.
  Therefore this approved test must run as two sequential event plans under a
  cumulative 60-credit / two-request authorization. Each exact plan still
  requires a browser passkey assertion; that user-bound assertion has not been
  completed in this session.
- Operator reports that the free December 28 research completed and the
  existing operator session is active, but the hosted-acquisition panel is
  stuck showing a prior failed acquisition. Its prior execution must be
  reconciled before clearing browser tracking or preparing another event.
- The previously verified Oklahoma City–Houston run is execution
  `2cc00074-932a-44b2-adb9-507a4c66f050`, receipt run
  `84ff1286-71f3-4904-aaa6-33e00e92416f`, with a confirmed 28-credit
  settlement and retained receipt. The worker failed after the preparation
  expired (`V1_SLATE_WORKER_INCOMPLETE` / `V1_SLATE_EXECUTION_PREPARATION_EXPIRED`);
  its game remains `RESEARCH_READY` and publication is incomplete. This was a
  post-acquisition failure, not an unsettled or uncharged request. The ID shown
  in the operator's current browser panel has not yet been matched to this run.
  No retry or new odds request has been made.
- The current hosted-acquisition panel keeps local execution tracking after
  `FAILED` and offers a clear/track-another action only after `COMPLETED`.
  Its status response does not include provider spend settlement. Do not clear
  any server-side job, receipt, or ledger state. The exact browser key
  `deepside2.nba.hosted-acquisition` stores only the execution ID used for
  status polling; removing that one local entry restores the selector without
  deleting the saved research. The next plan still requires exact passkey
  approval, and the coordinator rejects pending or uncertain budget state.
- Operator reports that the local reset restored the game selector and the
  existing 60-credit / two-request authorization is active. Preparing Toronto
  vs. New Orleans returned only “Game preparation is unavailable. No quote
  request was made.” The client converts every non-2xx response to that generic
  message; the preparation route also converts internal failures to
  `PREPARATION_UNAVAILABLE` without logging the cause. Its README says the
  route is not deployed and describes an older December 16 full-slate scope,
  while the current UI calls it for a single December 28 game. Therefore the
  exact runtime failure is not recoverable from this response; route absence
  or coordinator bridge/preparation failure is likely, not yet proven. The
  attempt made no paid odds request and did not issue a plan grant. Keep the
  existing authorization; do not create another budget.
- The daemon's estimated provisioned-memory cost remains about $15.48/month
  for `2Gi` before plan credits, plus active CPU/storage usage; no aggregate
  spending cap is verified.

## Preparation bridge remediation, December 28, 2026

- Vercel request records identify the failed path precisely: the protected
  website Preview returned 503 for `POST /api/nba/research/preparation`
  (`dpl_GvpaqPE7rpAi2CbpdhR2JwsuKDLT`, request
  `4txbp-1798432285791-653d4881a557`), followed 640 ms later by 503 from
  `POST /api/nba/research/coordinator-bridge` on the coordinator Preview
  (`dpl_9VAxq953XH1hLFf2nLTxSnCwhgKj`, request
  `6ngqf-1798432286431-0e095a495ec7`). The coordinator route also returned
  200 for earlier bridge requests. Both route artifacts were present in those
  deployed builds, so this was not a missing-route or disconnected-bridge
  failure.
- The exact failing operation inside preparation could not be recovered:
  the coordinator and preparation catches replaced internal failures with
  generic 503 codes, the browser client discarded the response body, and
  Vercel retained neither matching runtime logs nor traces. The observed
  503 therefore does not establish a provider, mapping, storage or ledger
  failure. The fix now preserves only validated `PREPARATION_*`,
  `V1_SLATE_*` and `COORDINATOR_BRIDGE_*` diagnostic codes, logs only those
  codes, and gives the operator UI a safe explanation. Unknown exception
  text remains hidden; preparation responses still state that no request
  was started and no grant issued.
- Focused verification passed: 67 tests across preparation, bridge and
  hosted-client suites (2 skipped), `tsc --noEmit`, targeted ESLint,
  whitespace checks and source parity between the tested files and isolated
  candidates. Both Vercel Preview builds reached READY and their output
  manifests include preparation, hosted-acquisition and coordinator-bridge
  routes as appropriate. The coordinator candidate excludes the private
  operator-rotation runbook from its upload.
- After the already approved Preview update, coordinator deployment
  `dpl_Gsi4UwVNiehiT1BM1LDq46C35nkb`
  (`https://deepsidee-61rg3nqn4-deepside.vercel.app`) and website deployment
  `dpl_26XtQse1x6evLNbz47iUmAiqoiT8`
  (`https://deepsidee-osko7yj3h-deepside.vercel.app`) are READY and protected
  by Vercel Authentication. The stable aliases now target these deployments:
  `https://deepside-nba-coordinator-20261227.vercel.app` and
  `https://deepside-nba-web-20261227.vercel.app`. Both deployments retain the
  coordinator branch metadata. The website has empty odds-key overrides and
  points to the protected coordinator; existing branch-scoped secrets were
  not read, rotated or changed. The Vercel environment store, worker and
  Production were not changed, and no sportsbook request was made.
- Hosted response/UI verification remains blocked: Computer Use could not
  initialize because macOS denied its helper-app operation. No SSO/passkey
  bypass or direct endpoint fetch was attempted. The operator must open the
  stable website Preview, confirm the existing research-only session, and
  retry free preparation for Toronto–New Orleans. This must not submit a
  quote request. Report the resulting safe failure code or the prepared
  plan's exact scope and estimate before any separately authorized paid
  execution. The active two-game authorization was not recreated.

## Bridge configuration binding diagnosis, December 28, 2026

- The latest website request returned `COORDINATOR_BRIDGE_CONFIG_INVALID`
  before a matching coordinator request appeared. The website's bridge
  function rejects an absent/invalid protection-bypass value before signing
  and forwarding the request. It also requires the bridge signing secret.
- Read-only Vercel metadata, requested with decryption disabled, confirms
  `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS` and
  `DEEPSIDE2_COORDINATOR_BRIDGE_SECRET` exist only as Preview variables scoped
  to Git branch `deepside-nba-coordinator-20261227`; no values were read or
  changed. The affected deployments report `source: cli`, `target: null`, and
  only `githubCommitRef` metadata. Metadata alone does not prove those
  branch-scoped values were bound to the deployed functions.
- Vercel's documented local/prebuilt workflow requires pulling the Preview
  variables for the selected Git branch before building; supplying branch
  metadata at upload time does not substitute for that step. The existing
  branch's `vercel.json` also sets `git.deploymentEnabled` to `false`, so a
  Git push is not an automatic-deploy workaround. This is the strongest
  supported explanation for the pre-forward failure, but the runtime does not
  expose variable presence, so the exact missing binding is not yet
  empirically distinguished from another invalid bridge setting.
- The shortest supported repair is a protected Preview build from the
  isolated website/coordinator candidates with the existing branch Preview
  bindings loaded by Vercel CLI, preserving the website's explicit empty
  sportsbook-key overrides and the coordinator's existing credential
  isolation. A Vercel pull/run can make existing secrets available to the
  build process; do not print, inspect, commit, or change those values. This
  deployment requires explicit approval before execution. No deployment,
  environment edit, alias change, paid request, or Production action occurred
  during this diagnosis.
- After approval, the isolated website build was attempted with
  `vercel env run --environment=preview --git-branch=deepside-nba-coordinator-20261227`.
  Vercel CLI refused to pull the two sensitive branch-scoped values and emitted
  only `[SENSITIVE]` placeholders. The nested `vercel build` then stopped
  before compiling source with `Could not load the embedded vlt Builder
  graphs`. The generated placeholder environment file and partial build output
  were removed without inspecting their contents; no deployment, alias
  reassignment or provider request occurred.
- **Historical local-build blocker, superseded below:** the authenticated
  `vercel env run` attempt could not pull the write-only branch secrets, and
  its nested local builder stopped before compiling. This applies to the
  local/prebuilt path only; it did not establish that a source-based CLI
  deployment could not receive the Preview bindings. The failed attempt made
  no deployment, alias change or provider request.

## Bridge bypass binding correction, December 28, 2026

- The operator-confirmed free preparation returned
  `COORDINATOR_BRIDGE_PROTECTION_BYPASS_INVALID`. No quote was requested, no
  paid request or grant was issued, and the existing 60-credit/two-request
  authorization was not changed.
- The failure is raised before `fetch` in
  `lib/nba/coordinatorBridge.ts`: the website-side
  `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS` must be present, at least 16
  characters, and contain no whitespace. Therefore this response proves that
  the outbound coordinator call did not occur; it does not implicate the
  coordinator URL or its request header.
- Decryption-disabled Vercel metadata confirms a sensitive
  `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS` Preview variable scoped to branch
  `deepside-nba-coordinator-20261227`; the HMAC signing secret has the same
  Preview/branch scope. A second sensitive bypass variable with no branch
  metadata also exists. No values were read or changed. Project settings still
  report Vercel SSO enabled for all deployments. The Vercel project metadata
  endpoint does not expose a safe match check between a stored bypass value
  and the project's active automation-bypass secret; do not call mutating
  bypass APIs for inspection.
- The immediately preceding website deployment command carried
  `githubCommitRef` but omitted `githubDeployment=1`. Vercel's
  [CLI branch-association documentation](https://vercel.com/docs/cli/deploy#associate-a-cli-deployment-with-a-git-branch)
  requires both fields for a CLI upload to associate it with a GitHub branch
  and select branch-specific Preview variables. Earlier claims that those
  uploads had proven secret binding were not verified and are superseded.
  Older coordinator/website deployments also expose only `githubCommitRef` in
  their API metadata; that alone cannot establish whether the marker was
  supplied or whether the branch variables were consumed.
- The website-to-coordinator target remains the pinned unique coordinator
  origin `https://deepsidee-61rg3nqn4-deepside.vercel.app` plus
  `/api/nba/research/coordinator-bridge`; its SHA-256 pin was locally
  rechecked as `4cf2f32a64df60740ed418710f166020311e3bf4d9162e47b0174a124046448c`.
  The bridge sends `x-vercel-protection-bypass` for Vercel edge access and
  `x-deepside-coordinator-signature` for the coordinator's HMAC verification.
  It does not use `Authorization: Bearer`; that header is separately required
  by the worker-wake endpoint, not this bridge.
- The website was redeployed from the unchanged isolated source with both
  `githubDeployment=1` and
  `githubCommitRef=deepside-nba-coordinator-20261227`, while preserving the
  empty sportsbook-key overrides and existing branch-scoped credentials:
  `dpl_CGSBWfKdxWZCDWiKyAtwhwm7iJVi`
  (`https://deepsidee-kw2zznyky-deepside.vercel.app`) is READY. The approved
  stable website Preview alias now targets it. The coordinator, existing
  worker, passkey, secret values, Production and acquisition authorization
  were not changed. Project SSO protection remains enabled for all
  deployments.
- The deployment API still reports `source: cli`, `target: null` and
  `githubCommitRef`; those metadata alone do not prove the runtime received
  the branch variables or that the bypass secret matches an active Vercel
  automation-bypass entry. Hosted free preparation must verify this.
- The suggested Prepare-only retry was later completed; its coordinator-side
  result and the specific receiver configuration mismatch are recorded below.
  Do not repeat it against the unchanged coordinator deployment.

## Coordinator receiver branch-binding diagnosis, December 28, 2026

- The free Prepare-only request at `2026-12-28T05:42:58.213Z` reached the
  coordinator function on
  `dpl_Gsi4UwVNiehiT1BM1LDq46C35nkb` and returned
  `COORDINATOR_BRIDGE_CONFIG_INVALID`. No quote, sportsbook request, or
  acquisition was started. This is a later failure stage than the earlier
  website-side bypass rejection.
- The sanitized CLI invocation that created that coordinator deployment
  (`2026-12-28T04:54:16.062Z`) supplied
  `githubCommitRef=deepside-nba-coordinator-20261227` but omitted
  `githubDeployment=1`. Its nonsecret receiver settings were
  `DEEPSIDE2_COORDINATOR_RUNTIME=true`,
  `DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED` empty, and
  `DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN=https://deepside-nba-web-20261227.vercel.app`.
  The origin matches the stable website Preview alias, and the deployment is
  the Preview coordinator.
- The current website deployment
  `dpl_CGSBWfKdxWZCDWiKyAtwhwm7iJVi` was created with both branch-association
  metadata fields and its request reached the coordinator route. This
  establishes that the website forwarded to the pinned coordinator through
  Vercel protection; it does not establish that the receiver accepted the
  HMAC.
- The isolated coordinator receiver requires a valid
  `DEEPSIDE2_COORDINATOR_BRIDGE_SECRET` and
  `DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN`; it also checks Preview runtime,
  `DEEPSIDE2_COORDINATOR_RUNTIME=true`, and bridge forwarding disabled.
  Coordinator URL/hash and protection-bypass validation are sender-only and
  do not run on this receiver path. The role settings and website origin are
  explicitly correct in the deployment invocation. The bridge secret exists
  only as a branch-scoped Preview variable. Therefore the confirmed
  deployment mismatch is the missing GitHub branch-association marker on the
  coordinator CLI deployment, which prevents reliable binding of that
  branch-scoped receiver secret and explains the receiver's generic
  configuration failure. Secret values were not read or changed.
- The first corrective action was a coordinator-only Preview deployment
  from the existing verified
  `nba-delivery-consolidated-candidate-v2/coordinator` source with both
  `githubDeployment=1` and
  `githubCommitRef=deepside-nba-coordinator-20261227`, preserving receiver
  role settings, website origin, provider credential isolation, and
  branch-scoped secrets. After deployment, routing verification found that
  the website also needed its pinned coordinator URL/hash updated in a
  separate protected Preview deployment; no worker, SSO, Production, or
  acquisition-authority changes were needed.
- The operator approved one coordinator-only Preview redeploy and stable
  coordinator alias reassignment. Deployment
  `dpl_D6YuZo1vKkaZ2FDpm3FmveRwyuGC`
  (`https://deepsidee-iwwy6eqzv-deepside.vercel.app`) reached READY, remains
  protected by Vercel Authentication, and reports
  `githubDeployment=1` plus
  `githubCommitRef=deepside-nba-coordinator-20261227`. The Vercel Preview
  environment inventory confirms the bridge secret remains scoped to that
  branch; no secret values were read or changed. The stable coordinator alias
  now points to this deployment.
- Routing verification found a further dependency: the website deployment
  `dpl_CGSBWfKdxWZCDWiKyAtwhwm7iJVi` explicitly pinned
  `DEEPSIDE2_COORDINATOR_BRIDGE_URL` to
  `https://deepsidee-61rg3nqn4-deepside.vercel.app/api/nba/research/coordinator-bridge`
  and the matching origin hash
  `4cf2f32a64df60740ed418710f166020311e3bf4d9162e47b0174a124046448c`.
  That URL resolves to the old coordinator deployment
  `dpl_Gsi4UwVNiehiT1BM1LDq46C35nkb`; it is not the stable alias, and Vercel's
  alias inventory does not list it as an assignable alias. Moving the stable
  coordinator alias therefore does not change the website's pinned target.
- The operator approved preserving the website source/interface and updating
  only the coordinator URL/hash. The existing website candidate passed all
  851 manifest-file hashes. Protected Preview deployment
  `dpl_Gc4hTztpCk5KNuWoC9TDb9LMFX11`
  (`https://deepsidee-juz3wcirk-deepside.vercel.app`) reached READY with
  `githubDeployment=1` and
  `githubCommitRef=deepside-nba-coordinator-20261227`; it explicitly sets
  empty website sportsbook-key overrides and pins the coordinator to
  `https://deepsidee-iwwy6eqzv-deepside.vercel.app/api/nba/research/coordinator-bridge`
  with origin SHA-256
  `3d08c0b631732b3982943bca0c690ab4edd79875393a10336dad738085dbfde6`.
  The stable website alias now points to this deployment. Both Preview
  deployments remain protected by Vercel Authentication.
- Both deployment records now carry the required branch-association metadata.
  The Vercel environment inventory confirms the coordinator bridge secret and
  the website's protection-bypass secret exist as sensitive Preview variables
  for `deepside-nba-coordinator-20261227`; values were not read or changed.
  The website targets the coordinator's unique deployment origin and matching
  hash, while the stable aliases independently target those same deployments.
  This is the required paired binding: coordinator branch association selects
  its receiver secret, and each website deployment must pin the active
  coordinator deployment origin and its SHA-256. Moving either stable alias
  alone does not update the website's pinned destination.
- The existing `verify-hosted-bridge.mjs --prepare` ran server-side using the
  protected Preview and existing operator session; it requested no quote,
  grant, or paid acquisition. It reported
  `BRIDGE_READ_ONLY_PASSED` (`forwardedStatus: 404`, `paidRequests: 0`). Vercel
  request records confirm the new website's signed GET was forwarded to the
  new coordinator bridge: website `GET /api/nba/research/hosted-acquisition`
  returned 404 for a random, nonexistent execution ID at
  `06:06:40.546Z` (request `c4fgg-1798438000546-487173e1214a`), and
  coordinator `POST /api/nba/research/coordinator-bridge` returned the
  handler's 404 at `06:06:40.866Z`
  (`sdhrn-1798438000866-8451f1749e5d`).
  The subsequent signed preparation POST also reached the coordinator:
  website `POST /api/nba/research/preparation` returned 400 at
  `06:06:41.414Z` (`lzwk9-1798438001414-2da3f1f5420c`) and coordinator
  bridge POST returned 400 at `06:06:42.159Z`
  (`lh9nm-1798438002159-a7b67f331489`). The response code was
  `PREPARATION_REQUEST_INVALID`. That probe used `date=2026-12-27` while the
  Preview's current UTC date was `2026-12-28`; the preparation handler accepts
  only today or tomorrow and rejected it before discovery, mapping, quote, or
  execution. Thus the HMAC handoff and receiver-secret binding are verified;
  the probe did not create a valid preparation plan, and no provider request
  or preparation artifact was created. No manual browser repeat is needed to
  validate bridge connectivity.
- No Production or worker change, secret/credential rotation, quote,
  acquisition, passkey change, or authorization change occurred. The only
  deployment changes were the approved coordinator branch association and
  website coordinator URL/hash; no project-level environment edit was made.
  The saved research and 60-credit/two-request authorization remain
  untouched. The signed connection is verified; the retained result
  publication and refresh-persistence checks are recorded below.

## Retained 575-candidate website delivery verification, December 28, 2026

- The protected website API successfully served the existing retained result
  for Finder run `6b116832-5186-498a-bc04-e3c612adccd9`, using saved result
  job `1021d1ff57d104259581fbe72da71421c3bc80d5084d1eab4be2b10ad910a7dd`.
  The compressed archive is bundled in the website deployment, is 501,762
  bytes, and its SHA-256 matches the pinned result hash
  `fea3e0dc1f9a9b15ddfa0207ef01cb56613f85a68692f81fd7ef5941a2e0260e`.
  Decompression and the hosted API both return
  `deepside2-historical-search-result/3`, with 575 underlying candidates.
- Hosted response validation passed for all five existing tabs. BEST,
  MOST_LIKELY, and BEST_VALUE each contain 555 distinct eligible selections;
  LOW_THRESHOLD contains 8; STRAIGHTS contains 447. All five views report
  `HISTORICAL_ONLY`, `current=false`, `validated=false`, and `oddsExpired=true`.
  Twenty rows are excluded by the archived odds restriction. Every stored
  card in every view has a finite projection, probability in [0,1], captured
  EV, a nonempty explanation, and supporting source references. UI-level
  selection deduplication was also checked and removed no additional rows.
- The approved interface remains unchanged: it exposes Best, Most likely,
  Best value, Low threshold, and Straights tabs; displays at most 25 cards by
  default; offers Show All for only the selected view's eligible archived
  cards; and returns the 8 low-threshold results without filling to 25. Cards
  show archived projections, probabilities, hypothetical EV, odds,
  explanations, evidence sources, and outcomes. The page clearly labels the
  data Historical/Expired/Unvalidated and says settlement is unverified.
- Refresh/restart persistence is backed by the immutable compressed archive
  included in the Preview deployment and verified by hash on every API read.
  The `/ai` page restores the retained job ID from local storage and falls
  back to this retained result when no valid saved session exists; serving the
  archive does not depend on the coordinator, worker, or a new research run.
- These were read-only hosted API checks: no odds quote, provider request,
  grant, or acquisition occurred. The bridge Prepare probe itself used a
  stale date and correctly returned `PREPARATION_REQUEST_INVALID` before
  mapping or discovery; therefore no valid current-slate preparation plan
  was created. Existing historical research is now available through the
  protected website Preview; any fresh sportsbook acquisition remains outside
  this deployment approval and requires its separate authorization.

## December 28 signed preparation attempt

- The signed website-to-coordinator bridge is complete and verified. A public
  ESPN scoreboard check at `2026-12-28T06:52:59Z` confirmed the two approved
  games are scheduled: New Orleans at Toronto, game `401910207`, at
  `2026-12-29T00:30Z`; and Cleveland at Boston, game `401910208`, at
  `2026-12-29T01:00Z`.
- A signed, free-only preparation using `date=2026-12-28` and Toronto game
  `401910207` reached the coordinator and returned HTTP 503 with
  `PREPARATION_UNAVAILABLE` for execution
  `6c784f9a-18ff-46fe-9ee3-15aa02d058fe`. Coordinator logs contain the same
  generic code, not the underlying error. Read-only storage inspection found
  its game mapping in `PENDING` and no slate plan or worker job. Do not retry
  that execution or alter its mapping without reconciling its state. The
  request was not a sportsbook quote, and no paid request or passkey grant
  was issued. Boston preparation was not started after this failure.
- The coordinator's read-only acquisition-authority endpoint independently
  returned HTTP 503, so its accounting readiness, provider binding and
  remaining allowance have not been verified. A read-only queue and lease
  check found no queued, running, interrupted or orphaned jobs and no active
  leases; it made no storage writes.
- A deployment configuration audit identified additional necessary hosted
  runtime flags that neither the latest coordinator deployment invocation nor
  the Vercel Preview environment inventory supplies:
  `DEEPSIDE2_HOSTED_COORDINATOR_ENABLED=true`,
  `DEEPSIDE2_ACQUISITION_LEDGER=isolated-v1`, and
  `NBA_V1_HOSTED_SLATE_WORKER_ENABLED=true`. The source requires these for
  hosted acquisition; absent the ledger selector, it defaults to the retired
  legacy namespace. `NBA_V1_DURABLE_WORKER_SEARCH=true` exists in the Preview
  inventory. This is a confirmed configuration gap, but the sanitized
  preparation error does not prove which underlying operation failed.
- Restoring these runtime settings requires an authorized deployment or
  environment change; the website also pins the coordinator's immutable
  deployment URL and hash, so a coordinator redeploy requires an appropriately
  approved website routing update. The operator approved this narrow Preview
  correction and the necessary builds of unchanged source.
- Coordinator Preview `dpl_Duhpf28jASREM9bVsg5q8QEFxEsA`
  (`https://deepsidee-cmycev391-deepside.vercel.app`) is READY with the three
  hosted-runtime flags and both branch-association metadata fields. Its
  authenticated read-only authority check found the expected physical Redis
  endpoint and isolated namespace, but `bindingMatches=false`,
  `providerCredential.matches=false`, `accountingReady=false` and
  `balanceCurrent=false`. A provider credential and stored ledger identity
  are both present; their values and identities were not exposed. The
  nonsecret endpoint/namespace binding overrides and the ledger-matching
  provider binding remain necessary. No alias was changed to this candidate.
- The previous coordinator
  `dpl_5ELu5KEu3BaVtoAEUfnNZSCGmNgK` was checked read-only and still reports
  the expected endpoint, `bindingMatches=true` and
  `providerCredential.matches=true`, with zero pending account and monthly
  credits. Its balance observation is stale (`accountingReady=false`);
  prior records show its ledger-matching provider secret was scoped to its
  immutable deployment and removed from the branch after deployment creation.
  Therefore its verified credential cannot be assumed to be inherited by a
  new source deployment. This comparison does not expose a credential value
  or establish that the older code supports the current recovery architecture.
- The active coordinator and website aliases remain unchanged. No website
  redeployment, project environment change, credential rotation, Production
  change, passkey grant or paid acquisition occurred. Preserve the existing
  60-credit/two-request authorization. Stop before further preparation or
  cutover until the coordinator's protected credential delivery and correct
  ledger binding are resolved and a current authority check passes.
- The operator subsequently approved reusing the existing ledger-matching key
  through the previously successful temporary Preview branch-scoped delivery,
  with manual secret entry, no key disclosure or rotation, and cleanup before
  activation. Preflight found no branch-scoped `THE_ODDS_API_KEY` entry, no
  branch deployment currently building, and no active jobs or leases. Project
  SSO remains enabled for all deployments. The website and coordinator share
  a Vercel project and branch, so the temporary branch variable is not
  intrinsically coordinator-only: all other deployments must be avoided during
  the short window, and the website's explicit empty sportsbook-key overrides
  must remain in force. Runtime isolation must be rechecked before cutover.
- The earlier working coordinator invocation also explicitly set the
  isolated ledger endpoint and namespace, hosted-worker settings, durable
  search, verified-ranking snapshot and Finder-worker handoff. The current
  project inventory has no `NBA_V1_FINDER_WORKER_HANDOFF` entry. Preserve
  these nonsecret coordinator overrides in the replacement deployment, keep
  automatic paid refresh off, and do not dispatch an odds request under this
  approval. Remove only the temporary branch-specific provider entry after
  deployment creation; leave the pre-existing non-branch Preview and
  Production entries untouched.
- At the operator's request, a read-only identity comparison reconfirmed that
  the owner-only local coordinator credential file contains a key matching
  the isolated ledger identity. The file is a regular non-symlink file owned
  by the current user, with mode `0600`; the key and its fingerprint were not
  displayed. These permissions do not isolate processes running as the same
  OS user. No key or environment value was changed by this check.
- At `2026-12-28T07:37Z`, after the operator reported a duplicate-entry warning
  and stated that they had not changed or overwritten anything, decryption-off
  metadata showed a sensitive `THE_ODDS_API_KEY` entry scoped to Preview branch
  `deepside-nba-coordinator-20261227`, created at `07:34:44.234Z`. It was
  absent in the earlier preflight. Its creator and value are unknown; metadata
  cannot establish whether it matches the isolated ledger. The existing
  unscoped Preview and Production entries remain present, and no deployment
  was building during the check. The older coordinator still reports a
  matching credential, but that says nothing about this new branch entry.
  Do not overwrite or remove the unexpected entry, or assume its identity,
  without resolving ownership and authorization. No new deployment or paid
  request was made for this inspection.
- The operator then authorized a protected coordinator-only Preview test,
  with paid execution disabled and no alias or credential changes.
  `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`
  (`https://deepsidee-30e3boolx-deepside.vercel.app`) is READY with the
  required branch association, isolated ledger endpoint/namespace and
  handoff settings. Both build-time odds-key overrides were empty;
  `NBA_FULL_SLATE_PAID_RESEARCH=false`, paid refresh was disabled, and no
  aliases were assigned to the test deployment.
- The test deployment's authenticated, read-only authority check returned
  `bindingMatches=true`, `providerCredential.matches=true`, zero account and
  monthly pending credits, and the expected physical Redis endpoint. Its
  provider balance is stale (`balanceCurrent=false`, `accountingReady=false`),
  so paid readiness is not established. The branch entry's key therefore
  matches the isolated ledger, without displaying the value or fingerprint.
  Both stable aliases still point to their previous deployments. Do not remove
  the unexpected branch entry until its owner explicitly authorizes cleanup;
  do not infer fresh acquisition readiness from this identity check.
- Following explicit operator approval, removed only the branch-scoped Preview
  `THE_ODDS_API_KEY` entry. The existing unscoped Preview and Production entries
  remain. A subsequent read-only check of `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`
  still reports matching runtime provider and ledger bindings; its balance
  remains stale. No credential value was printed or changed. The worker preflight
  found no queued or running jobs, orphaned jobs, or active leases; 15 expired
  leases were observed and left unchanged.
- The stable website still points to `dpl_Gc4hTztpCk5KNuWoC9TDb9LMFX11`
  and its bridge remains pinned to the earlier coordinator, not the matching
  paid-disabled test coordinator. A new approved no-spend preparation attempt
  for Toronto–New Orleans (`b0b859bc-4e3c-44b6-876e-736106d0369d`) reached
  the old coordinator but again returned HTTP 503 `PREPARATION_UNAVAILABLE`.
  Boston–Cleveland was not attempted; no preparation plan or grant was issued,
  and no paid request occurred. The sanitized runtime log exposed only the same
  generic failure code. Do not retry that execution ID or modify its mapping
  state without reconciliation.
- The matched test coordinator cannot be reached through the currently pinned
  website without a website re-pin; direct coordinator preparation requires the
  existing signed bridge and operator session. A website-only protected Preview
  deployment pinned to the test coordinator, followed by stable website alias
  reassignment, is a candidate no-spend verification path and requires deployment
  and alias approval. Keep runtime and build-time sportsbook-key overrides blank
  for the website. Do not send a paid request or issue a grant during preparation.
- Vercel's deployment API documents redeployment by `deploymentId` with the
  original project settings and environment inherited unless overridden. That
  is a candidate way to retain the test deployment's captured credential without
  restoring the removed branch variable. However, the supported way to override
  only `NBA_FULL_SLATE_PAID_RESEARCH` while preserving the original secret and all
  other environment values has not been verified. A paid-enabled successor,
  credential retention in that successor, and the website re-pin must be verified
  before activation; no paid-enabled deployment is authorized by this record.
- With explicit operator approval, a website-only Preview
  `dpl_Hqz8g7ex1ThmpN5UqGt83uY3uV2o`
  (`https://deepsidee-6kpntnidj-deepside.vercel.app`) was deployed from the
  851-file candidate with source hash
  `9158962ee953610b7538ed7ccb1bc4cbd3f5b7282eefef60ba79c653f5447d59`.
  The stable website Preview alias now points to it; its bridge pins the
  immutable, paid-disabled coordinator
  `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`. Authenticated checks confirm the
  website runtime has no provider credential and the coordinator still has
  the ledger-matching credential. Build/runtime odds keys are blank on the
  website; no Production or worker deployment was changed.
- Free preparation through the new website succeeded for Toronto–New Orleans
  (`5fefc6b9-b7f7-4571-ba4b-17eb32242680`) and Boston–Cleveland
  (`37458d37-0885-4550-866b-2037a10f4057`) on December 28. Each covers
  the approved event, 15 markets and `us`/`us2` regions, estimates one
  request and 30 credits, and produced no paid request or grant. Their plan
  expiry times are `2026-12-28T07:53:25.890Z` and
  `2026-12-28T07:53:32.983Z`, respectively; prepare fresh plans if expired.
  The estimate is not a guaranteed hard provider spending cap. The coordinator
  subsequently reported `balanceCurrent=true`, `accountingReady=true`, and
  zero account/monthly pending credits. These are time-sensitive observations.
  The stable-origin passkey remains enrolled, and the retained historical API
  remains available in all five views.
- **Worker routing remains a blocker:** the existing Ready worker targets
  `deepside-nba-coordinator-20261227.vercel.app`, whose alias still points to
  the earlier coordinator `dpl_D6YuZo1vKkaZ2FDpm3FmveRwyuGC`; it does not
  follow the website's immutable coordinator pin. Recent authenticated wake
  requests to that deployment returned HTTP 409, and worker logs reported
  repeated wake failures. The old route has disabled-worker and mismatched
  handoff gates that can return 409; this observation does not identify which
  gate caused each response. The post-preparation queue/lease scan found no
  queued, running, interrupted, invalid or orphaned jobs and no active leases.
  Do not initiate paid acquisition until the coordinator alias, worker wake
  and handoff are verified against the intended coordinator.
- **Durable activation proposal, not yet validated:** Vercel's documented
  `deploymentId` redeployment inherits the original deployment's settings and
  environment; the installed CLI's standard redeploy offers no per-variable
  override. The create-deployment CLI uses an `env` object, but whether a
  redeployment can override one nonsecret value while retaining all captured
  sensitive values has not been proven. Test that combination in a separate,
  protected, paid-disabled Preview before relying on it; never print or pull
  sensitive values. A future stable-origin website pin plus the existing
  stable coordinator alias could eliminate repeated website re-pins, but needs
  a separately approved deployment and alias cutover. Recheck SSO, website key
  isolation, ledger binding, current balance, worker handoff, plan expiry and
  exact per-game passkey scope before any paid dispatch.
- The broader read-only handoff check subsequently found all three V1
  acquisition, V1 preparation and DeepSide 2 research queues empty, with no
  active or malformed V1/V2 leases. These checks are snapshots, not a lock;
  repeat immediately before any alias cutover.
- With the operator's approval, protected paid-disabled clone
  `dpl_kNvoxhCWVFsjg1r8dt1BxPdQoQJH` was created by redeploying
  `dpl_BQEDoF756zrVK4PX3GS988pwCpv3` with a harmless coordinator-role
  override. The role override took effect, but the clone's authenticated
  authority check returned HTTP 503 and its deployment metadata omitted ten
  source configuration names. Thus a partial `env` override did **not**
  preserve the original deployment configuration; the provider credential
  identity in the clone is unverified. Do not use this method for paid
  activation or assume the captured sensitive value was inherited.
- After another idle-queue and lease check, the operator-approved stable
  coordinator alias was moved to the original verified paid-disabled
  deployment `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`. The existing worker reaches
  that deployment through the stable origin, but nine observed wake requests
  returned HTTP 409, not HTTP 200. Its response is consistent with either
  disabled worker flags or a handoff-header mismatch; the specific cause is
  not exposed by the current logs. Do not describe the worker as connected or
  dispatch paid work. The three queues remained empty afterward, and the
  website's retained five-view API still passed.
- The website is still pinned to the same coordinator's immutable origin:
  moving the stable coordinator alias does not update that pin. The requested
  durable stable-origin website pin requires a separate website deployment.
  The December 28 plans have expired; refresh them and the ledger observation
  immediately before any eventual authorization, not while worker delivery
  and the paid-enabled credential-preservation method remain blocked.
- The deployed coordinator's worker-route source was verified against the
  staged source. Its authenticated HTTP 409 can mean disabled coordinator
  worker gates or a Finder handoff mismatch; existing worker logs do not
  distinguish these, so the effective runtime cause remains unverified.
  The local worker wake script now classifies only the route's two known 409
  response shapes, never logs the response body, and reports which side of a
  handoff mismatch is off. Unknown or oversized responses remain generic.
  Fourteen focused tests and ESLint pass. This diagnostic is not deployed;
  an approved in-place worker deployment is required before it can establish
  the live cause. A disabled-worker classification alone does not identify
  which coordinator gate is off.
- The session-only website deployment helper now prepares a protected,
  paid-disabled Preview pinned to the stable coordinator origin and its
  corresponding origin hash, while checking the current website and
  coordinator alias targets and retaining blank provider-key overrides.
  Its syntax passes; it has not been run, deployed, or validated against a
  hosted runtime. Website deployment and alias cutover require approval.
- Vercel documents that existing deployments retain their environment and
  branch-specific Preview variables override unscoped Preview variables.
  The failed partial-override clone does not establish a safe procedure for
  changing coordinator flags while preserving its matching provider binding.
  Nor does a branch-scoped secret alone establish coordinator-only isolation
  while the website shares that branch. Keep credential configuration
  unchanged until a supported, isolated path is explicitly approved and
  verified; do not treat a successful no-override clone as proof that an
  overridden activation deployment would preserve all bindings.
- **Worker 409 diagnosed and corrected:** with operator approval, a private
  diagnostic image was based on the exact running worker platform manifest.
  The prior image's source files were root-owned and unreadable by its declared
  `node` user in a local container, so the diagnostic image adds read access
  for the existing node group without changing the research source. It imports
  successfully as `node`; the modified wake script matches the locally tested
  source. The daemon was scaled to zero before each replacement, then restored
  to its configured single `iad1` instance; no overlapping worker was started.
  Diagnostic deployment `dpl_J84LXDV7PhH9UgEBCMpLgHd6KTJQ` classified the live
  409 as `DEEPSIDE2_WORKER_HANDOFF_OFF`: the coordinator expected the handoff
  header, but the worker's effective handoff setting was off despite its
  deployment-time `true` override. The nonsecret flag
  `DEEPSIDE2_FINDER_WORKER_HANDOFF=true` was added only to the existing
  `deepside2-worker` custom environment. Corrected worker deployment
  `dpl_AVe4675Hczj8bwtmK8pA45xrH76Z` has one ready instance and repeatedly
  received HTTP 200 from the stable coordinator origin. Its required binding
  names are present and its deployment metadata contains neither provider-key
  name. This verifies wake connectivity, not a fresh paid handoff or delivery.
- **Stable website routing deployed:** protected, paid-disabled website Preview
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f` was deployed with blank build/runtime
  sportsbook-key overrides and a stable coordinator URL and origin hash.
  Before alias cutover, a deployment-pinned request at the stable website
  origin verified the signed bridge; coordinator request logs confirmed the
  stable coordinator hostname, and an unauthenticated request was redirected
  to Vercel protection. The website alias now points to this Preview. After
  cutover the read-only bridge passed, the website authority reported no
  runtime provider credential, and the stable-origin passkey remained
  enrolled. The coordinator alias remains on the original verified,
  paid-disabled `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`.
- Free December 28 preparation succeeded again through the stable bridge for
  Toronto–New Orleans (`e2f8e26a-12d1-4f67-88a8-add8d9595574`, expires
  `2026-12-28T08:29:30.058Z`) and Boston–Cleveland
  (`6db59bc7-f27c-489a-a974-5032d1faa045`, expires
  `2026-12-28T08:29:36.921Z`). Each estimated 30 credits and one request for
  the approved 15 markets and two regions; estimates are not hard provider
  spending caps. No paid request or grant was issued. A subsequent snapshot
  found all three queues empty, no active or malformed leases, zero pending
  credits and matching coordinator/ledger credential bindings. Plans and the
  balance observation must be refreshed if expired before authorization.
- **Activation remains blocked:** the verified coordinator still has paid
  execution disabled, and the observed partial-override clone did not retain
  all runtime bindings. A no-override clone would not demonstrate that a
  paid-gate change preserves them. The unscoped Preview provider entry must not
  be assumed to match the isolated ledger; an earlier coordinator using the
  available Preview configuration reported a mismatch. A supported,
  coordinator-isolated credential-delivery procedure that retains the matching
  provider binding while changing the paid gate is not yet verified. No
  sportsbook credential value was handled or rotated during this correction, and no
  paid-enabled coordinator or Production change was made. After resolving and
  separately approving activation, recheck idle queues, bindings, freshness,
  exact plan scope and the user's passkey assertions before any paid dispatch.

### December 29 overnight readiness

- The worker HTTP 200 wake connection, stable website-to-coordinator routing
  and free December 28 preparation above remain completed checks; they were
  not repeated as new work. They do not prove a fresh paid acquisition or
  end-to-end publication.
- ESPN's December 29 schedule listed nine games, all scheduled at the time
  of capture. Times below are UTC on December 30, 2026:
  - 00:00: Chicago at Atlanta (`401910211`), Orlando at Charlotte
    (`401910212`), LA Clippers at Indiana (`401910213`).
  - 01:00: Miami at Dallas (`401910214`), San Antonio at Memphis
    (`401910215`), Milwaukee at Oklahoma City (`401910216`).
  - 03:00: Brooklyn at Portland (`401910217`), Philadelphia at Sacramento
    (`401910218`).
  - 03:30: Houston at LA Lakers (`401910219`).
- Signed free preparation was attempted once for each game. All nine returned
  `PREPARATION_EVENT_NOT_LISTED`: no verified sportsbook event mappings or
  signed plans were created. No paid request or grant was issued. A zero
  estimate in this failure state is not an executable zero-cost slate.
- Strict public evidence captured 319 player profiles/histories, including
  309 with logs, and 18 team matchup contexts. Ten histories had no logs;
  team history is bounded to 15 games each. The official injury report then
  showed `NOT_SUBMITTED` for all 18 teams, not confirmed individual
  availability. Using unavailable-injury input, the existing minutes model
  produced 279 preliminary estimates with low reliability; 40 players lacked
  enough history. These are not actionable projections or selections.
  Evidence was observed around 08:32–08:33 UTC on December 28 and has a
  five-minute freshness window; refresh before any live research.
- The nine public-evidence archives and summaries are compressed and
  SHA-256-verified in session storage, alongside the preliminary minutes and
  a non-authorizable draft acquisition scope. This preserves historical
  preparation, not current odds, player availability or validated picks.
- The existing hosted preparation route creates one game per execution.
  The draft covers the existing 15 configured markets and `us`/`us2`
  regions. If all markets need refreshing for all nine games, the arithmetic
  scenario is nine requests and 270 credits, based on the prior per-game
  estimate of one request and 30 credits. This is not a provider quote,
  confirmed market inventory, approval, guaranteed provider spending cap or
  guarantee that all games will be listed. The existing 300-credit batch
  cap remains unchanged. The earlier December 28 authorization does not
  authorize this slate.
- **Still blocked:** the verified coordinator remains paid-disabled, and no
  supported procedure has yet been proven to enable paid execution while
  retaining all matching runtime bindings and isolating the credential from
  the website. A separately scoped manual Secret entry is only a possible
  approach, not a verified solution. No deployment, credential change,
  passkey approval, paid request or Production change was made during this
  overnight preparation.
- Before acquisition: establish and approve a supported coordinator-only
  credential-preserving path and protected Preview deployment; verify
  matching provider/ledger identity, all runtime bindings, worker and
  website communication with paid execution disabled first; separately
  authorize any paid-enabled deployment. Refresh the schedule, provider
  event mappings, public evidence, injuries, minutes, queue/lease and budget
  checks, and produce current per-game plans. The operator must approve the
  resulting exact scopes and complete the required passkey approvals before
  any purchase. Genuine fresh acquisition, research, pricing, selective
  ranking and automatic delivery to all five tabs remain unverified.

### Overnight activation and retained-data checks

- After 08:41 UTC on December 28, the signed free preparation flow was
  retried for all nine December 29 games. Each again returned
  `PREPARATION_EVENT_NOT_LISTED`. No provider event IDs, signed plans, grants
  or paid requests resulted. Retry discovery when listings may have changed;
  do not infer IDs or interpret the failed flow's zero estimate as a quote.
- Hosted delivery of genuine retained run
  `6b116832-5186-498a-bc04-e3c612adccd9` passed through all five result
  views: 575 underlying candidates, 555 eligible cards each for BEST, MOST
  LIKELY and BEST VALUE, eight for LOW THRESHOLD and 447 for STRAIGHTS.
  Cards were unique within each view and contained projections,
  probabilities, captured EV, explanations and source references. The
  result correctly remains historical, expired and unvalidated.
- Eight focused local test files passed 120 tests, including the genuine
  retained-result reader, five-view ranking, fenced lease replacement,
  immutable publication races, and worker handoff across an isolated Redis
  restart without reacquisition. Four additional isolated-Redis tests passed
  for exact-grant, expiration and restart safeguards. Worker dispatch and
  publication recovery tests use synthetic/mocked inputs; they do not prove
  that a fresh genuine acquisition reaches the hosted five-tab interface.
- Read-only deployment metadata confirms the failed partial-override clone
  has ten fewer environment names than the matching paid-disabled source:
  `DEEPSIDE2_ACQUISITION_LEDGER`, `DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED`,
  `DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN`,
  `DEEPSIDE2_HOSTED_COORDINATOR_ENABLED`, `NBA_ODDS_AUTO_REFRESH`,
  `NBA_PROSPECTIVE_COLLECTION_ENABLED`, `NBA_V1_FINDER_WORKER_HANDOFF`,
  `NBA_V1_HOSTED_SLATE_WORKER_ENABLED`, `ODDS_API_KEY` and
  `ODDS_AUTO_REFRESH`. Both metadata inventories include the provider-key
  name, but a name alone does not establish a matching runtime value.
- The existing coordinator branch has branch-scoped Preview bridge signing
  and protection-bypass bindings but no branch-scoped provider entry. The
  unscoped Preview provider entry remains present and must not be assumed to
  match. Another branch must not be assumed to inherit the bridge bindings.
  A temporary Secret on the existing shared branch is a previously tested
  credential-delivery candidate, not structural coordinator-only isolation;
  it requires an enforceable exclusive deployment window and explicit
  operator approval. Otherwise stop and establish an independently verified
  isolated path.
- The staged coordinator's 715 manifest-listed, deployable source files
  matched the live deployment file inventory. The original manifest's three
  changed bridge/preparation files individually matched live deployment
  source; the remaining manifest file is excluded by the staged
  `.vercelignore`. A session-only dry-run helper pins those three source
  revisions and verifies all 716 files in the Vercel dry-run inventory.
  Paid-disabled and paid-enabled configurations both passed local dry runs;
  the helper always passes `--dry`, never reads the provider key, and creates
  no deployment. Its two local safeguard tests passed. Dry runs do not prove
  hosted runtime values, secret inheritance, paid readiness or cutover.
- A single session-only morning authorization request now covers the
  conditional manual Secret entry and exact cleanup, protected Preview
  deployments and alias cutover, and December 29 acquisition after fresh
  event-bound plans and passkey approvals. No credential setting, deployment,
  alias, Production setting, paid request or passkey grant changed during
  these checks. All nine previously captured public research archives and
  the 319-player preparation remain preserved in session storage.

### December 28 focused operational test

- At approximately 18:15 UTC, public schedule and signed free preparation
  matched all four scheduled December 28 games to distinct sportsbook events:
  New Orleans–Toronto, Cleveland–Boston, Golden State–Phoenix and
  Minnesota–Denver. All four plans were prepared without paid requests or
  grants. Each estimated one request and 30 credits for 15 requested markets
  in `us`/`us2`; the aggregate 120-credit estimate is not a provider quote,
  confirmed availability or guaranteed cap. The plans expire between
  18:20:44 and 18:21:05 UTC and must be refreshed if authorization occurs
  afterward.
- The protected coordinator authority reported matching provider and ledger
  identities, current accounting and zero pending credits following free
  discovery. This is a time-sensitive observation, not paid authorization.
- The actual cloud daemon reported one ready, alive instance. Recent
  coordinator worker-route logs showed 19 HTTP 200 GETs in five minutes
  ending at 18:15 UTC. Worker logs had no wake errors in the earlier
  17:55 UTC snapshot. Three queues were empty and there were no
  active or malformed leases at the read-only snapshot. This verifies wake
  communication, not a fresh receipt handoff.
- The original genuine 575-candidate audit was processed and ranked by an
  independent local historical worker using the existing network policy. A
  focused integration test passed, including market filtering, all five
  result views and saved-result readback in a separate process. The hosted
  API separately returned all five retained views with distinct cards and
  projections, probabilities, captured EV, explanations and sources. These
  are historical, expired and unvalidated results.
- Visual five-tab verification remains incomplete: the integrated browser
  cannot complete the operator's passkey flow. The operator reported that
  the passkey works in Chrome, but the available native computer-use server
  could not start because its app installation swap returned
  `Operation not permitted`. Authentication was not changed or bypassed.
- The active coordinator remains paid-disabled. A new paid-enabled Preview
  with verified credential and runtime bindings, current exact-scope passkey
  authorization, and a separately approved paid request are still required
  before a genuine fresh acquisition-to-publication test. Neither automatic
  fresh publication nor the five hosted tabs' visual behavior has been
  verified by this test. No deployment, credential change, paid purchase or
  passkey purchase grant was made.

### December 28 four-game activation preparation

- Both paid-disabled and paid-enabled coordinator argument sets passed the
  existing Vercel dry run and the 716-file source inventory check. No
  deployment was created; dry runs do not establish hosted inheritance or
  runtime behavior.
- A new read-only coordinator authority check reported matching provider and
  ledger identities, current accounting and no pending credits. The three
  work queues were empty and no active or malformed leases were found. A
  branch deployment snapshot showed no active builds. These checks are
  time-sensitive and must be repeated immediately before activation.
- Project environment metadata showed no branch-scoped provider key, while
  the two coordinator bridge bindings remain scoped to the shared branch.
  The existing unscoped Preview key must not be assumed to match. A
  temporary branch Secret requires explicit approval and an enforceable
  exclusive deployment window; branch scoping alone does not isolate it
  from the website. No credential value was exposed or changed.
- Four new signed free preparations covered the four December 28 games and
  the existing 15 markets in `us`/`us2`, each estimating 30 credits and one
  request. The 120-credit/four-request total is an estimate, not a provider
  quote or guaranteed provider cap. The first authorization deadline is
  18:21:49 UTC, earlier than its plan expiry; refresh and inspect both
  deadlines before passkey approval. No grant or paid request was made.
- The session-only activation scope records the exact mapped games and
  candidate procedure. Protected deployment, temporary credential
  configuration, stable alias cutover and paid acquisition are not
  authorized by preparation alone. Fresh research and automatic website
  publication remain unverified.

### Conditional coordinator activation approval

- The operator approved two protected coordinator Preview deployments and
  verified coordinator-alias cutover, conditional on confirming exclusive
  deployment access. The operator will not initiate competing deployments
  and requested verification that automatic and other deployment paths are
  disabled. No Production or unrelated deployment was approved.
- The GitHub coordinator branch's `vercel.json` disables Git-triggered
  deployments for that branch, and the project metadata showed no Git
  deploy hooks. A complete branch deployment listing showed no active build.
  The project remains Git-linked, and these observations do not disable or
  exclude other authorized Vercel CLI/API deployment paths. An empty queue
  is not an exclusive lock.
- **Activation remains blocked:** exclusivity across all deployment paths
  has not been established. No temporary provider Secret was added, no
  deployment or alias cutover was performed, and no paid request or passkey
  grant was made. Do not treat the conditional approval as approval to bypass
  the exclusivity requirement. The four short-lived plans need refreshing
  again after any future activation.

### Permanent coordinator credential-scope options

- Vercel supports branch-specific Preview Secrets. The lowest-cost
  same-project candidate is a new, dedicated coordinator Preview branch,
  separate from the website's existing branch, with the existing provider
  key entered once as a Secret scoped to that branch. Keep website and
  worker deployments off the coordinator branch and preserve the website's
  blank provider-key overrides. A branch is a deployment-target boundary,
  not a security boundary against an authorized project deployer who can
  choose that branch.
- The current website/coordinator branch has two branch-specific bridge
  Secrets, `DEEPSIDE2_COORDINATOR_BRIDGE_SECRET` and
  `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS`. They do not automatically
  inherit on another branch. The coordinator must retain compatible bridge
  and protection bindings without modifying the existing website. Vercel
  Secret values are write-only; exact-value availability or a supported
  secure copy mechanism must be established before assuming the new branch
  can be configured without rotation or website redeployment. Other
  effective bindings and the provider/ledger identity must also be verified
  on the actual candidate, not inferred from names.
- A coordinator-only Vercel custom environment is another target-isolation
  candidate, but the project is on Pro and its custom-environment API reports
  one allowed and one in use by `deepside2-worker`. Vercel documents extra
  capacity at $50/month per pack of five; do not purchase it without
  separate approval. Neither a custom environment nor a branch prevents a
  sufficiently privileged project deployer from targeting it. A separate
  project with appropriate access controls would provide a stronger project
  boundary but adds infrastructure and needs separate approval.
- These are proposals, not deployed or end-to-end verified solutions. A
  protected coordinator deployment and alias cutover, followed by refreshed
  plans and separate exact-scope paid approval, remain necessary. No new
  environment, branch, credential configuration, deployment, paid request
  or Production change was made during this assessment.

### Dedicated coordinator branch preparation

- Created local branch `deepside-nba-coordinator-isolated-20261228` in a
  separate session worktree. Its only commit adds that branch to the
  `vercel.json` Git-deployment disable list; it has no upstream and has not
  been pushed. The existing website branch and worktree were not changed.
- The original Git branch is not source-equivalent to the verified
  coordinator candidate: 495 of the candidate's 715 manifest files differed.
  The new Git branch is therefore a configuration/metadata anchor, not a
  verified deployable Git snapshot. Do not deploy its Git tree. Both
  paid-disabled and paid-enabled dry runs used the previously verified
  716-file coordinator candidate with the new branch metadata. Three helper
  safeguard tests passed. These checks do not prove branch-specific secret
  inheritance or hosted compatibility.
- The existing bridge signing Secret was generated during earlier
  configuration and the helper did not persist its value. Vercel documents
  Secrets as write-only; the current branch-specific entry cannot simply be
  assumed available for a second branch. A documented, verified
  value-preserving copy or an independently stored exact value is still
  required before deployment. Do not rotate the bridge Secret, expose it,
  broaden it to all Preview branches or change the working website as a
  substitute without separate approval.
- No remote branch, Vercel Secret, deployment, alias, paid request, worker
  or Production setting changed during preparation. The prior conditional
  approval did not authorize deployment of this new branch.

### Bridge Secret preservation check

- At the operator's request, searched the login Keychain's metadata for
  DeepSide bridge-labelled items and the scoped local environment files for
  the bridge variable name. No matching item or variable was found. The
  Keychain metadata parser was checked against a known DeepSide item. No
  Keychain passwords or Secret values were read or displayed.
- The original bridge setup helper generated the signing value in memory
  and did not store it locally. This does not rule out an independently
  stored copy, but no matching local copy has been identified and the
  signing identity cannot yet be verified on the new branch.
- Vercel documents Secrets as write-only and branch-specific Preview
  variables as scoped to one branch. No supported server-side duplication
  of this existing Secret to a second branch has been verified. Moving its
  only branch scope would leave future website deployments without that
  binding; broadening its scope would change the existing security boundary.
  Neither is an approved substitute.
- If an exact secure backup or Vercel-supported copy is unavailable, the
  documented alternative is a coordinated new bridge signing Secret on the
  website and coordinator, with a website Preview redeployment and a safe
  cutover plan. This would require separate explicit approval, and
  uninterrupted cutover is not yet demonstrated. The sportsbook key, worker,
  storage and Production need not be rotated or rebuilt for that proposal.

### Approved bridge rotation preparation

- The operator approved a new bridge signing Secret only for protected
  website and dedicated coordinator Previews, with verification before
  Preview alias changes and no paid request or Production change.
- A separate local website branch
  `deepside-nba-website-bridge-20261228` is prepared with automatic Git
  deployment disabled. This avoids overwriting the old website branch's
  write-only bridge Secret, for which a rollback value is not available.
  The dedicated coordinator branch remains local only. Neither branch has
  been pushed, and both are configuration anchors rather than verified
  deployable Git snapshots.
- Real branch targets are required for Vercel branch-scoped Secrets. Pushing
  the two configuration branches requires explicit approval; no Git push
  or deployment has occurred. The existing provider key is not available
  to the new coordinator branch automatically and must be configured
  separately by the operator without disclosing or rotating it.
- The website currently pins the stable coordinator origin. A pre-cutover
  end-to-end website-to-new-coordinator test therefore needs a protected
  test website Preview pinned to the new coordinator deployment. A final
  website Preview must retain the stable coordinator origin; passing a
  direct signed coordinator probe alone would not prove the actual website
  connection. Alias cutover must also address the mismatch window between
  old and new signing Secrets; no uninterrupted cutover is yet proven.
- No new bridge Secret, provider-key setting, deployment, alias, paid
  request, worker or Production configuration changed during preparation.

### Bridge rotation execution status

- With explicit operator approval, pushed the two configuration-only Preview
  branches. Both remote `vercel.json` files disable Git-triggered
  deployments for their respective branches; a Vercel listing immediately
  after the push showed no deployments on either branch. Their Git trees are
  not the verified application candidates and must not be deployed as such.
- Generated a new bridge Secret and verified its backup in the user's login
  Keychain. No Secret value was displayed. The attempted Vercel branch
  binding returned a command failure; a subsequent read-only environment
  listing found no bindings on either new branch. The failed command did not
  provide a retained diagnostic code.
- The new bridge is not configured or verified. The current website,
  coordinator, worker, storage, Preview aliases and existing provider key
  remain unchanged. No Preview deployment, paid request or Production
  change occurred. Do not generate another bridge Secret or assume the
  failed binding succeeded.

### Bridge configuration failure diagnosis

- The helper reported `COMMAND_FAILED` during its environment stage, but
  discarded the child process's stdout and stderr. The exact Vercel or CLI
  error code and whether the failing command was the write or its immediate
  readback were not retained and cannot be inferred from that report.
- A local `vercel api --generate=curl` check with synthetic values confirmed
  that the CLI can construct a JSON POST with the same array shape. It did
  not send the request and does not establish server acceptance. The
  project's recent Activity Log returned no events for the queried window;
  that does not prove a rejected API request was logged.
- A fresh metadata-only read found no entries on either new branch and
  confirmed the existing bridge binding remains on the original branch.
  The new bridge Secret's Keychain item remains present. No Secret value
  was read or displayed during this diagnosis; no request was retried and
  no deployment, alias, credential configuration or paid request changed.

### Single-variable diagnostic preparation

- The failed helper discards command diagnostics on nonzero exit. Separately,
  it checks `error` and `errors` but not the documented `failed` array in a
  successful bulk API response. A synthetic response confirmed that this
  check misses an individual failure; this does not establish that it caused
  the original `COMMAND_FAILED`.
- Vercel documents both a single-object and bulk-array request to
  `POST /v10/projects/{id}/env`, and Preview branch scoping with `gitBranch`.
  The installed CLI also supports `vercel env add --environment preview
  --git-branch ...`. Local generation of a harmless single-object request
  succeeded without sending it.
- A read-only nonexistent-project request returned HTTP 404, but CLI
  `--include`, `--verbose`, and `--debug` did not expose a structured API
  error code. Future diagnostics must report only what is actually returned,
  without claiming that the original server error has been recovered.
- Proposed isolated test: create `DEEPSIDE_BRANCH_DIAGNOSTIC_TEMP` with a
  harmless value as a sensitive Preview variable only on
  `deepside-nba-coordinator-isolated-20261228`, inspect sanitized response
  and branch metadata, then remove only the verified newly created variable.
  The key was absent at the metadata check; recheck immediately before the
  test. The create and cleanup require explicit approval. No bridge Secret,
  bypass, deployment, paid request, or existing binding is involved.

### Single-variable diagnostic result

- With explicit approval, a single harmless sensitive variable was created
  using the same API endpoint, CLI invocation, and per-variable fields as the
  failed bulk request. The CLI exited zero, the response reported no failed
  entries, and metadata confirmed the exact coordinator Preview branch and
  sensitive type. The verified variable was then removed by its returned ID;
  an independent metadata read confirmed it is absent.
- This verifies that the single-object path and current permissions work; it
  does not prove whether the earlier failure was specific to bulk input, a
  transient error, or another cause. The successful test produced no error
  code. The original error remains unavailable.
- A subsequent metadata read also confirmed no new bridge or bypass bindings.
  The saved bridge Secret was neither retrieved nor changed. No deployment,
  alias change, or paid request occurred.

### Bulk request failure reproduced

- With separate approval, a synthetic four-entry request matching the original
  bulk shape returned **HTTP 400: `Invalid JSON`**. A second diagnostic
  attempt captured the sanitized message. Both attempts left zero temporary
  entries; no cleanup deletion was necessary.
- In installed Vercel CLI 65.11.0, `vercel api` parses the input into an array
  and passes it to `client.fetch` with `json: false`. The lower request layer
  JSON-serializes plain objects only, not arrays. A no-network local test of
  that path produced `[object Object],[object Object]`, not JSON. Thus the
  original helper's array is incompatible with this CLI execution path, even
  though `--generate=curl` prints valid JSON and the API documents arrays.
- This reproduces a concrete cause using the original request shape; the
  original command's discarded response itself remains unavailable. The
  previously approved single-object request succeeded on the same endpoint.
  Use the documented and verified single-object method rather than this bulk
  CLI path; check response failures and readback explicitly. Do not rerun
  the old helper, which expects to create a new Keychain Secret.
- No real bridge or bypass binding was created, the saved Secret was not
  retrieved, and no deployment, alias, or paid request changed.

### Manual Preview bindings verified

- After the user configured the bindings, a metadata-only Vercel read
  confirmed exactly one sensitive, Preview-only entry for each of
  `DEEPSIDE2_COORDINATOR_BRIDGE_SECRET` and
  `DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS` on each of the website bridge and
  isolated coordinator branches. No values were displayed.
- Metadata alone cannot verify the values, actual deployment runtime bindings,
  or an end-to-end bridge. No deployment, alias change, or paid request was
  made during this check.

### Protected Preview deployment handoff

- **Current blocker:** this session cannot upload the candidates' source code
  to Vercel. No deployment attempt was made, so this is not a reported
  Vercel technical failure or an established Vercel permission denial.
- The staged sources and manifests remain under the session workspace at
  `files/nba-delivery-consolidated-candidate-v2/`, including the `coordinator`
  and `website` directories and their respective manifests. The coordinator
  candidate uses the pinned overlays and 716-file inventory documented by
  `files/coordinator-deployment-dry-run.mjs`. The previously verified website
  candidate contains 851 files. These session-workspace files must remain
  available for a later deployment session.
- The branch configuration anchors are
  `deepside-nba-coordinator-isolated-20261228` at
  `a9879a05833b984ab258a6713c69f1f299ec2aee` and
  `deepside-nba-website-bridge-20261228` at
  `caef81f0677ed92562c165eefa9690b5002b7766`. They are not verified
  deployable candidate snapshots. The older website deployment helper
  contains fixed previous-branch, origin and alias expectations; do not run
  it unchanged for this rotation.
- The four sensitive Preview bindings were verified by name, type, and
  branch scope only. Their values and effective runtime bindings are not
  verified. Provider-key availability and isolation, the other runtime
  bindings, source integrity, and protection must be checked on the actual
  deployment candidate.
- Runtime website-to-new-coordinator bridge verification remains outstanding.
  The existing website pins the stable coordinator origin, so a protected
  test website pinned to the new coordinator is needed to test the actual
  connection before any cutover. The transition between old and new signing
  Secrets and stable routing is not yet demonstrated; do not switch aliases
  until that plan is verified. Preserve the existing website, coordinator,
  worker, storage, passkeys, and Production configuration.
- No new deployment or alias change occurred in this session after the
  bindings were confirmed. Fresh sportsbook acquisition requires separate
  explicit approval; no fresh paid request was made.
- A later local recheck verified access and content hashes for all 716
  coordinator and 851 website manifest-derived entries. This did not scan
  for unlisted files. Vercel CLI 65.11.0 is installed and authenticated;
  actual deployment permission remains untested. The session upload blocker
  remains unchanged.

### Deployment inventory and remaining approval

- A subsequent read-only inventory verified the website's 851 staged
  manifest files with no unlisted files. The coordinator's 716 intended
  files matched their pinned hashes; it also contains the private rotation
  document, which is excluded by its Vercel ignore file.
- Vercel CLI dry runs for the dedicated branches verified 716 coordinator
  upload files and 850 website upload files against the expected hashes.
  Both omit the private rotation document. No deployment was created and
  deployment permission remains untested.
- Provider environment metadata shows one unscoped Preview
  `THE_ODDS_API_KEY` and no provider binding scoped to the dedicated
  coordinator branch. Its value was not read and its identity relative to
  the isolated ledger remains unverified. Website provider-key overrides
  must remain empty; do not assume the unscoped key is the intended one.
- The new branch-specific bridge bindings still need runtime verification.
  Protected Preview deployment approval and a safe, verified alias cutover
  remain necessary. The previous website helper is pinned to old branch and
  alias assumptions and must not be run unchanged. No paid acquisition,
  credential change, alias change, or Production change was made.

### Approved paid-disabled Preview deployments

- With explicit approval for two paid-disabled protected Previews, Vercel CLI
  successfully uploaded the staged candidates to the existing project. This
  confirms the account can create these deployments; the earlier session's
  upload limitation was not a Vercel permission denial.
- Coordinator `dpl_2PFZgi72QKLHXXGGhLA6JrEaJBaH`
  (`https://deepsidee-iamkm6zat-deepside.vercel.app`) and test website
  `dpl_3TURuhkPkkNh6FR3FgrJLuo5K7iE`
  (`https://deepsidee-a8uuorni5-deepside.vercel.app`) are READY, protected,
  and have the intended dedicated Preview branch metadata. The test website
  points to the unique coordinator and has empty sportsbook-key overrides.
  Both deployments have no aliases. The stable website still targets
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`; the stable coordinator still targets
  `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`.
- Deployment metadata lists the two bridge variable names on both candidates
  and the provider variable name on the coordinator, but does not establish
  secret equality, provider identity, ledger binding, or worker handoff.
  No paid request, alias or Production change, or credential change occurred.
- The unique test website loads, but its hostname lacks the stable-origin
  passkey. The integrated browser could not complete the stable-origin
  WebAuthn ceremony; the user reports the existing passkey works in Chrome.
  Vercel documents that the `__vdpl` cookie can pin non-document requests
  to a deployment at the stable origin, but full-page navigation remains on
  the alias target. A temporary Chrome pin could test the candidate backend,
  not prove the candidate's full UI was rendered. Preserve existing cookies,
  passkey, aliases, and protection; runtime verification remains pending.
- The unique Preview's `/ai/enroll` page is reachable. Its enrollment stores
  a credential keyed by the exact origin and requires separate operator
  approval through the existing hidden-input terminal helper; this does not
  replace the stable-origin credential. However, the deployed website and
  coordinator are configured for the stable website origin, and the website
  bridge rejects requests from the unique Preview origin. Enrolling a new
  passkey there therefore cannot verify this bridge without another approved
  deployment or configuration change. No new enrollment was started.

### Proposed stable-origin bridge verification

- The minimum full-page test is a temporary reassignment of only
  `deepside-nba-web-20261227.vercel.app` from the READY rollback deployment
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f` to the READY paid-disabled test website
  `dpl_3TURuhkPkkNh6FR3FgrJLuo5K7iE`. Its configured bridge targets the new
  paid-disabled coordinator directly. The stable coordinator alias and worker
  remain on their existing deployment. Project SSO remains enabled.
- After verifying the alias target, the operator can sign in on the stable
  origin with the existing Chrome passkey. A GET for a fresh nonexistent
  execution ID through `/api/nba/research/hosted-acquisition` should return
  `404 NOT_FOUND`; confirm the request also reached the new coordinator.
  The signed bridge records a short-lived anti-replay nonce. This probe does
  not buy odds, issue a paid grant, or prove provider/ledger identity or the
  new coordinator's worker connection.
- Restore the website alias to its original target after the probe or on any
  failure, then verify the restored alias. Do not overwrite an unexpected
  concurrent alias change. This is a proposal only: alias cutover, paid
  acquisition, worker changes, and Production changes have not been approved
  or performed under this procedure.

### Temporary bridge verification result

- The operator approved one temporary website-only Preview alias cutover and
  no-purchase status test. The alias was moved to the READY test website,
  then restored and verified on `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f` after the
  test returned `OPERATOR_REQUIRED`. The coordinator alias was not changed.
- The operator reported an active research-only Chrome session. Sanitized
  Vercel request logs show HTTP 200 for the test website's operator-session
  GET at 20:00:17 UTC and HTTP 403 for hosted-acquisition GET at 20:00:56 UTC.
  No coordinator-bridge request appeared for the new coordinator in the
  queried 45-minute window. The status failure therefore does not demonstrate
  a bridge signing or provider failure. Logs did not include cookies and do
  not prove why the later request lacked a recognized session; cross-site
  navigation omitting the `SameSite=Strict` cookie is one possibility.
- No paid request, Production change, worker change, credential change, or
  passkey reenrollment was performed. Any repeat alias cutover requires a
  new explicit approval. A same-origin navigation from the active Chrome page
  would distinguish the cross-site-navigation hypothesis without changing
  the passkey; verify the request reaches the intended deployment and restore
  the original alias afterward.

### Same-origin bridge verification result

- The operator approved one further temporary website-only alias cutover.
  From the active Chrome page, same-origin navigation reached the test website
  and produced HTTP 503 `COORDINATOR_BRIDGE_REQUEST_INVALID`. The original
  website alias was immediately restored and verified on
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- Sanitized request logs show the new coordinator received the corresponding
  bridge POST and returned 503. Its runtime log reports the same error code.
  This confirms that the website passed its operator gate and the request
  reached the protected coordinator; it does not prove a successful signed
  bridge or matching secrets.
- The coordinator deliberately uses `COORDINATOR_BRIDGE_REQUEST_INVALID` for
  several distinct checks, including signature verification and signed-envelope
  validation. The retained logs do not identify which condition failed. A
  signing-secret mismatch is possible but not established; neither secret
  value was read. Do not rotate credentials or repeat cutovers based on this
  ambiguous error. No paid request, coordinator-alias or worker change,
  credential change, passkey reenrollment, or Production change occurred.

### Prepared sanitized bridge diagnostic

- An isolated diagnostic coordinator candidate is staged under the session
  workspace at `files/nba-bridge-diagnostic-candidate/`. Its 716-file Vercel
  dry-run inventory differs from the verified coordinator candidate only in
  `lib/nba/coordinatorBridge.ts`; its manifest-derived source SHA-256 is
  `90d89acacca593e3e61aaaa975f345725ced698901ae8f08efd9373e10427ab3`.
  The changed file SHA-256 is
  `eda82fcf72d73d0bfd999dab2e93ad37ce1602c0d256507a7d502452d49d38fc`.
  The private rotation document, local configuration, and unlisted files are
  absent. The verified source candidates remain unchanged.
- The diagnostic logs a fixed rejection stage only; it does not log secrets,
  signatures, cookies, request bodies, or grant values. Public error codes
  and existing validation checks remain unchanged. Twelve synthetic failure
  cases plus a successful signed request and invalid-origin configuration
  passed locally with a synthetic Redis transport and no network calls. The
  actual hosted failure remains unclassified until a new authorized test.
- Because the existing test website is pinned to the previous coordinator's
  unique URL, hosted diagnosis requires a protected paid-disabled coordinator
  Preview from this candidate and a protected paid-disabled website Preview
  from the unchanged verified website candidate, configured to target that
  new coordinator. A separately approved temporary stable website alias
  cutover and verified restoration are needed for the existing Chrome passkey.
  The coordinator alias, worker, Production, credentials, and paid-acquisition
  state must remain unchanged. No deployment or alias change is authorized
  by preparation alone.

### Sanitized bridge diagnostic result

- With explicit approval, deployed the paid-disabled, SSO-protected diagnostic
  coordinator `dpl_2UZ1U5GUR2hj7Gz8hWFcwtD5H2YA` and the unchanged website
  candidate configured to target it as `dpl_2QaWMjdQgwMUfYpQQ1n4mN6gS2o9`.
  Both reached READY. The stable website alias was temporarily assigned to
  the diagnostic website, then restored and verified on
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f` after the no-purchase test.
- The diagnostic request returned HTTP 503; sanitized coordinator logs for
  the request identify the precise failing stage as `signature_mismatch`.
  This establishes that signature comparison failed, not why: differing
  effective signing values and altered signed bytes remain possibilities.
  No signing value, signature, cookie, request body, or grant was logged.
  No credential was changed or rotated; do not assume the mismatch identifies
  which side needs correction.
- The operator reports both branch-scoped signing bindings were entered from
  the same saved Keychain value. This does not independently prove their
  effective hosted values. A local no-network integration check using the
  exact staged website sender and diagnostic coordinator receiver with the
  same synthetic signing value returned the expected `404 NOT_FOUND`, with
  Redis mocked. The local protocol is compatible; the hosted binding or request
  path remains unresolved. Do not alter credentials without authorization.
- A free ESPN schedule observation at 20:13 UTC on December 28 listed four
  upcoming games: New Orleans at Toronto, Cleveland at Boston, Golden State
  at Phoenix, and Minnesota at Denver. This is schedule data only, not a
  refreshed provider mapping, acquisition plan, price, or authorization.
  No sportsbook odds were requested and no paid request was made.

### Prepared hosted signing comparison

- The operator requested a non-disclosing comparison before any correction.
  Isolated website and coordinator comparison candidates are staged in the
  session workspace at `files/nba-bridge-comparison-website/` and
  `files/nba-bridge-comparison-coordinator/`. Dry-run upload inventories are
  850 and 716 files, respectively, with no extras or private/local files.
  Their manifest-derived SHA-256 values are
  `1741d1b3fb6220e60c96291889922bf17e2cc23946a46989e464860f2fe9f9ca`
  and `6ef0c78cdb68bf4138036d254023da4dbb2bbe1027c803ca373cf3faa5496894`.
- The sender attaches a digest of the bytes it signs; on signature failure
  the receiver compares it with its received bytes and logs only a boolean
  or unavailable marker. It does not log the digest, payload, signatures,
  cookies, grants, or signing values, and does not change public errors or
  authorization. Four synthetic cases passed with no network calls. A match
  plus the observed signature mismatch would indicate different effective
  signing inputs under the verified sender/receiver implementation; a byte
  mismatch instead indicates a request-path discrepancy. Do not claim either
  hosted conclusion before the approved comparison.
- This comparison requires two newly approved protected paid-disabled Preview
  deployments and a temporary website-only alias cutover with restoration.
  The existing deployments, coordinator alias, worker, Production, and
  credentials remain unchanged. No comparison deployment has been created.
- The NBA official injury-report index at 20:34 UTC listed its 15:30 ET
  December 28 report as the latest published link. The report was not parsed
  and does not establish any player's current availability.

### Hosted signing comparison result

- With explicit approval, deployed protected, paid-disabled comparison
  coordinator `dpl_2C8Y4NRmoxARZPZuUbk3vfdHr3qz` and website
  `dpl_72bD2r6c3LA7pZqadtWKeV2QhbKB`. Both reached READY. After the
  same-origin no-purchase comparison, the website alias was restored and
  verified on `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- The protected comparison logged only that the website's signed request bytes
  matched the coordinator's received bytes. Signature verification still
  failed. This strongly indicates different effective signing inputs, but does
  not independently prove whether the configured values differ or the
  signature header changed in transit. No secret, signature, payload, cookie,
  or grant was exposed. No credential was changed.
- The existing saved bridge Keychain item is present. Read-only metadata shows
  exactly one sensitive Preview signing binding on each dedicated website and
  coordinator branch. The installed Vercel CLI supports updating each binding
  in place with a value supplied over stdin. Reapplying the same saved value
  would require explicit approval; it would not rotate that value. Existing
  deployment snapshots remain available for alias rollback, but the prior
  write-only branch values cannot be independently restored unless saved.
- The official December 28 15:30 ET injury-report PDF was retrieved and
  fingerprinted at 20:36 UTC; all eight scheduled teams appear in its text.
  No player availability was classified, and no sportsbook or paid request
  was made by this source check.

### Corrected Preview bridge verified

- The operator approved reapplying the existing saved Keychain signing value
  to the two dedicated Preview branch bindings. Both were updated in place;
  metadata confirmed one sensitive Preview binding on each branch and an
  advanced update timestamp. The value was not displayed or rotated. The
  protection-bypass and sportsbook credentials were not changed.
- The verified original coordinator candidate was deployed paid-disabled as
  protected READY Preview `dpl_BnuZs3m1NYr1n8WntbcLa4jCpmr1`, and the verified
  original website candidate was deployed paid-disabled as protected READY
  Preview `dpl_4HnMRURe7LBLMxiEY77McjWvBQhK`, configured to target that
  coordinator directly. The website has blank sportsbook-key overrides.
- During the approved temporary website-only alias cutover, the operator's
  same-origin Chrome status check returned HTTP 404 `NOT_FOUND`. Sanitized
  request logs confirm the corrected website GET and corrected coordinator
  bridge POST both returned 404 at 20:51 UTC. This verifies signed bridge
  communication and the existing passkey session. The website alias was then
  restored and verified on `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- The stable coordinator alias and worker remain on the old paid-disabled
  coordinator. The new coordinator's provider/ledger identity, actual worker
  wake, current signed game plans, paid activation, final alias cutover, and
  fresh acquisition-to-publication flow remain unverified. No paid request
  or Production change was made. A further alias cutover, paid enablement,
  and any exact-scope paid request require their applicable approvals.

### Free preparation failure and diagnostic candidate

- With approval for four free preparations through the corrected coordinator,
  the first game, New Orleans at Toronto (`401910207`), returned HTTP 503
  `PREPARATION_UNAVAILABLE`. The browser stopped before the other games;
  execution and grant issuance were false. The website alias was restored and
  verified on `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- Sanitized logs confirm the corrected coordinator received the preparation
  request and emitted only the generic preparation failure. Deployment
  metadata contains all checked provider, ledger, storage, discovery, operator,
  and worker flag names; names do not prove effective values or credential
  identity. No provider/ledger mismatch is established by this failure.
- An isolated diagnostic coordinator is staged at
  `files/nba-preparation-diagnostic-candidate/`. Its 716-file dry-run upload
  inventory differs from the verified coordinator only in the preparation
  route; manifest-derived SHA-256 is
  `40beff7e8c974e46517234c281a5f6bdf40c0ad3b52a503798a71abdc3e0a947`.
  It logs only fixed preparation stages and read-only provider/ledger match
  booleans, never values, fingerprints, request bodies, or player data. Three
  synthetic offline route tests passed, including a successful free path.
- Hosted diagnosis would require explicit approval for a protected,
  paid-disabled diagnostic coordinator and a protected website Preview pinned
  to it, followed by one free preparation during a temporary website-only
  alias cutover and verified restoration. No such deployments or cutover have
  been approved. Do not retry the failed execution ID or make paid requests.

### Preparation diagnostic result

- With explicit approval, deployed the protected paid-disabled diagnostic
  coordinator `dpl_AQFTmoCSksn3YnQg1bYptGSQ51E3` and unchanged website
  `dpl_CbNHkUTfpYwnkYE7dh8xRgS5mrQa`. A temporary website-only alias cutover
  supported one free preparation, which returned HTTP 503 without execution
  or a grant. The website alias was restored and verified on
  `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- Sanitized diagnostic logs locate the exception in `mapping_free_discovery`.
  The read-only authority check reports the ledger endpoint/namespace match,
  provider credential present, provider identity mismatch, accounting not
  ready, stale balance observation, and no pending credits. The mismatch is
  a confirmed independent blocker; the diagnostic does not establish that it
  was the sole cause of the free-discovery exception.
- A separate existing read-only local-provider/ledger comparison returned
  `LEDGER_UNAVAILABLE`; no identity match for a local key was established.
  No credential values were displayed, no credential was changed, and no
  paid request was made. Do not retry the failed execution ID or activate
  paid acquisition while the provider and ledger identities differ.
- At the operator's direction, a subsequent targeted read-only check compared
  the saved coordinator key in the earlier session's private coordinator
  environment file against the isolated ledger account only. The identities
  match. The key and fingerprints were not displayed; there were no provider
  requests or writes. The installed Vercel CLI supports adding a sensitive
  Preview variable scoped to the dedicated coordinator branch via stdin.
  Creating that binding and deploying a verification candidate require explicit
  approval; do not overwrite the unscoped Preview key, rotate a credential,
  or add the sportsbook key to the website branch.

### Three-game free preparation verified

- With explicit approval, added one sensitive `THE_ODDS_API_KEY` Preview
  binding only to `deepside-nba-coordinator-isolated-20261228`, supplied from
  the saved key that matched the isolated ledger immediately before creation.
  The unscoped Preview key, Production, website branch, and worker were not
  changed. Deployed protected paid-disabled coordinator diagnostic
  `dpl_4k3jxGDiHqQ7PhMcZmZQq9hkGigG` and website
  `dpl_2u1HXMGi4LdSQiKnJbs53SLEwtuP` for verification.
- During the approved temporary website-only cutover, the operator reported
  three successful no-purchase preparations, and sanitized coordinator logs
  confirm three HTTP 200 bridge requests. The existing preparation route's
  authority gate requires matching provider and ledger identities, current
  balance, no pending credits, and adequate available budget. The website alias
  was restored and verified on `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f`.
- Scope is limited to New Orleans at Toronto (`401910207`, event
  `ceaad85f17bd8cb38c3d891b53f18dc7`), Cleveland at Boston (`401910208`, event
  `c8af0d9a043ca46ba977a5446546b950`), and Golden State at Phoenix
  (`401910209`, event `df23cf6e2b3e81783be2f4e3a763b484`). Each requested the
  existing 15 markets in `us`/`us2`, estimated at 30 credits and one request.
  The combined 90-credit/three-request figure is an estimate, not a provider
  spending guarantee; actual market availability is not established.
- The three authorization deadlines were 21:24:35.914, 21:24:43.491, and
  21:24:49.741 UTC on December 28 and are expired. Refresh all plans, scope,
  deadlines, and authority immediately before any approval. The operator
  explicitly excluded Minnesota at Denver from the current run. No paid
  request or passkey grant was issued.
- A later read-only handoff check found all three queues empty, no active or
  malformed V1/V2 leases, 12 completed and one failed research job. These
  observations are time-sensitive and must be repeated before a cutover.
  The corrected coordinator is not yet the stable worker target; paid
  activation and both final Preview alias changes require separate approval.

### Paid-gated Preview activation

- With explicit approval for activation but not purchase, deployed the
  verified coordinator with the existing paid-acquisition gate enabled as
  protected READY Preview `dpl_7mDy6VdRsLTgueEoLg9vz5W6UoS7`. Deployed the
  verified website with blank sportsbook-key overrides as protected READY
  Preview `dpl_CwDn4e1W7mgJotVYKZBZmzeTYbdE`, pinned to the stable coordinator
  origin. A separate protected website Preview pinned to the unique new
  coordinator passed a free preparation with matching provider/ledger gate,
  30 estimated credits, zero paid requests, and no execution or grant.
- Immediately before cutover, all three queues were empty, active and malformed
  V1/V2 leases were zero, and isolated account/monthly pending credits were
  zero. Both stable Preview aliases now target the new deployments. The
  coordinator's signed bridge returned 404 for a nonexistent job through the
  final website, and the existing worker repeatedly received HTTP 200 from
  the stable coordinator origin. This verifies wake connectivity, not a fresh
  paid handoff or publication.
- Rollback deployments remain website `dpl_DNV9vrCSBJwT6ys59HMFZTboGd7f` and
  coordinator `dpl_BQEDoF756zrVK4PX3GS988pwCpv3`. No Production or credential
  changes occurred during activation. No paid request or passkey grant has
  been made. Refresh the three approved-scope game plans and their deadlines,
  then obtain separate exact-scope acquisition approval before any purchase.
- After activation, the operator reported refreshed free plans for the same
  three games and exact event IDs, 15 requested markets in `us`/`us2`, each
  estimated at 30 credits and one request, with no paid requests or grants.
  Their authorization deadlines were 21:41:44.968, 21:41:51.148, and
  21:41:57.706 UTC and have expired. The plans must be refreshed again before
  execution; the 90-credit/three-request estimate is not a guaranteed provider
  spending cap. Minnesota at Denver remains explicitly excluded.

### Approved three-game acquisition in progress

- The operator separately approved the three specified games, 15 markets in
  `us`/`us2`, up to 30 estimated credits and one request per game, and a
  cumulative application authorization of 90 credits / three requests. No
  automatic retry is authorized after an uncertain outcome. Actual provider
  charges are not guaranteed by the estimate. Minnesota at Denver is excluded.
- Before creating the distinct 90-credit / three-request passkey budget, the
  earlier 60-credit / two-request authorization showed zero spent, zero
  pending, and no uncertainty. The operator confirmed the new 90/3 budget.
- New Orleans at Toronto execution `4049fa36-21b4-49f9-86d8-6a00b70edf47`
  was approved and submitted once. A read-only check verified the signed plan
  and event scope, matching settlement of 28 credits, and a purchased-research
  index. Its game state was `RESEARCH_READY` and job status `QUEUED`; fresh
  research and publication are not yet verified. Do not retry or repurchase
  this game. The other two games have not been submitted under this approval.
- Hosted worker logs subsequently show repeated Finder-handoff failures with
  generic `DEEPSIDE2_WORKER_FAILED`; the job remained `QUEUED`. The existing
  daemon is still running one instance. This is a processing failure, not a
  reason to purchase the already-settled odds again.
- The active worker's pinned AMD64 manifest is
  `sha256:94e0f949f05cc3a99b27429f735a8bd681e049713892f9be31e8fbd616358b81`.
  The locally available image's platform descriptor matches that exact digest.
  In a read-only, network-disabled container running as `node`, importing the
  Finder entry point fails because `/app/communication/intent.ts` is absent.
  Supplying only that file from the manifest-verified worker candidate makes
  the same import succeed. This is a concrete image defect consistent with
  the hosted generic error; the log alone did not expose its underlying cause.
- A minimal local image overlay is staged under
  `files/nba-worker-import-fix/`, adding only that module with non-root-readable
  permissions. Its AMD64 manifest is
  `sha256:20687e5a1e5b9ff99a7318852e8ebf5e6da46dbb0f0175bf4e9df3e71b455b7a`;
  its module matches the existing worker manifest and its user, entrypoint,
  command, environment, and working directory match the deployed base. The
  Finder import passes as `node` with network disabled. Full hosted recovery
  and publication remain unverified.
- Direct registry inspection returned HTTP 401 because Docker registry
  authentication is separate from the Vercel CLI session. The installed CLI
  supports VCR login and image push, but no registry login, image push, worker
  stop, worker deployment, or credential change has been performed for this
  correction. Any such actions require explicit approval; do not change
  Production or start a second worker during rollout.

### Worker import correction and expired receipt

- With explicit approval, authenticated Docker to the existing Vercel registry,
  pushed the tested single-module overlay, stopped the existing Preview worker,
  verified zero instances and no active V1/V2 leases, then deployed
  `dpl_F8i29idYLfibmuyp7bkyUNRn5Uzi` in `deepside2-worker`. One ready instance
  now runs the verified AMD64 image
  `sha256:20687e5a1e5b9ff99a7318852e8ebf5e6da46dbb0f0175bf4e9df3e71b455b7a`.
  The prior image remains the rollback target. No Production or sportsbook
  credential change or additional sportsbook purchase was made.
- The corrected worker passed the former missing-module boundary, but its
  first recovery attempt reported `V1_RECEIPT_EXPIRED`. The first game's
  already-settled 28-credit receipt must not be presented as a current price.
  Its job remains `QUEUED`; the expiry check occurs before Finder lease
  ownership is attached, so the existing fenced failure-report path cannot
  mark this particular early failure terminal. Do not retry the acquisition,
  clear its tracking, or bypass lease/freshness protections. The other two
  games remain unsubmitted; no fresh published results have been verified.

### Prepared fenced expiry-reporting correction

- With explicit operator approval, scaled the existing `deepside2-worker`
  daemon to zero after verifying no unrelated active work or leases. The
  settled first-game receipt and queued job remain untouched; the worker is
  intentionally paused to stop repeated failed recovery attempts.
- An isolated worker fix is staged at `files/nba-worker-expiry-fix/`. On an
  early `V1_RECEIPT_EXPIRED` without lease context, it acquires a Finder
  lease, rechecks that the same run/date remains incomplete and expired,
  releases the lease, and passes that ownership to the existing fenced failure
  report. Busy, refreshed, published, missing, or unreleased cases do not
  produce an expired failure report. It neither purchases odds nor relaxes
  quote freshness or the coordinator's lease fence.
- Nine synthetic helper tests, 27 existing handoff/coordinator tests, and 19
  isolated-Redis lease tests passed. The local AMD64 image
  `sha256:6875847cbff18e0c639d4d8db2bb8075371a4feeb3bc967095f8cb96ee5fcec5`
  imports the helper and Finder entry point as `node` with networking disabled;
  runtime user, entrypoint, command, environment, and working directory
  match the current worker image. Hosted terminal-state reporting and receipt
  recovery remain unverified. No image upload or deployment for this fix has
  occurred; both require separate explicit approval.

### Expired job marked terminal

- With explicit approval, uploaded the tested fenced-expiry image and deployed
  `dpl_8vGjwHRY5NiyJxbzZgxjv8g1YtXq` to the existing `deepside2-worker`
  environment while the worker was stopped. One ready instance now runs the
  verified image. The previously deployed worker image remains available for
  rollback; no Production, credential, alias, or additional paid change was made.
- A read-only job check now reports `FAILED` with
  `V1_SLATE_WORKER_INCOMPLETE` and per-game `V1_RECEIPT_EXPIRED` for the first
  execution. The original 28-credit receipt remains retained and must not be
  repurchased without separate approval. This verifies fenced expiry reporting,
  not successful research or publication. The two remaining approved games
  have not yet been submitted.
- The current website offers tracking clearance only for completed jobs, so it
  does not expose a way to move to another game after this confirmed terminal
  expiry. Do not manually clear its tracking or bypass the server's purchase
  safeguards. An isolated website candidate at
  `files/nba-terminal-review-website/` adds an explicit acknowledgement only
  for the exact failed/expired, single-game `RESEARCH_READY` state. It rechecks
  the server status and saves a local review record before clearing the active
  tracking pointer; all uncertain and other failures remain blocked.
- The 851-file dry-run upload inventory contains only the modified acquisition
  component and one new helper relative to the verified website candidate;
  source SHA-256 is
  `935b7f12e9a90ef0082acab5e3579773fbbbaa17222a57f4bb39edb0ed57f7fa`.
  Nine persistent offline tests, synthetic browser success/change/storage
  scenarios, focused type-check, and lint passed. The candidate has not been
  deployed. Any website deployment and Preview alias change require approval;
  the current website rollback target is `dpl_CwDn4e1W7mgJotVYKZBZmzeTYbdE`.

### Expired receipt acknowledged

- With explicit approval, deployed the website-only recovery candidate as
  protected READY Preview `dpl_41o7tvkvFCLYrp9JMxQ43i3sptGY` and moved only
  the stable website Preview alias to it. The operator confirmed the expired
  first receipt was acknowledged and the game selector returned. The durable
  28-credit receipt remains retained; no new quote request was made by the
  acknowledgement. The previous website deployment
  `dpl_CwDn4e1W7mgJotVYKZBZmzeTYbdE` remains the rollback target.
- The operator's read-only budget status reported maximum 90 credits / three
  requests, 30 credits / one request recorded as spent, zero pending, no
  uncertainty, and 60 credits / two requests remaining. This application
  accounting differs from the first provider settlement of 28 credits; do not
  assume 62 credits remain in the application authorization. Cleveland at
  Boston and Golden State at Phoenix remain the only approved unsubmitted
  games. Refresh and verify each plan and passkey scope before submission.

### Second-game receipt reconciliation required

- The operator submitted Cleveland at Boston once under the approved scope,
  execution `b4ad17a5-2262-4c5b-a2eb-b1430b5b5b66`. A read-only check verified
  its signed plan and event scope, matching 28-credit settlement, and a
  purchased-research index. Its job is `FAILED` with
  `V1_HOSTED_ACQUISITION_FAILED:RECEIPT`; game state is
  `RECONCILIATION_REQUIRED`. The underlying receipt-stage error is not yet
  classified by the sanitized runtime log.
- Do not retry, repurchase, clear this job's tracking, or submit the third game
  while the receipt outcome is under reconciliation. The first and second
  provider settlements total 56 credits; no fresh published results have been
  verified. The third game remains unsubmitted and the fourth is excluded.
- A scoped, read-only inspection of the retained second receipt verified its
  settlement binding and classified the validator failure as
  `NBA_RECEIPT_QUOTE_IDENTITY_AMBIGUOUS`. Aggregate analysis found six
  same-side duplicate normalized quotes; all six were fully identical, with
  no differing normalized fields, conflicting odds, timestamps, or sportsbook
  names observed. No player, quote, credential, or fingerprint was displayed.
  The original receipt was not modified and no sportsbook request was made.
- The second receipt was captured at 22:41:06.892 UTC and its five-minute
  receipt window expires at 22:46:06.892 UTC on December 28. Individual quote
  freshness was not established. Do not treat it as current after expiry or
  change the duplicate-quote validation policy without explicit review and
  approval; the terminal job remains `RECONCILIATION_REQUIRED`.

### Offline exact-duplicate correction

- With explicit approval for offline preparation only, staged a coordinator
  candidate at `files/nba-quote-dedupe-coordinator/` that collapses only
  fully identical normalized quote duplicates. Non-identical prices,
  timestamps, sportsbook identities, or other normalized fields still fail
  the ambiguity check; the source receipt is never modified. The earlier
  716-file dry-run inventory verified the duplicate-only candidate before the
  historical website safeguard below was added. A new dry run of the current
  candidate verified 716 unique paths, included both changed source files
  with matching upload hashes, and created no deployment. The current
  coordinator candidate changes
  `lib/nba/prediction/researchReceipt.ts` (SHA-256
  `97d183df0a308f5cfd2f6934e1ef6b64f7da93c3d40c7dbb0113fc57c0a2d7b4`) and
  `lib/ai/agent/tools.ts` (SHA-256
  `ba3c1c1cb98bdbb8871d8a964f0517bbc964150965d5d9cb81483453e8fd51ae`).
  The upload hashes matched `90dbf216161aa6cf40e4cbf5115879b6ec713ba0` for
  the receipt normalizer and `2ee8a3a532285ded0fd9b3111add1957b12d9439` for
  the historical converter. No deployment, alias, environment, worker, or
  live-storage change was made.
- Eight focused synthetic tests passed for identical duplicates, conflicting
  prices and metadata, freshness, and receipt immutability. Eleven existing
  receipt/freshness regression tests, focused type-check, and lint passed.
  A read-only historical validation using the staged candidate verified the
  second receipt's settlement binding and parsed 2,516 player and 294 game
  quote records; it did not establish current prices or publish results.
- An isolated local worker image with the same normalizer, based on the
  current fenced-expiry worker, has AMD64 manifest
  `sha256:385a233e625d47f7779c39ebc00854673f4f74c794ee6b197b15364c1d82ee8f`.
  Offline container tests passed for exact duplicates, conflicting prices,
  and Finder import; runtime configuration is unchanged. No image upload,
  deployment, data write, or additional paid request was made for this fix.
  Hosted deployment and any further purchase require separate approval, and
  the second job remains in reconciliation with expired quotes.

### Retained Cleveland receipt historical research, December 28, 2026

- A read-only, scope-bound inspection verified the second execution's retained
  plan, receipt, public-evidence reference, and matching 28-credit settlement.
  At the receipt's original observation time, the archived public evidence
  passed the unchanged readiness checks for 11 eligible players. The quote
  window is expired; this establishes historical replay readiness only.
- Copied the three hash-verified immutable artifacts and authenticated run
  reference into a private local directory. Ran the actual archived Finder
  against a separate local Redis and archive with outbound IP networking
  denied. All seven receipt-matched players completed, yielding 657 candidates.
  No live Redis or Blob writes, sportsbook requests, retry, or purchase occurred.
- The local website session builder exposed a second historical safety defect:
  it retained original model probabilities and marked expired prices current
  in the generic session, despite rendering each presentation quote as expired.
  The archived-to-generic conversion now forces stale price status, clears
  probability/EV-based price outputs and qualification flags, preserves the
  captured model estimate only as historical evidence, and removes alternate
  line recommendations. Regression tests cover this conversion. The verified
  correction is present in the isolated coordinator candidate and website
  source candidate; the worker image remains limited to the receipt normalizer.
- The corrected local replay produced a persistable historical session with
  657 expired quote presentations and zero qualified candidates. All five
  website ranking modes (BEST, MOST LIKELY, BEST VALUE, LOW THRESHOLD, and
  STRAIGHTS) were verified using the website candidate's ranking code. Each
  mode returned 25 maximum rows over pages of 20 and 5, preserved the -600
  odds floor, and returned zero current-eligible or validated selections.
  Local desktop and mobile browser checks exercised all five tabs, page
  navigation, expired labels, and session restoration after refresh using
  intercepted responses generated from this genuine local historical replay;
  external requests were blocked.
- The same stale-price correction is prepared in the isolated website source
  candidate at `files/nba-terminal-review-website/` (same `tools.ts` SHA-256
  above). The worker overlay remains limited to
  `lib/nba/prediction/researchReceipt.ts`; its previously verified local image
  hash remains
  `sha256:385a233e625d47f7779c39ebc00854673f4f74c794ee6b197b15364c1d82ee8f`.
  No coordinator deployment was created, the website candidate was not
  deployed, and the worker image was not uploaded or deployed.
- This verifies historical research and the local website rendering path, not
  hosted Preview publication or fresh sportsbook prices. The website-only
  candidate's ranking route uses hosted session storage, so no hosted session
  or access grant was created. The local coordinator was not deployed and the
  worker image was not uploaded. Deployment and any live-storage publication
  still require explicit approval. The original second job remains
  `RECONCILIATION_REQUIRED`; do not clear it, repurchase, or submit the third
  game on the basis of this historical verification.

### Coordinated protected Preview rollout and Cleveland handoff, December 28, 2026

- After explicit approval for this exact Preview cutover and Cleveland-only
  historical writes, deployed the validated coordinator as READY protected
  Preview `dpl_GXsRpKgUUayoNaxp2uLGjagt3xZq`
  (`deepsidee-3hm0m53zl-deepside.vercel.app`) and the website as READY
  protected Preview `dpl_HyCRWv9hozQ4iQKopWfF4Cbh8kaF`
  (`deepsidee-as5i01g2i-deepside.vercel.app`). The coordinator dry-run
  contained 716 unique files; the website dry-run contained 851. Both
  included their tested historical safeguards. No Production deployment or
  project environment-variable change occurred.
- Updated the existing `deepside2-worker` custom Preview environment with
  READY deployment `dpl_GkkQKLFxmfJhDnwJ7nAA9CFULTEQ`, using the tested
  AMD64 VCR image `sha256:cc865b09a62e777428c61e7e51302b794a4e2a0b9d59bb1c4083538573acb6a1`.
  The local image ID and VCR manifest digest match. The worker remains one
  `iad1` instance requesting `2Gi`; its previous deployment
  `dpl_8vGjwHRY5NiyJxbzZgxjv8g1YtXq` and image digest
  `sha256:6875847cbff18e0c639d4d8db2bb8075371a4feeb3bc967095f8cb96ee5fcec5`
  are retained for rollback.
- The stable protected aliases now point to coordinator
  `dpl_GXsRpKgUUayoNaxp2uLGjagt3xZq` and website
  `dpl_HyCRWv9hozQ4iQKopWfF4Cbh8kaF`; readback confirmed both. The existing
  coordinator paid gate is unchanged; automatic refresh and prospective
  collection remain disabled. Website sportsbook-key overrides remain empty.
- A post-rollout read-only worker audit found queue depth zero, no queued,
  running, interrupted, invalid, or orphaned jobs, and zero active leases.
  The exact Cleveland job remains `FAILED` with
  `V1_SLATE_WORKER_INCOMPLETE`; its game remains
  `RECONCILIATION_REQUIRED`, is not queued, and has no active lease. Its
  immutable receipt and matching 28-credit settlement remain valid. No status
  was cleared or rewritten and no sportsbook request was made.
- Hosted archival replay/publication has **not** run. The shared VS Code
  browser returned `403 OPERATOR_REQUIRED` because it does not hold the active
  Chrome operator cookie; its UI also restores an unrelated Dec. 8 job ID.
  The operator's authenticated Chrome status GET returned HTTP 200 for the
  exact Cleveland execution, with `FAILED` /
  `V1_SLATE_WORKER_INCOMPLETE`, confirming the repaired signed bridge. The
  read-only ledger inspector independently verifies its receipt, settlement,
  and `RECONCILIATION_REQUIRED` game state. No hosted Redis/Blob research
  checkpoints, saved session, or share grant have been written. Do not use an
  unguarded storage writer or bypass the passkey.
- Continue from the authenticated Chrome session with the archived action for
  Cleveland purchased-research run `55834e75-0947-41a7-9535-c54cd0a944cc`
  and date `2026-12-28`. The slate execution ID for the status GET is
  `b4ad17a5-2262-4c5b-a2eb-b1430b5b5b66`; do not pass that execution ID as
  `runId` to the historical action.
  Confirm `historical:true`, `fresh:false`, and zero paid requests; then call
  `deliver-completed` and verify the saved historical session and all five
  modes. The terminal failure/reconciliation markers remain intact. The final
  live-acquisition test is not prepared or authorized until hosted historical
  publication passes; no third-game purchase was attempted.

### Bridge signing binding repair, December 28, 2026

- The bridge comparison deployment logged `payloadMatches: true` immediately
  before HMAC rejection. This proves the signed bytes arrived unchanged and
  isolates the failure to different effective signing inputs, not path or
  envelope validation. Source comparison found no change to the HMAC prefix or
  envelope contract. The website rollout had selected the older
  `deepside-nba-coordinator-20261227` branch instead of the dedicated
  `deepside-nba-website-bridge-20261228` branch holding the approved signing
  binding.
- Reapplied the existing Keychain signing value in place to exactly the
  dedicated website and coordinator Preview branch bindings. Metadata
  readback confirmed one sensitive Preview binding on each branch. The value
  was not generated, displayed, or rotated; protection-bypass and sportsbook
  credentials were untouched.
- Re-deployed only the coordinator bridge diagnostics and the same website
  candidate on the correct dedicated website branch. The current protected
  aliases are coordinator `dpl_55g7mdyW85jVEeYMUXph1hzSna7Y` and website
  `dpl_38hmeVGgu1fShHsGyXWFEC7q6agB`; both are READY. The worker and its image
  are unchanged. Automatic refresh, odds keys, paid gates, and Production
  settings were not changed.
- The updated coordinator logs only fixed validation-stage labels and the
  boolean payload-hash match result. After the same-value rebind, the
  authenticated Chrome status GET returned HTTP 200 with the expected failed
  Cleveland job state, verifying the signed connection. No historical
  checkpoints, saved session, or share grant have yet been written; Cleveland
  remains `FAILED` / `RECONCILIATION_REQUIRED`. No acquisition retry or odds
  purchase was made.

### Cleveland historical replay scope diagnosis, December 29, 2026

- The authenticated archived-research POST returned HTTP 503
  `ARCHIVED_RESEARCH_UNAVAILABLE`; hosted diagnostics classify the underlying
  failure as `V1_ARCHIVED_RESEARCH_SCOPE_INVALID`. The request incorrectly
  supplied slate execution ID `b4ad17a5-2262-4c5b-a2eb-b1430b5b5b66` as the
  historical `runId`. The retained purchased-research index and settled run
  reference identify the correct run ID as
  `55834e75-0947-41a7-9535-c54cd0a944cc` for game `401910208`, event
  `c8af0d9a043ca46ba977a5446546b950`.
- A scoped read-only inspection found zero player-batch checkpoint pointers
  and no archived report checkpoint. The failed scope check therefore wrote
  no Finder batch/report artifacts. The manual diagnostic list under the
  execution ID contains one `ARCHIVED_RESEARCH` failure with code
  `V1_ARCHIVED_RESEARCH_SCOPE_INVALID`; no archived-research diagnostic was
  found under the correct purchased run ID. The job and game reconciliation
  markers are unchanged. The local replay still validates all seven players
  and 657 historical candidates from the retained receipt. No paid request or
  odds retry occurred.

### Cleveland hosted replay failure: website parser mismatch, December 29, 2026

- The corrected hosted request used the proper purchased-research run ID
  `55834e75-0947-41a7-9535-c54cd0a944cc`, but still returned
  `ARCHIVED_RESEARCH_UNAVAILABLE`. The hosted manual diagnostic recorded
  `failureCode: UNCLASSIFIED`, duration 13 ms, and peak RSS about 235 MiB.
  The failure occurred before any Finder checkpoint save; a corrected
  read-only audit found zero player checkpoints and no report checkpoint.
- Source comparison isolated the mismatch: the successful local replay used
  the coordinator candidate's `lib/nba/prediction/researchReceipt.ts`, which
  collapses only fully identical normalized same-side quotes. The website
  deployment's copy lacked that guard and threw
  `NBA_RECEIPT_QUOTE_IDENTITY_AMBIGUOUS` for Cleveland's six exact duplicate
  quotes. That non-V1 error was not in the manual diagnostic allowlist, so
  hosted logs reduced it to `UNCLASSIFIED`.
- Applied the same exact-duplicate-only normalizer to the website candidate's
  receipt parser. Conflicting odds, timestamps, sportsbook identities, and
  other quote differences still fail closed; freshness checks are unchanged.
  The candidate parser SHA-256 now matches the tested coordinator parser at
  `97d183df0a308f5cfd2f6934e1ef6b64f7da93c3d40c7dbb0113fc57c0a2d7b4`.
  Eight focused duplicate/freshness cases passed against the website
  candidate; 18 receipt and archived-batch regression tests passed.
- Deployed the corrected website as protected READY Preview
  `dpl_5iFabG1YXBS1kX6ks5aTqXhFcJzu` on the existing website signing branch;
  the stable website alias points to it. The coordinator, worker, signing
  values, paid gates, and Production were not changed by this parser fix.
  The genuine local replay still completes seven players/657 candidates and
  all five historical modes with expired quotes and zero qualifications.
- The hosted historical replay has **not** been rerun after this correction.
  No checkpoints were written by either failed attempt, and Cleveland remains
  `FAILED` / `RECONCILIATION_REQUIRED`. Resume only once from Chrome using the
  purchased-research run ID above, not the slate execution ID; do not retry
  odds or alter the terminal markers.

### Golden State–Phoenix no-spend readiness, December 29, 2026

- ESPN currently reports game `401910209` as scheduled/pregame, Golden State
  Warriors at Phoenix Suns, tipoff `2026-12-29T02:00Z`. The earlier expected
  provider event ID is `df23cf6e2b3e81783be2f4e3a763b484`, but a fresh local
  provider-events discovery request returned HTTP 401 with no credit header.
  Therefore the provider event mapping is **not freshly verified**; the
  coordinator's no-paid preparation endpoint must confirm it before approval.
- A one-game strict public-evidence capture observed at `2026-12-29T01:12:53Z`
  (five-minute local validity) covered only game `401910209`. It captured 18
  Golden State and 17 Phoenix roster players; all 35 profiles and game histories
  were present with logs. The latest official injury report was reported at
  `01:00Z`, fetched at `01:12Z`, with 12 matched rows, zero unresolved rows,
  and all 12 statuses `OUT`. Twenty other roster players were `NOT_LISTED_ON_SUBMITTED_REPORT`;
  this is not affirmative availability. Three additional players lacked
  sufficient market history. The provisional player-readiness check returned
  20 eligible players, 10 per team, for each of the 11 supported player-prop
  markets; the scoped full-15 readiness check returned READY with game-line
  context present. The capture is now stale and must be refreshed at hosted
  preparation time.
- The coordinator authority read shows ledger/provider identity bindings
  match, pending credits are zero, but `accountingReady=false` and
  `balanceCurrent=false`. The exact remaining budget is therefore unknown and
  no passkey approval is ready to present. The worker is idle: zero queue depth
  and zero active leases.
- Intended passkey scope, only after hosted preparation re-verifies mapping,
  current injury/history readiness and balance: one game `401910209`, provider
  event `df23cf6e2b3e81783be2f4e3a763b484` subject to fresh confirmation, the
  existing 15-market scope, regions `us`/`us2`, American odds, maximum 30
  credits, one request, zero retries, no automatic or recurring refresh.
  Preparation must return a fresh unexpired plan and refreshed budget with
  sufficient headroom; otherwise no approval or purchase. No odds request or
  passkey grant was made during these checks.
- A scoped strict public-data capture at `2026-12-29T01:12:53Z` found 18
  Golden State and 17 Phoenix roster members, with all 35 profiles and player
  histories captured. The `01:00Z` official injury report had 12 matched rows,
  all `OUT`, and zero unresolved rows. The other 20 roster players were not
  listed on the submitted report; that omission is not affirmative availability.
  Provisional model-readiness found 10 research-eligible players per team for
  each of the 11 player-prop markets; three players were excluded for
  insufficient market history. This local snapshot expired after five minutes
  and is not current approval evidence.
- The same-time ESPN scoreboard confirmed the game as pregame with tipoff
  `2026-12-29T02:00Z`. The local provider-events endpoint returned HTTP 401
  without a credit header, so the provider event mapping was not freshly
  verified. Coordinator authority readback showed `bindingMatches:true` and
  `providerMatches:true`, but `accountingReady:false` and
  `balanceCurrent:false`; pending credits were zero. A fresh hosted zero-paid
  preparation must reverify event mapping, refreshed balance, and public
  evidence before any passkey approval is presented. No paid request or
  passkey grant was made.
- At `2026-12-29T01:16:48Z`, the app's zero-credit preparation is still needed:
  the local provider-events lookup returned HTTP 401, and coordinator
  authority still reports a stale balance. The active Chrome session is not
  attached to the shared browser, so a fresh server-side preparation response
  and passkey presentation cannot be inspected here. Run the app's existing
  `Prepare free request` control for game `401910209` in the authenticated
  stable Preview. Continue to passkey approval only if the returned plan
  independently confirms the event mapping, current public/injury evidence,
  fresh budget, one selected game, exact 15-market scope, `us`/`us2`, at most
  30 credits, one request, zero retries, and an unexpired plan. Otherwise stop.

### Minnesota-Denver identity rollout, December 29, 2026

- The NBA injury report at `02:30Z` identifies Terrence Shannon Jr. as
  Minnesota `OUT` and DeMar DeRozan as Denver `OUT`. Shannon's official NBA
  roster identity and the captured ESPN roster identity match. The exact
  `Jr`/`Jr.` punctuation correction is deployed without fuzzy matching or
  changing the report's availability status.
- DeRozan remains unresolved for this game: the NBA and ESPN Denver rosters
  omit him, and his NBA profile reports `ROSTERSTATUS=Inactive` and no team.
  The current report and roster/profile evidence conflict; no team assignment
  or availability clearance was inferred. The fresh local snapshot observed
  at `02:37:50Z` has 17 rostered players with profiles and histories for each
  team. Minnesota has six research-eligible players; all 17 Denver players
  remain `CONFLICTING_EVIDENCE`, with zero eligible. Minnesota's 11 unlisted
  players are not treated as confirmed available. The snapshot expires after
  five minutes. Do not equate an eligible-market check on one team with
  verified meaningful coverage for both teams.
- The one-file identity correction is active on protected website Preview
  `dpl_ApQxqQRCgK1FYQDXpFYYrtyhNY5o`, coordinator Preview
  `dpl_98c5UsbEZS849U1YPoTFDHJzEtmW`, and single `iad1` worker deployment
  `dpl_79fYC6kFZiyA9gCybpSxwC1HNeU9`. The worker image digest is
  `sha256:e22fb4758fc3d0649e39213564f0e61667956207665199787fe0f9562492077c`.
  Both stable aliases, branch bindings, source inventories, signed bridge,
  provider-ledger binding, worker wake requests, and idle queues were
  verified. The coordinator's Finder handoff flag remains enabled. Rollback
  website, coordinator, and worker deployments are respectively
  `dpl_2RSAZgjDHq2DfQLGiX3FjZsAh1GT`, `dpl_55g7mdyW85jVEeYMUXph1hzSna7Y`,
  and `dpl_GkkQKLFxmfJhDnwJ7nAA9CFULTEQ`.
- Four focused suites passed 80 tests with one existing skip; both isolated
  builds passed. The previous passkey 403 remains unclassified because the
  deployed log records only the exception class. Its prior plan structure
  and synthetic authorization checks passed offline, but this does not prove
  the user's assertion or authorization cookie. No passkey retry, new grant,
  paid odds request, or Production change was made. Coordinator balance was
  stale at the final read with zero pending credits; refresh the budget and
  both-team evidence before seeking any separate acquisition approval.

### Next-slate advance preparation, December 29, 2026

- The December 29 Eastern-time slate has nine scheduled games. Free provider
  discovery and hosted preparation matched eight; Philadelphia at Sacramento
  was `PREPARATION_EVENT_NOT_LISTED`. Each matched game was prepared for the
  15-market `us`/`us2` scope, one request and an estimated 30 credits. The
  eight separate plans total an estimated 240 credits/eight requests and have
  all expired. The full unapproved scope and exclusion are in
  `reports/nba-next-slate-2026-12-29-proposed-scope.json`. Actual provider
  charges may exceed an estimate; the estimate is not a provider-enforced cap.
- Public-only local captures and source-bound checks covered both teams in
  all nine games, with no unresolved injury rows at capture. Per-player
  exclusions and availability labels are in
  `reports/nba-next-slate-2026-12-29-advance-coverage.json`. These snapshots
  expired after five minutes and do not establish future availability or
  current prices. The last independently verified one-off authorization linked
  to Cleveland had 30 credits and one request remaining; the current browser
  authorization identity was not verified. A separate budget approval and
  fresh exact-scope passkey grants are required for any larger scope.
- The passkey route's server-only allowlisted action/reason diagnostics are
  tested and deployed as an isolated website Preview candidate from
  `/private/tmp/deepside-passkey-diagnostics-8xKnEM/source`, with exactly one
  changed upload file and a successful build. Deployment
  `dpl_4ukcCA9gF7mGzar1hY5wdyQHcHbV` is protected by Preview SSO and owns the
  stable website alias; immediate rollback is
  `dpl_Ff2vBeu58CyHfTsnQYiKb5ad2eoL`. The initial authority 503 was caused by
  the deployment omitting `DEEPSIDE2_ACQUISITION_LEDGER`, so it selected the
  legacy namespace. The replacement pins `isolated-v1` and the verified
  coordinator namespace/endpoint fingerprint as deployment-only overrides;
  no project env values or credentials changed. The user confirmed the Touch ID/passkey
  prompt appeared before the original 403, but its server-side cause remains
  unclassified. A no-grant login-only diagnostic through the trusted UI path
  transitioned past sign-in (passkey POSTs and an operator-session read
  returned 200); no grant or budget authorization was created. A later session
  read returned 401; the session DELETE returned 200 and the browser was left
  unauthenticated. A separate scripted WebAuthn call without a trusted UI
  gesture returned client-side `NotAllowedError` before assertion submission,
  which does not explain the original 403. After login, the restored page
  resumed its saved live job and made 52 periodic `refreshJobId` pricing-refresh
  POSTs. No coordinator bridge request was observed; the website had empty
  provider-key overrides and paid refresh disabled, and the saved-job refresh
  path reuses stored receipts. The page was navigated away without clearing its
  saved job; no refresh requests followed. Zero-credit discovery and balance
  reconciliation returned `x-requests-last: 0`; the coordinator is
  provider-matched, balance-current, and `accountingReady=true` with zero
  pending credits/requests and daily spend zero. The website authority returns
  200 with its provider key absent by design. The optional cache
  `refreshPreflight=1` endpoint still returns `REDIS_UNAVAILABLE`, but current
  manual preparation uses the authority route directly and does not depend on
  that diagnostics query. The old 403's request/challenge state is gone and the
  old logger did not retain its action or rejection code.
- The deployed website and coordinator matched all 211 shared research
  modules. The current worker deployment now runs the approved narrowed image
  `sha256:7c02f9cff232f34ad7988ff0dfd32fdeef927a1396fb548e2751d5c50acaa529`
  as `dpl_6KpPRpWxkBnMDVasoaVWehbdyJTg`. It preserves the current single
  `iad1` instance and 2Gi resources, has no sportsbook key, and passed hosted
  idle startup verification with empty queues and no active leases. No queued
  Finder handoff was available, so hosted execution of the changed publication
  code remains unverified until the approved first-game flow.
- A subsequent freeze audit found that the broad staged parity image replaces the
  worker's V2 validation source matching the prospective-freeze SHA-256
  `38b5a53753266d33d2aaab746f0cbc1770f87eac6925c4b01e95b1ba5dfe161a` with
  a different source. It also changes the V1 forward-source closure and remains
  held. The separate narrowed local candidate preserves all frozen V2 hashes
  and the worker V1 forward file. With TypeScript and three audit-only files
  mounted read-only, its 35-entry V1 closure hash matches the current worker
  (`81586f2b131b01a99eb26ae641b69dc3c334ac639f6cfd61bc5ffc147196a116`); its
  243-module publication graph matches the coordinator and 42 focused tests
  pass. Those audit files are absent from the image, so the closure comparison
  used read-only mounts and is not a self-contained in-image attestation. Do
  not modify the freeze or backfill model validation.
- The exact website-only diagnostic deployment request is documented in
  `reports/nba-passkey-diagnostics-deployment-approval-2026-12-29.md`. It is
  approved and deployed; the worker, coordinator, credential changes,
  grant approvals, enrollment resets and paid acquisition remain excluded.
  Seventy-eight isolated exact-scope passkey/manual-run tests passed, including
  the local virtual-authenticator test. The integrated browser’s platform
  authenticator capability check returned false; one login challenge began
  but produced no assertion-finish. The stale challenge was canceled. No
  game grant was issued. The user reports the 198-credit/9-request cumulative
  budget was approved in Chrome; its HttpOnly cookie/identity is not accessible
  from this shared browser context and must be status-verified in that Chrome
  session. The latest zero-credit eligible-only gate passed at
  `2026-12-29T05:23:13.729Z` for nine games with three priority markets, 54
  estimated credits and nine requests; this is readiness, not a purchase
  authorization. Chicago-Atlanta evidence was refreshed at
  `2026-12-29T05:22:29.853Z` and expires at `05:27:29.852Z`: both teams have 18
  verified profiles/histories, 35 of 36 histories have usable logs, two team
  contexts and 12 matched injury rows with no unresolved identities. For the
  final exact manual-run approval, use the three priority markets (6 estimated
  credits, 1 request) under the existing cumulative cap, and refresh evidence
  again if its five-minute window expires. Summary:
  `reports/nba-next-slate-2026-12-29-free-preparation.json`. No paid acquisition
  occurred.
- Offline workflow, freshness, publication, worker-session and ranking tests
  passed; a hosted retained historical result returned all five views with
  expired quotes and unvalidated outputs. This is not a fresh live acquisition
  or proof of automatic fresh publication. No new paid request or grant was
  made. Fresh evidence, provider mapping, account balance and exact approvals
  must be rechecked before any acquisition.