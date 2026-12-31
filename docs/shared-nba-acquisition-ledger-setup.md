# Shared NBA Acquisition Ledger Setup

This procedure uses the existing `Deepside-cache` Upstash resource. It does not create a service, change Production variables, deploy, or make sportsbook requests. Do not send Redis URLs/tokens, API keys, signed grants, or raw response payloads through chat.

## Diagnose Existing Loaded Credentials First

If the dedicated URL/token are already exported in your current terminal, do not repeat Keychain setup. Run `node --env-file=.env.local scripts/verify-preview-ledger-access.mjs` there. It uses the wrapper's exact endpoint and token-format checks, then tests only PING and a scoped SCAN, without printing credentials, raw errors, or keys. Continue to inventory only if it returns `VERIFIED`.

`PREVIEW_REDIS_AUTHORITY_NOT_CONFIGURED` is a local configuration rejection, not a Redis authentication response. HTTP 401 from PING is a separate server rejection; a matching endpoint fingerprint does not prove a valid token. Upstash's built-in read-only token also restricts SCAN, so PING success alone is insufficient for this inventory. An existing authorized standard REST token or suitably scoped existing ACL token may be used for strictly read-only inventory commands; do not substitute a Redis protocol password, rotate tokens, or change ACLs. See [the December 2 diagnosis](../reports/nba-redis-authentication-diagnosis-2026-12-02.md) for verified integration metadata and remaining access limits.

## Purchased Research Recovery

For fixed read-only purchased-research recovery, use the existing Redis Keychain items and either an already-loaded `BLOB_READ_WRITE_TOKEN` or a generic-password Keychain item named `deepside-preview-blob-token` containing the existing Preview Blob token. In Keychain Access, use your macOS account name for the Account field. Do not generate or rotate a token. Then run:

```zsh
node scripts/run-nba-purchased-keychain-readonly.mjs
```

The launcher reads only the named Keychain items, checks the pinned Preview endpoint, and runs only the fixed recovery script with a minimal environment. It does not fall back to another Redis connection. An explicitly loaded Blob token takes precedence over the Keychain item; environment files are not loaded. Recovery reads Redis and Blob and writes verified artifacts only to a private local temporary directory; it does not write hosted data.

A blocked or malformed-credential result does not identify whether an item is missing, inaccessible, malformed, or mismatched; the precise cause may be unknown. No credentials or raw subprocess errors are printed. Endpoint matching alone does not establish that the existing token is authorized.

## 1. Confirm the existing Upstash database

1. Open Vercel and select team `deepside`.
2. Open project `deepsidee` (`prj_2CRnpPDWhD11h4qCPxVZKECqkoZX`).
3. Open **Storage** or **Integrations** and select the connected `Deepside-cache` resource (`store_o5V0oPgOo9RzpES4`). Confirm it is the existing Upstash for Redis resource connected to Preview and Production. Do not create another resource or change Production connections.
4. Open the resource dashboard using its **Manage** link. Sign in to the existing Upstash account if prompted. Confirm the database ID matches the resource shown by the integration. The expected existing Upstash database ID is `b6c3aa32-03e8-4b5c-be71-b08ca3de1ebb`; if the dashboard shows a different ID, stop and ask the storage owner to reconcile ownership before proceeding.
5. In Upstash, open the database’s **Details** page and locate its REST URL and REST token. Copy them only into the local macOS Keychain entries below. Do not place them in chat, shell command literals, `.env.local`, a repository file, a screenshot, or a terminal transcript.

The verified Preview runtime endpoint hash is `4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b`. Confirm the URL copied from Upstash produces this fingerprint. If it does not, stop; the integration resource may have changed or the wrong database was opened.

If you cannot access the database dashboard with your existing account, ask the Vercel/Upstash resource owner to grant read access or perform the requested read-only inventory privately. Do not create a new token or alter ACLs as part of this procedure.

## 2. Store the existing Preview connection in macOS Keychain

Open **Keychain Access** → select the `login` keychain → **File** → **New Password Item**. Create these two generic-password items; use your macOS account name in the Account field:

- Item Name/service: `deepside-preview-ledger-url`; Password: the existing Deepside-cache REST URL.
- Item Name/service: `deepside-preview-ledger-token`; Password: the existing Deepside-cache REST token.

Do not create a new Upstash token. The item names are local labels only. The credential values remain in Keychain.

In a new VS Code terminal, retrieve them into the process environment without printing them:

```zsh
export DEEPSIDE_SHARED_ACQUISITION_REDIS_URL="$(security find-generic-password -a "$USER" -s deepside-preview-ledger-url -w)"
export DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN="$(security find-generic-password -a "$USER" -s deepside-preview-ledger-token -w)"
```

Keep this terminal open for the inventory command. Avoid `echo`, `env`, `printenv`, shell tracing (`set -x`), or commands that display the environment. The local application Redis values in `.env.local` are not modified; the shared acquisition connection uses separate `DEEPSIDE_SHARED_ACQUISITION_REDIS_*` variables.

The outer Vercel environment configuration is already staged **for Preview only**:

- `DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256=4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b`
- `DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE=deepside:odds:auto:v2:`

These are non-secret identity assertions. They do not redirect Preview application data: its existing `DEEPSIDE_PREVIEW_STORAGE_NAMESPACE=deepside-nba-research-v1` remains in place. The code changes and Preview bindings only take effect in a later Preview deployment; no deployment has been run. Production variables were not changed.

## 3. Run automated read-only reconciliation

The inventory compares local app Redis with the existing Preview Redis, scans the known acquisition families, verifies local hash-chained ledgers and receipt file hashes, correlates event claims, and reports unresolved entries. It issues only Redis `SCAN`, `TYPE`, `PTTL`, `GET`, and `HGETALL`; it performs no writes and does not call either sportsbook provider.

Write the sanitized inventory to a private temporary path, not the repository:

```zsh
node --env-file=.env.local scripts/run-with-preview-acquisition-ledger.mjs -- node --env-file=.env.local scripts/nba-read-only-acquisition-inventory.mjs --compare-preview > /private/tmp/deepside-nba-acquisition-inventory.json
```

The launcher refuses to start unless the Keychain-sourced endpoint matches the verified Preview origin fingerprint `4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b`. It then sets the non-secret identity bindings for the child process. The inventory scans four views: existing local app Redis, the local process’s dedicated shared ledger, the same Preview endpoint’s unprefixed shared ledger, and Preview’s historical `preview:deepside-nba-research-v1:` data. The fixed shared ledger key family is `deepside:odds:auto:v2:`; ordinary Preview keys remain prefixed. The generated `reconciliationStatus` remains `UNRESOLVED` while provider billing audit coverage is absent or legacy claims remain unmatched; it never changes counters or claims.

Summarize the result locally without dumping full records:

```zsh
node -e 'const fs=require("node:fs");const x=JSON.parse(fs.readFileSync("/private/tmp/deepside-nba-acquisition-inventory.json","utf8"));console.log(JSON.stringify({status:x.status,stores:x.stores.map(s=>({role:s.role,endpointSHA256:s.endpointSHA256,namespace:s.namespace,eventClaims:s.scannedPatterns["deepside:odds:auto:v2:local-event:*"].count,account:s.account?.fields})),comparison:x.comparison,localLedgers:x.localLedgerVerification.ledgers.map(l=>({date:l.slateDate,chainValid:l.chainValid,events:l.events?.length,receiptFilesMatch:l.events?.every(e=>e.receiptFileMatches),expected:l.expectedCredits,actual:l.events?.reduce((n,e)=>n+(e.actualCredits??0),0)})),filesystemClaimsWithoutLedger:x.localLedgerVerification.filesystemClaimsWithoutLedger.map(e=>({eventId:e.eventId,claimedAt:e.claimedAt}))}));'
```

Expected identity check before considering authority shared: local app store may remain on its current independent endpoint; the dedicated Preview ledger endpoint must equal the Preview runtime endpoint fingerprint, and Preview’s actual app-data namespace must remain `preview:deepside-nba-research-v1:`. The inventory output’s `sameEndpoint` compares its two stores; local app storage is intentionally separate, so `false` is expected there. The shared acquisition connection is checked by the launcher against the Preview runtime fingerprint. A `COMPLETE` scan is not an atomic snapshot and does not establish provider billing authenticity.

Do not merge balances, change endpoints, delete keys, release claims, or clear unknown amounts. Existing local and Preview account/day/month histories must be reconciled against provider billing records first. Save the original output file intact; report only its path and sanitized summary.

## 4. Obtain The Odds API account history

1. Open the official account dashboard: [dash.the-odds-api.com](https://dash.the-odds-api.com/).
2. Sign in using the existing account owner’s credentials directly in the browser. Do not share the API key.
3. Open the account **Usage** or **Billing/Usage** view and select the available history covering at least 2026-11-01 through 2026-12-01 UTC. Preserve the account timezone shown by the dashboard.
4. Export or request the provider’s request-level history for the relevant API key/account. Ask support through the dashboard if the UI only provides aggregate totals. Request timestamp, endpoint class/path, sport, event ID when retained, markets, regions, quota charge, and response/HTTP status. Include local acquisition dates Nov. 23–29 and Preview activity through Dec. 1. Do not send the API key in chat or include it in the local report.
5. Reconcile provider request counts and charges with local day/month hashes, local verified receipt hashes, Preview ledger families, Preview Blob references, and the four local filesystem-only claims. If provider history does not identify events or gaps remain, leave those claims `UNRESOLVED`; do not infer a zero charge.

The official V4 API documentation says usage responses include `x-requests-used`, `x-requests-remaining`, and `x-requests-last`; ordinary `/events` is quota-free, while odds usage is market × region based. Those response headers and current balance are not a substitute for account-level historical billing history. Historical odds endpoints themselves are paid and must not be used for reconciliation without separate approval.

## 5. Verify, then continue

After the operator supplies the sanitized Preview inventory summary and provider-history coverage (or privately confirms the evidence-based reconciliation), rerun the comparison. The expected checks are: matching acquisition endpoint identity, exact fixed ledger namespace, no unresolved pending/unknown reservations, no overlapping event claims, no unresolved legacy filesystem claims, and provider audit coverage.

Only after these checks pass should the deployment and live scope proceed to separate approvals. The proposed test remains one eligible upcoming NBA game, `player_points`, `player_rebounds`, `player_assists`, regions `us,us2`, one request, estimated ceiling 6 credits, zero retries, private protected Preview, no production alias. Deployment approval and paid-request approval are distinct. Daily automation requires a further, separate approval.
