# NBA Manual Acquisition: Consolidated Preview Plan

## Current State

No deployment or hosted configuration change is included in this work. The currently running Preview deployment predates the new manual route, UI and synthetic diagnostic hooks. `NBA_MANUAL_SINGLE_GAME_RESEARCH` is intentionally absent/off until separately approved. Full-slate, automatic and recurring odds refresh remain disabled.

The authorized synthetic hosted attempt used run ID `bf825b1d-41dd-4d0a-9ebe-e25fe2dd1b43`. The `/api/ai/chat` request reached Preview and returned HTTP 500 in 1.83 seconds. Its sanitized runtime log recorded stage `nba-v1-bundle`, category `UNKNOWN`; health recorded a failed request, zero games, zero results and zero picks. The response had no research-session ID or publication reference. Browser request monitoring observed zero browser-initiated Odds API requests; that does not independently observe server-side traffic. The synthetic fixture is designed not to request provider odds. This is a failed attempt, not a successful synthetic publication.

The hosted error diagnostic is currently insufficient to identify the fixture substage. Safe stage/error-class logging is now added around synthetic schedule, roster, player-history, evidence-write, bundle and publication boundaries. It records only stage and allowlisted exception classes and codes; it excludes exception messages, URLs, payloads, player/candidate data, credentials and provider responses. It is not deployed. The synthetic run `8b47d1e2-c24f-4d55-94c9-6d3b4fe972a1` from the earlier session remains a separate failed attempt; neither run has a recoverable published research session.

## Implemented Locally

- Added `POST /api/nba/research/manual-run`, independent of the existing full-slate route. It is Preview-only and default-off, requires the existing pinned NBA research-only operator session, and accepts only one game, one to three priority markets, a unique run UUID, exact date and exact plan token.
- The route requires a short-lived terminal-signed grant bound to the exact plan, event, selected and refresh markets, `us,us2`, maximum credits and one request. It rechecks the grant against the strict preflight result inside `createV1HostedAcquisition` before reservation and dispatch.
- The existing V1 pipeline retains zero-credit discovery proof, strict ESPN/provider event matching, reservation, immutable one-use claim, receipt capture, authoritative cost settlement, no retries and fail-closed publication. The manual path does not turn on `NBA_FULL_SLATE_PAID_RESEARCH`.
- Manual runs claim the run ID, grant nonce and event in Redis before discovery. These claims are deliberately permanent and block subsequent attempts for that event, even with a different market set. Uncertain outcomes must be reconciled; there is not yet a safe self-service claim or reservation release mechanism.
- An over-budget provider charge is recorded in the ledger, but the receipt remains CAPTURED rather than SETTLED and cannot be published through the normal website publication path.
- Added a separate settled-run publication-only action for recovery. It accepts a prior run ID and date; it cannot dispatch another quote request. The route saves the verified publication as a research session and returns the session/reference.
- Added a Preview-only UI section in the original NBA finder. It shows a one-game selector, three supported priority markets, exact planned credits/request count, a required current provider balance and daily allowance, then asks the existing loopback broker for terminal confirmation. It persists an unresolved run ID before dispatch, blocks another attempt and does not auto-retry. After success it reads the saved rankings and labels them research-only with zero validated recommendations.
- Synthetic failures now have stage/error-class telemetry suitable for diagnosing a future explicitly authorized synthetic attempt.

## Local Verification

- Manual route authorization/publication tests plus discovery, operator grant/session, plan, rankings and actual Finder/archive synthetic integration: 148 tests passed across 7 files.
- Isolated real-Redis V1 acquisition and spend-ledger suite with synthetic transport: 12 tests passed. It covers one-use dispatch, reservations, uncertain capture/settlement and no retry.
- `npx tsc --noEmit`: passed.
- Local Next.js production build: passed with paid provider credentials cleared and acquisition flags disabled. The new route was included in the output; this is not a hosted deployment.
- Focused ESLint: no errors; six existing unused-code warnings remain in `app/ai/page.tsx`.
- The broader broker suite has one failing pre-existing expectation: it expects a fourth supported market to be rejected, while the shared broker accepts that scope. The manual route independently permits only the three priority markets. Do not treat this suite as fully passing.
- No live provider odds call, deployment, hosted secret change, subscription or recurring job was made.

## Remaining Blockers

The full manual user-interface-to-broker-to-Redis-to-Finder workflow has not yet been proven end to end. The UI can retain an unresolved ID but has no self-service reconciliation or claim-release workflow. Server claims do not establish whether other independently namespaced systems already attempted the same event. V1 zero-credit discovery does not refresh the shared provider-balance observation, so a stale ledger correctly blocks reservation until the balance is independently verified. Publication recovery can create another saved session for the same run and the UI has not yet been verified to expire already rendered rankings when source quotes expire. Resolve and test these points before enabling paid manual acquisition. The missing synthetic fixture substage must be diagnosed on a future explicitly approved deployment and synthetic attempt; the current 500 cannot be retroactively instrumented.

## Single Consolidated Preview Release

After the remaining blockers are resolved, create one sanitized build only after a separate deployment approval. Review the final source allowlist and built client output; do not upload `reports/`, local caches, historical/private datasets, credentials or test fixtures. The existing private Preview Blob store, Preview Redis namespace, project identity and Vercel Authentication (`deploymentType: all`) remain the target. Do not use `vercel curl` because its CLI behavior previously created a project-wide protection-bypass entry.

Before a future build, verify server-side Preview configuration without printing values: private Blob read/write, durable namespaced Redis, saved-session signing, pinned operator identity/session settings, operator grant secret, V1 discovery operator/evidence secrets, and the Odds API key only if the user separately confirms the bounded manual acquisition should be enabled. Keep all credentials Preview-only; do not change Production.

Required policy for the consolidated release:

| Setting | Preview release value | Purpose |
| --- | --- | --- |
| `NBA_MANUAL_SINGLE_GAME_RESEARCH` | `true` only with explicit enablement approval; otherwise unset/`false` | Enables the separately gated manual one-game workflow |
| `NBA_FULL_SLATE_PAID_RESEARCH` | `false` | Keeps existing full-slate paid path disabled |
| `ODDS_AUTO_REFRESH` | `false` | Keeps automatic odds refresh off |
| `NBA_ODDS_AUTO_REFRESH` | `false` | Keeps automatic NBA refresh off |
| `ODDS_ALLOW_PAID_REFRESH` | `false` outside a signed one-run dispatch context | Prevents general paid refresh |
| `NBA_PROSPECTIVE_COLLECTION_ENABLED` | `false` | Prevents recurring collection |
| `NBA_V1_HOSTED_SYNTHETIC_PROOF` | Keep current Preview-only policy; synthetic quotes remain explicitly marked | No paid authority; deployment diagnostic only |

The manual path is a one-request acquisition by explicit operator action, not an always-on service. Before a live attempt, require a fresh exact plan, strict current schedule/roster/injury/history evidence, one matching event, a current authoritative shared balance and zero unresolved claims/uncertain charges. Confirm the user's separate scope remains unexpired. Any mismatch, stale balance, unknown charge, expired grant or failed response blocks dispatch; never retry with a new run ID.

After the one approved deployment reaches Ready, verify the deployed build identity, Vercel Authentication and anonymous API denial, operator-session activation/revocation, synthetic diagnostic path, exact manual plan, terminal-signed one-game grant, no second dispatch, private Blob readback, Redis publication and saved rankings. Do not make a paid odds request during deployment verification. Live acquisition remains a separate explicit action under its original exact scope and expiry.

## Approval Boundary

This document is a release plan, not deployment approval and not approval to set `NBA_MANUAL_SINGLE_GAME_RESEARCH=true`. No hosted variables have been modified by these local changes. Keep the current Preview unchanged until the user reviews and approves one consolidated Preview release. Production configuration remains untouched.