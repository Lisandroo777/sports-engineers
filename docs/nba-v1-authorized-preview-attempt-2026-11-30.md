# Authorized Preview Attempt: November 30

## Authorized Replacement: Ready

### Authenticated Browser Check: 15:48 UTC

The user successfully authenticated the shared browser and the deployed DeepSide page rendered. One explicitly synthetic, no-spend publication command was submitted through the original chat form. `/api/ai/chat` returned HTTP 403 with `Operator authorization is required to publish an NBA run.`

Root cause: the original browser form sends only `content-type: application/json`, while `savedResearchOperatorAuthorized` requires a Bearer credential for production publication commands. Vercel Authentication is a separate perimeter and does not satisfy this application gate. No operator-session mechanism is connected to that page. This is a deployed application-auth integration gap, not missing sportsbook odds or failed Vercel sign-in.

Finder, Blob, Redis, durable publication and saved rankings were not reached by this request, and are not claimed verified. No paid sportsbook request, acquisition scheduler, bypass, secret change or further deployment was made. Existing WAS–CHA acquisition authorization remains unused under the original scope and window. Repairing browser operator authorization requires a secure scoped server-issued session/capability rather than placing the operator secret in frontend code; deploying that repair is prohibited by the current no-additional-deployments instruction and requires intervention.

The user separately approved one replacement deployment. It was created from the sanitized staging source and reached READY:

- Deployment: `dpl_AKdS1Tp2nDNxhoKgjkSmD6kpsrsL`.
- Private URL: https://deepsidee-igb7nyj87-deepside.vercel.app/ai?sport=nba&date=2026-11-30
- Build completed November 30 at approximately `15:34:06Z`, with compilation, TypeScript, all 37 static pages and output deployment successful.
- Vercel Authentication remains `deploymentType: all`.
- Anonymous website: HTTP 302 to authentication. Anonymous rankings and chat API requests: HTTP 401.
- The CLI's `vercel curl` unexpectedly created an automation protection-bypass secret. It was not used for browser access. The newly created entry was revoked through the dedicated protection-bypass API; readback confirmed zero bypass entries and Authentication still enabled for all deployments. Do not run that CLI command again without explicit permission for its project-wide side effect.
- The integrated browser is at Vercel login and requires the user to sign in directly. Authenticated hosted Finder/Blob/Redis/publication/session/rankings and browser proof are not yet verified.
- Live acquisition remains unused and unarmed. Its existing authorization is retained, not re-requested; execution still requires all original prerequisites and the 18:00–23:43 UTC window.

The earlier failed attempt and its local repair are retained below as history; replacement-deployment approval is no longer pending.

## Authorization

User authorized one private Preview deployment and, only after it is verified, one WAS at CHA acquisition: ESPN `401910061`, provider `162f2ba4faa79fcb40684730850ad756`, date `2026-11-30`, markets `player_points`, `player_rebounds`, `player_assists`, regions `us,us2`, maximum application reservation 6 credits, one request, zero retries. Window: `2026-11-30T18:00:00Z` through `2026-11-30T23:43:00Z`, or earlier refreshed-evidence expiration. No production changes, subscriptions or recurring paid collection authorized.

## Deployment Outcome

- Exactly one deployment was created: `dpl_FLviByxhLaSt5GNEU2TUaPSLyEWQ`.
- URL: https://deepsidee-m4rs4pgf8-deepside.vercel.app
- Dashboard: https://vercel.com/deepside/deepsidee/FLviByxhLaSt5GNEU2TUaPSLyEWQ
- State: ERROR. This is not a working website URL.
- A preceding request was rejected for an unsupported metadata property and created no deployment, confirmed by a deployment-list read before resubmission.
- Vercel Authentication is configured for all deployments. Anonymous `/ai` request returned HTTP 302 to authentication.
- Runtime/build overrides kept automatic/full-slate/recurring paid collection disabled. No project environment values or production secrets were changed.
- Build failed because the optional historical execution endpoint statically imported `data/nba/verified-execution.json`, which the existing upload exclusions omit.

## Local Repair and Validation

The optional endpoint now reads and validates the historical file server-side and returns 503 when it is missing or invalid. No private research file was uploaded to solve the dependency.

The upload audit initially found 4.6 GB of source-adjacent reports. Reports, local caches, credential files, audit datasets and offline fixture tests are excluded. The repository still requires one non-research draft acceptance-policy JSON for two source modules; an explicit staging copy adds only that inspected policy file, not any other report.

Replacement source staging directory: `/private/tmp/deepside-preview-replacement-20261130`. This exact sanitized staging copy passed Next's production compilation, TypeScript and static generation. It has not been deployed. Do not deploy the raw workspace without repeating the source allowlist check.

Checks:

- The two legacy approval failures were stale test fixtures missing `marketIds` and exception-class mock exports. Repaired tests plus authorization/spending suites: 86 passed. No authorization bypass found by those checks.
- Hosted synthetic proof wiring, actual Finder-to-session integration and rankings checks: 74 passed.
- Historical optional-file behavior: 3 passed.
- Final authorization, historical repair and connected Finder regressions: 18 passed.
- Built client scan: 35 artifacts checked for three locally available secret values; zero matches. This is not a complete hosted privacy verification.
- No authenticated hosted Finder/publication/session/rankings proof is claimed, because the deployment failed before serving application code.

## Stop State

No live odds acquisition was attempted, no paid credits consumed by this work, no retries, and no acquisition scheduler armed. The live authorization remains unused. A failed Preview does not satisfy the user's prerequisite for live acquisition.

One replacement private Preview deployment needs separate approval because the single authorized deployment has been consumed. After approval, verify authenticated hosted delivery and anonymous API denial. Before any acquisition, refresh exact identities, rosters, official injuries, individual histories and matchup evidence; verify the authoritative shared account budget and duplicate/uncertain-charge state. Preview Redis namespace isolation must not be mistaken for verification of shared pending spend outside that namespace. If any gate fails, stop rather than dispatch.