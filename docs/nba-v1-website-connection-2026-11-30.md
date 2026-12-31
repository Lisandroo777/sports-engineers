# NBA V1 Website Connection

## Implemented Path

The original `/api/ai/chat` runner recognizes `NBA V1 RUN <run UUID> player points research <date>`.
Run publication requires the existing operator authorization at the route boundary. A run UUID alone is not authorization.

The production adapter resolves a SETTLED server-owned run reference, reads the exact plan and original receipt from private Vercel Blob, then calls the existing strict single-game Finder bundle. The existing streaming coordinator archives source bodies and Finder output before the Redis-backed durable publisher makes the run visible. Registered publication interrupted before visibility can resume from the same manifest without recapture.

The saved website session holds the run UUID, manifest hash, Finder artifact hash, game/provider identities and normalized research filter. Normal saved-session follow-ups re-read the publication instead of running Finder again. Rankings reconstruct candidates and source-backed matchup proofs from the verified archive and reapply the saved filter. They do not trust a mutable session candidate pool beside an otherwise valid publication reference.

All V1 results remain UNVALIDATED / RESEARCH ONLY. Unsupported availability, role, probability replay or EV stays blocked. The connection does not authorize recommendations or relax any model gate.

## Browser Verification

`scripts/verify-nba-v1-website.browser.mjs` submits the original chat form in Chrome without intercepting chat or rankings responses.

- Synthetic current-publication: 4 actual Finder candidates, 4 saved rankings, 0 validated recommendations.
- Synthetic quote and event identity are explicitly labeled. Public ESPN schedule, roster, profile, history and context are captured through the strict preparer.
- Local synthetic storage uses immutable archive objects plus a dedicated Unix-socket Redis with AOF and `appendfsync always`. It is not the remote Vercel Blob deployment.
- After restarting both Next and Redis, session `07591a03-c7af-4ae0-84b1-ef197da3ddcf` returned the same 4 rankings without rerunning Finder, inside its original freshness window.
- Historical: all nine genuine November 29 retained envelopes passed pinned hash validation. They yielded 5,557 recorded points quotes; the browser displayed the first 20 as EXPIRED, with no reconstructed predictions, probabilities or EV.
- Desktop and mobile overflow checks passed. Screenshots and the latest run IDs are under `.cache/nba-v1-website-browser/`.

The synthetic preview is gated by non-production NODE_ENV, `NBA_V1_SYNTHETIC_PREVIEW=true` and a dedicated local Redis socket. All odds credentials and paid/automatic refresh flags are cleared in its launch environment. The production adapter remains the private Blob/Redis implementation; it has not been deployed this turn.

Final verification: 237 focused tests passed, including the actual Finder-to-chat/session/rankings integration, filter preservation, wrong-team rejection, registered-publication recovery and isolated-Redis acquisition with synthetic dispatch. The new production UUID-only authorization regression also passed. TypeScript, focused lint and diff checks passed. The broader legacy chat cache-only test file still has two malformed approval fixtures that receive HTTP 400 before their expected mocked 409/503 errors; those unrelated fixtures were not changed.

## Proposed Controlled Acquisition

Public discovery and research observations are retained in `reports/nba-v2/zero-credit-scope-2026-11-30-0852Z.json`. Discovery used the provider's events endpoint and reported `x-requests-last=0`; no odds request was made.

| Field | Exact Proposed Scope |
| --- | --- |
| Game | Washington Wizards at Charlotte Hornets |
| ESPN game | `401910061` |
| Provider event | `162f2ba4faa79fcb40684730850ad756` |
| Schedule start | December 1 00:00 UTC / November 30 19:00 EST |
| Provider start | December 1 00:10 UTC / November 30 19:10 EST |
| Markets | `player_points`, `player_rebounds`, `player_assists` |
| Regions | `us,us2` |
| Request count | Exactly one event-odds request; zero retries |
| Expected charge / application reservation | 6 credits |
| Earliest public-evidence window | November 30 18:00 UTC / 13:00 EST |
| Approval/scope expiration | November 30 23:43 UTC / 18:43 EST |
| Absolute pregame cutoff | December 1 00:00 UTC / November 30 19:00 EST |

Both ESPN rosters returned 18 athletes (Washington team 27; Charlotte team 30). The latest report observed was the NBA November 30 03:45 EST injury PDF. It listed OUT: Washington's Reece Beekman, Justin Champagnie, Felix Okpara, Tristan Vukcevic and Jamir Watkins; Charlotte's Michael Ajayi, Kylan Boswell, PJ Hall, Kon Knueppel and Dennis Schroder. Unlisted players are not assumed available. These public observations are not a dispatch-grade strict token, and that report becomes stale before the 13:00 EST window. Refresh discovery, schedule, both rosters, injury report and exact-player histories before authorization/dispatch.

Enforceable application safeguards: signed exact event/market/region plan, immutable plan/receipt binding, one-use dispatch claim, shared credit reservation, no automatic retries, duplicate/uncertain-charge rejection, source/tipoff cutoff checks, authoritative receipt cost settlement, and fail-closed archive/publication readback. A 6-credit reservation is not a provider-enforced billing cap; an unexpected provider charge can be detected and block further dispatch but cannot be undone.

If approved and all fresh preflight gates pass, the settled receipt's run UUID is processed by the connected website path above. Captured research is shown only after verified publication. Missing model or source evidence remains an explicit diagnostic, never an invented probability or recommendation.

## Approval Pending

Request separate approval for a private Preview deployment using the existing preview-only Blob store and isolated Redis namespace, and for the exact one-request acquisition above after the evidence window opens. Keep paid/automatic refresh disabled outside the signed one-run dispatch. No production deployment, production secret changes, subscriptions, recurring jobs, broader markets or additional games are included. A fresh canonical plan and hashes must be produced from current public evidence before the one-run grant is issued; event identity, markets, region, request count and 6-credit application ceiling may not expand.