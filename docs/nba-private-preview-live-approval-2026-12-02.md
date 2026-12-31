# NBA Private Preview And Controlled Website Test

Deployment update: the user approved the listed deployment/configuration and zero-credit preparation. The single protected deployment is READY, but application activation is blocked by a verified local/Preview operator-key mismatch. See [the deployed verification and exact resume action](../reports/nba-private-preview-deployment-2026-12-02.md). No paid acquisition is authorized, and no second deployment is proposed by this update.

Status: **LOCAL IMPLEMENTATION AND SEALED BUILD VERIFIED; DEPLOYMENT AND LIVE CONFIGURATION APPROVAL REQUIRED**.

This document supersedes the blanket historical-reconstruction prerequisite in the earlier December 2 readiness report. It does not declare the old claims resolved, authorize a deployment, authorize hosted credential changes, or authorize fresh sportsbook spending.

## Historical Isolation Decision

The four unmatched filesystem events and the permanent Preview points-dispatch marker are event-specific evidence, not proof of account-wide outstanding reservations. Preserve their original files, values, TTLs and unknown outcomes indefinitely. No balance, receipt, claim, or timestamp has been reset or fabricated.

The existing NBA reservation boundary now explicitly quarantines these exact provider event IDs in deployed operation:

```text
3167a4072c65c9314c71d0fe49be8e28
42f48a4769eab3d1472d76aac0fd0fa7
6bfadbd22ed8a054cf82ec1b12b78243
aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
a5d2d9c68b7446860de658aa4bc33c5b
```

Tests with real isolated Redis verify that quarantined/claimed events remain blocked, records remain unchanged and permanent, and an unrelated event can reserve and settle through the existing atomic ledger. This is safe isolation, not a finding of no historical cost. Other retained local claims remain intact and continue to be checked by the existing local dispatcher.

Complete old billing reconstruction is **not required merely because unrelated legacy event records exist**. Forward readiness instead requires all of the following:

- An unrelated still-future event with a unique ESPN/provider identity, not a historical date or quarantined event.
- Independently collected local and hosted runtime snapshots matching the actual shared REST-origin fingerprint, physical namespace, logical ledger family, account key, provider credential fingerprint, and reservation/settlement script hashes.
- A fresh authenticated provider quota observation obtained from an explicitly authorized zero-credit events request using the same API key as paid acquisition. Binding an unbound ledger records only the credential fingerprint and a conservative balance observation. It never raises the retained remaining amount or resets spend.
- No shared outstanding reservations, current-period pending/unknown charges, same-event claims, malformed accounting, or budget/reserve violations. Recheck at preparation and dispatch. Old scans are not fresh authorization.
- Existing signed scope/grant, freshness, pregame, injury/identity, archival custody, atomic reservation, one-use dispatch and no-retry gates remain active.

This does not prove that unrelated operators with direct provider credentials cannot spend outside the app. A provider-key fingerprint establishes equal configured credentials, not the provider's billing-account owner or the absence of other API keys. Approval must designate this existing shared ledger as the forward authority for participating local/Preview NBA callers; do not activate any separate old writer or recurring collector. Unresolved old event outcomes remain available for later audit without blocking unrelated dates by themselves.

## Implemented In The Existing Workflow

1. The account hash now binds its first authenticated observation to a domain-separated SHA-256 provider-credential identity. A different configured key is rejected before observation/reservation mutation. Higher subsequent quota observations cannot raise the conservative remaining amount. No new Redis service or research framework was added.
2. Authenticated `GET /api/nba/research/authority?challenge=<fresh-64-hex>` reads the actual shared connection and account. It reports endpoint identity, physical namespace `''`, logical family `deepside:odds:auto:v2:`, account key, credential binding, current daily/monthly allowance and script hashes. It performs no writes, never authorizes paid dispatch, rejects anonymous access in production mode, and suppresses raw errors.
3. `POST /api/nba/research/manual-run` with `action: prepare` performs operator-authenticated zero-credit discovery, quota observation, strict public-evidence preflight, event/quarantine checks and budget validation. It does not reserve paid credits, dispatch odds, create a paid grant, or publish recommendations. It does archive discovery evidence and update the conservative account observation, so it requires explicit approval for that preparation step.
4. Hosted acquisition independently refreshes its account observation from validated discovery before reservation. Missing quota evidence blocks before paid dispatch. Previously the test fixture pre-seeded a fresh balance and masked this first-run gap.
5. The manual website now uses the strict free preparation action rather than a cached full-slate plan. Successful runs render the existing complete player research presentation, including MOST LIKELY, BEST VALUE and LOW THRESHOLD, instead of only a list of player names. Unsupported probability/value/scheme/availability evidence stays unavailable; no section is forced to contain picks.
6. Successful publication returns the existing scoped HttpOnly saved-read cookie and a saved-session link. Recovery uses the existing signed access, durable archive/session and expired-price rules. It never buys another quote merely to recover results.

Recent and season game history, injury evidence, minutes, usage/rotation, opponent/offense/defense context, scheme evidence, projection, push-aware probability/EV and risk are evaluated by the existing modules only where sources support them. Verified team matchup does not establish a verified defensive scheme. A live test must report each missing evidence category, and must not infer starters, role changes, availability, scheme or betting confidence from missing data. Model estimates remain UNVALIDATED, and unsupported ELITE/NUKE classifications remain prohibited.

## Independently Verify Runtime Authority

The new code has **not been deployed**. A local fixture or repeated scan of one connection does not establish the running Preview's binding. Current deployment metadata was read without decrypting credentials:

- Existing ready Preview: `dpl_36gUqeYzGeRuNe4QxgV5fr7xz1XD`, `https://deepsidee-20b5qz3jo-deepside.vercel.app`.
- Existing Production target remains `dpl_APmfyNJ1RxNwHzqtEDVHgctZ1SWF`.
- Project Vercel Authentication remains `deploymentType: all`.
- Redis, private Blob, Preview Odds API key and Preview operator secret already exist. Existing Preview deployment names include operator session flags/identity.
- Neither project-level metadata nor the current deployment's variable-name list includes `V1_DISCOVERY_OPERATOR_SECRET` or `V1_DISCOVERY_EVIDENCE_SECRET`. No secret values were decrypted or changed. The new manual route flag is absent/default-off.

After the approved consolidated deployment:

1. Confirm the returned deployment belongs to project `prj_2CRnpPDWhD11h4qCPxVZKECqkoZX`, team `team_Gf1pBKdYCU3m7ej4ZZYJJQTj`, is READY, has no Production/custom-domain alias change, and keeps Vercel Authentication enabled. Do not use CLI `--verify` or `vercel curl`; they can create protection-bypass secrets.
2. Activate the existing pinned operator session through the legitimate browser/loopback flow. Generate a random challenge locally and read the new authority route from the authenticated Preview browser, retaining only its sanitized JSON and deployment ID.
3. In the existing credential-loaded local terminal, collect a separate snapshot using the real shared reader:

```zsh
node --env-file=.env.local scripts/run-with-preview-acquisition-ledger.mjs -- node --env-file=.env.local scripts/read-nba-acquisition-authority.mjs
```

The local reader permits only HGET/TIME Lua on the verified Redis origin. It prints no credentials, does not call the sportsbook, and does not change counters or provider binding. Local and hosted snapshots must match the fields listed above. Stored balances can be stale/unbound initially; do not force `accountingReady` to true.

4. With explicit free-preparation approval, select one eligible game in the website and use Review exact cost. This performs authorized zero-credit discovery and strict preparation. Then independently reread both authority views: stored/runtime credential identity must match, fresh balances must be current, pending counters zero, and actual endpoint/account/script identities must agree. Verify the untouched event has no claim across retained history and live shared scope checks.
5. Real isolated Redis tests prove cross-client atomic reservation/settlement and duplicate fencing. Runtime snapshots prove code/configuration identity, not production contention. Do not write dummy reservations or synthetic credits into the real account. The first separately approved bounded run must provide actual settlement and no-duplicate evidence. If a separate live contention probe is required, request approval for its exact keys and accounting impact first.

## Consolidated Deployment Candidate

- Sealed source: `/private/tmp/deepside-private-preview-xkXi8U/source`.
- Manifest: `/private/tmp/deepside-private-preview-xkXi8U/manifest.json`.
- Source manifest SHA-256: `9546293224fece67c9b0872734536cb9338ff3034a46c1012d97e45c62d52e77`.
- 710 source files. Current Vercel dry-run inputs were copied byte-for-byte before documented staging-only overlays.
- Exact-source production webpack build: PASS. Isolated typecheck: PASS. Both ran with external network disabled and no live secrets.
- All cron entries are removed in staging only. Six automatic/general paid-collection flags are compiled false. The manual route still requires its separate explicit flag, authenticated operator session and exact paid grant. It cannot inherit automatic/full-slate authorization.
- No environment files, private receipts, historical datasets or credentials are included. The only report asset is the reviewed, unapproved runtime acceptance-policy JSON required by static imports. The source copy retains normal runtime safeguards; no paid-authorization bypass was overlaid.

Only this sealed candidate is proposed. Do not deploy older intermediate directories or silently replace it after approval. Rehash source immediately before any approved upload. `.next` is a local validation output and excluded from source deployment; Vercel builds the same sealed source using `next build --webpack`.

## Requested Approval: Deployment And Free Preparation Only

Approve one protected Preview deployment of the sealed candidate, together with these **Preview-only** settings:

- Preserve existing Redis, private Blob, Odds API and operator credentials. Do not rotate or copy Production credentials.
- Add two independently generated server-only signing secrets, `V1_DISCOVERY_OPERATOR_SECRET` and `V1_DISCOVERY_EVIDENCE_SECRET`, stored privately for Preview. These are new discovery signing secrets, not provider tokens or a rotation. They are absent today; do not derive replacements implicitly or expose their values.
- Carry forward pinned operator session configuration: `NBA_OPERATOR_SESSIONS_ENABLED=true`, user ID `F8cWoMql0tqKB80Bpx4ua5Aa`, username `lisandroo777`.
- Set `NBA_MANUAL_SINGLE_GAME_RESEARCH=true` to expose preparation and the separately signed manual path. This flag alone cannot authorize paid acquisition.
- Preserve the existing staged shared endpoint fingerprint and exact fixed ledger namespace; no Redis endpoint, ACL, token, or Production setting change.
- Permit the website's explicit zero-credit preparation, including private discovery archive writes and conservative provider-identity/balance observation, for one selected eligible event. No paid odds grant or paid request is included.

This approval does **not** authorize a paid run, scheduled collection, Production change, protection bypass, new service, alternate-line purchase, or broader slate acquisition. If setting new Preview signing secrets is not approved, deploy authority/recovery checks with manual acquisition disabled and report that precise limit.

## Separate One-Game Paid Approval

After deployed runtime identity and free preflight pass, present a fresh exact scope with ESPN game ID, provider event ID, date/tipoff/cutoff, plan hash, markets, current balance/allowance and expiry. Do not reuse expired November plans or approve an unspecified future event.

- One upcoming unrelated NBA event.
- Exactly `player_points`, `player_rebounds`, `player_assists`, regions `us,us2`, American prices.
- One paid request, six estimated/reserved credits, zero retries; expected charge is not a guaranteed provider billing ceiling. Any overcharge or unknown response remains conservatively charged and stops the run.
- Existing terminal signs only after the user approves that exact scope. The website sends the single request, preserves raw receipt/public evidence and publishes only supported research candidates.
- Check player/team/game identity, quote timestamps, all research evidence/missingness, no unsupported probability/value/tiers, private raw receipt readback, settled account/reservation proof, full presentation, saved reload/recovery, expiry and no additional provider request.
- Reconcile the original run ID after any partial failure. Publication-only recovery may be retried; acquisition must not be retried with another run/event identity.
- Retain exact original predictions and evidence for the existing statistical outcome processor after the game is final. Its push/correction/idempotency/tamper tests pass. Statistical grades are not sportsbook settlement. Automatic hosted grading has not been activated, nor has any future real result been graded.

## Broader Slate After A Successful Pilot

Prepare, but do not execute or approve by implication, a second bounded test of up to three eligible games using the same three markets: up to three requests and 18 estimated credits, zero retries, individually event-bound scopes, one shared authority and serialized/limited dispatch. Reuse valid exact cached contracts instead of purchasing duplicates; recost the scope if fewer requests are needed. Any expansion beyond this needs a new exact proposal.

Evaluate every returned contract and excluded player, not a forced top-N bet list. Report best supported probability, positive supported EV, LOW THRESHOLD research, evidence coverage and missing scheme/availability/role context per player. Retain the full research universe and exclusion reasons, preserve correlated game/player clusters, freeze the original outputs before outcomes, and evaluate projection error, Brier/log loss/calibration and push-aware statistical outcomes against baselines without promoting exploratory metrics to validation. Zero qualifying picks is an acceptable result.

## Final Local Verification

- Consolidated backend: **542 tests passed across 31 files**.
- Adjacent reservation/discovery/paid-safety checks: **55 tests passed across 6 files**, including real isolated discovery Redis with explicit executable paths; no skips in that final run.
- Reconciliation plus prospective/statistical grading and append-only correction: **22 Node tests passed**.
- Combined desktop/mobile browser suite: **4 cases passed across 3 files**. Manual sequence uses clearly synthetic API/broker fixtures; retained sportsbook replay uses real historical rows. All external browser requests are blocked/intercepted. No browser fixture is live provider evidence.
- TypeScript, patch whitespace, exact-source isolated build and isolated release typecheck: PASS. Desktop/mobile screenshots inspected; no horizontal overflow or page runtime errors in the browser checks.

No live Redis/Blob writes, new credentials, paid provider requests, deployment, Production changes or recurring activation were performed in preparing this candidate. Local isolated test databases and private staging files were written for validation only. Independent deployed verification remains pending the explicit approval above; it cannot truthfully be marked complete before that deployment.