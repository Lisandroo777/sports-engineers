# Local Official NBA Injury Audit

One-shot, read-only collection. No production archive, snapshot publication, Odds API,
OpenAI, environment loader, credentials, timers, deployment or application route is used.
`storageWrites: 0` means zero production/durable intelligence storage writes; local
audit files and rate-policy reservations are explicitly separate writes.

## Run The Current Blocked Audit

```sh
node scripts/collect-nba-injuries-local.mjs scripts/nba-injury-local.unapproved.json
```

The saved plan identifies games 401909907 (Oklahoma City at Cleveland) and 401909908
(Detroit at Charlotte), November 2 Eastern. The example is deliberately unapproved:
no guessed index, PDF filename, permission, robots consent, or player/team ID is supplied.
It records exact unresolved evidence without attempting requests. A schedule plan is
not a dated roster and an odds-provider start is not the scheduled start.

## Authorized Collection

Supply `evidenceFile` instead of `schedulePlanFile`. The JSON contains `targets`
(exactly two distinct November 2 Eastern `TargetEvent` records), `teams`
(`teamId`, reviewed exact report `names`), and `identities` (`IdentityEntry` records
with dated validity intervals). Preserve the saved schedule/team and dated identity
source references in this file: its complete bytes are hashed into the receipt.
Missing/ambiguous identities withhold affected-team claims; roster membership or
absence from a report never means AVAILABLE.

The config contains explicit `indexUrls`, `pdfUrls`, and existing `AccessGrant`
records for `nba-official-injuries`. An operator must actually review permitted
local retention/use, both hosts' applicable robots rules, and rate policy; record
review evidence in the grant notes and supply current checked/expiry timestamps.
There is no enabled default grant. Fixture grants are not real authorization.
Expired, future-dated, absent, or denied grants cause zero source requests.

Use a reliably discovered official index URL, never a constructed season slug.
First run with an empty PDF list to inspect discovered links in the local receipt.
Then explicitly select at most two of those links and rerun after the two-minute
per-URL interval. The index is fetched again: a selected PDF must still be linked
in that run. No guessed polling or recursive crawling. At most two indexes and two
PDFs; sequential GET only, exact official HTTPS allowlist, no redirects, existing
content/size/time bounds. Local reservations/backoff persist across CLI invocations.
429/503 honors bounded Retry-After with no retry. A crash leaves a fail-closed lock;
an operator must establish that no collector is running before removing that lock.

Artifacts and receipts are private immutable files beneath `.local-nba-injury-audit/`.
No output/store path option exists. Receipts retain content SHA-256, fetched time,
PDF publication time, HTTP Last-Modified (not treated as publication), discovered
links, permission failures and game-specific verified claims/unresolved reasons.
HTML index publication remains unknown. Retrieval is not verification. Evidence
first seen after tipoff is AFTER_CUTOFF, not reconstructed historical knowledge.
`NOT YET SUBMITTED` remains a team gap. Every result has `clearance: false`.

## Tests

```sh
node scripts/verify-nba-injury-local.mjs
```

This runs the focused suite, lint, typecheck and a real blocked audit with assertions
for both saved game IDs and zero network/production/paid writes. Individual checks:

```sh
npx vitest run scripts/nba-injury-local.test.ts lib/nba/intelligence/refresh.test.ts lib/nba/intelligence/adapters/officialInjuries.test.ts
npx eslint scripts/nba-injury-local.ts scripts/nba-injury-local.cli.ts scripts/nba-injury-local.test.ts scripts/collect-nba-injuries-local.mjs
npx tsc --noEmit
```

Tests use injected fixture responses, not live permissions or paid services.