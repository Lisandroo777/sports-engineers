# NBA Acquisition History: Read-Only Owner Runbook

## Purpose and limits

The standalone manual NBA command is intentionally blocked until relevant prior acquisition history is reconciled. This procedure inventories evidence; it does not authorize or unblock a purchase. An empty key search, provider balance, or operator assertion does not prove that no request occurred. If storage coverage, request history or any outcome is uncertain, record `UNRESOLVED`.

Do not paste credentials, tokens, signed grants, raw Blob objects, Redis URLs or unfiltered logs into chat. Do not delete keys, release reservations, alter environment settings, create credentials, deploy, invoke paid odds endpoints or use `vercel curl`. Redis and Blob reads can be metered; use existing access and review any applicable operation costs before proceeding.

## Identify the resources

1. In Vercel, select the `deepside` team and the `deepsidee` project (`prj_2CRnpPDWhD11h4qCPxVZKECqkoZX`), then open the project's Storage/Integrations connections.
2. Locate Redis integration `Deepside-cache` (Vercel store `store_o5V0oPgOo9RzpES4`). The retained local connection record identifies Upstash database `b6c3aa32-03e8-4b5c-be71-b08ca3de1ebb`; verify the current database identity in the integration dashboard rather than assuming it is unchanged. The Vercel connection metadata lists Preview and Production but does not prove effective runtime binding.
3. Locate private Blob store `deepside-nba-v1-preview` (Vercel store `store_Jq6ofPUXTHRKoXx0`, `iad1`), connected to Preview. Review its project connection and the access available to your existing account. Do not expose its read/write token.
4. Identify every other Upstash database, Redis namespace, Blob store, local user or process, deployment and provider account that may have performed NBA acquisition. The observed local Redis REST-origin SHA-256 begins `73f43d969a08`, unprefixed. The authenticated Preview endpoint SHA-256 begins `4619abafafd4`, with physical key prefix `preview:deepside-nba-research-v1:`. Different REST origins do not by themselves prove different underlying databases. Compare effective connections privately; do not copy connection URLs into the report.

## Redis read-only inventory

For the newly separated acquisition ledger, Preview is expected to keep ordinary app keys under `preview:deepside-nba-research-v1:` while the shared acquisition-ledger Lua path uses the fixed unprefixed `deepside:odds:auto:v2:` key family on the same existing Redis endpoint. Inventory both views: unprefixed shared-ledger keys and Preview-prefixed historical keys. Do not copy/move counters or delete the prefixed history; the new path does not migrate historical balances. Use [the automated read-only local/Preview inventory procedure](shared-nba-acquisition-ledger-setup.md), which scans both views and verifies retained local hash-chain ledgers and receipt file hashes.

### Consolidated Preview Browser searches

In the Redis Browser for the confirmed `Deepside-cache` database, search each complete physical-key pattern below. Record the displayed matching key names and counts; do not copy credentials, grant values, nonce values, raw Blob objects or provider responses. A zero count is `NOT_OBSERVED`, not evidence of no purchase. If the browser limits or truncates results, record the search as incomplete.

```text
preview:deepside-nba-research-v1:deepside:odds:auto:v2:day:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:month:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:local-event:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:local-scope:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:reservation:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:canary:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:v1:run:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:v1:settlement:*
preview:deepside-nba-research-v1:deepside:odds:auto:v2:recurring-date:*
preview:deepside-nba-research-v1:nba:manual:{nba-manual-acquisition}:event:*
preview:deepside-nba-research-v1:nba:manual:{nba-manual-acquisition}:run:*
preview:deepside-nba-research-v1:nba-preview-points-dispatch:v1:*
preview:deepside-nba-research-v1:nba:prediction:v1:acquisition-dispatch:*
preview:deepside-nba-research-v1:nba:prediction:v1:hosted-acquisition:*
preview:deepside-nba-research-v1:nba:prediction:v1:run-receipt:*
preview:deepside-nba-research-v1:nba:prediction:v1:run-receipt-candidate:*
```

For `day:*`, report the full date suffix for each hash and its `spent`, `actual`, `pending` and `unknown` fields if present. For other matches report counts and, only where relevant to the seven previously discovered events, the event ID, run ID and sanitized reference status. V1 dispatch keys are hashes: their safe fields `eventId`, `planHash` and `pathHash` must be checked to determine which event they concern. Do not copy manual grant keys or values. Search other historical namespaces separately; the Preview search cannot establish account-wide history. Follow matching receipt hashes privately through the Blob and provider-audit steps below.

5. In the Upstash dashboard for each relevant database, use an existing identity with read access to the relevant keys. Enumeration requires permission to use `SCAN`; some read-only tokens do not allow it. If your existing role cannot perform the necessary reads, ask the storage administrator to perform them privately. Do not create or modify credentials or ACLs as part of this procedure.
6. For the Preview namespace use the prefix `preview:deepside-nba-research-v1:` below; for the inspected local namespace use no prefix. Include other identified historical namespaces. With a read-only console or client, use `SCAN` with `MATCH` and a bounded `COUNT`, continuing until the returned cursor is `0`. Deduplicate keys and record failed reads, unexpected TTLs and incomplete pagination. A scan is not an atomic snapshot; repeat it or use an owner-provided consistent snapshot if concurrent writes are possible. Do not use `KEYS` or any write command.
7. Inventory these key families, using `GET` for strings, `HGETALL` for hashes and `TYPE`/`PTTL` where authorized:

```text
deepside:odds:auto:v2:account
deepside:odds:auto:v2:month:2026-11
deepside:odds:auto:v2:day:2026-11-01 through day:2026-11-30
deepside:odds:auto:v2:local-event:<eventId>
deepside:odds:auto:v2:canary:<eventId>
deepside:odds:auto:v2:local-scope:*
deepside:odds:auto:v2:reservation:*
deepside:odds:auto:v2:v1:run:*
deepside:odds:auto:v2:v1:settlement:*
nba:manual:{nba-manual-acquisition}:event:<eventId>
nba:manual:{nba-manual-acquisition}:run:*
nba:manual:{nba-manual-acquisition}:grant:*
nba-preview-points-dispatch:v1:<eventId>
nba:prediction:v1:acquisition-dispatch:*
nba:prediction:v1:hosted-acquisition:*
nba:prediction:v1:run-receipt:*
nba:prediction:v1:run-receipt-candidate:*
```

Use the seven provider event IDs in [the retained discovery report](../reports/independent-sports-research/2026-11-30-discovery.json). Include December 1 UTC ledger days if a relevant request crosses midnight. V1 dispatch keys are hashed: inspect their validated values for `eventId`, `planHash` and `pathHash`, not just their key names. Manual claims contain a run ID and may be created before dispatch; a claim is not proof of purchase. The V1 dispatch `planHash` is a preflight plan token, distinct from an archived plan's `planSha256`.

8. For matching runs, correlate event claims, run manifests, receipt references, reservation records and settlements. Record pending and unknown amounts, actual cost and outcome. Treat an unreadable record, malformed value, unexpected expiry, unknown charge, pending reservation, missing candidate or missing object as unresolved. Include local `~/.deepside/nba-acquisition-claims/` and relevant retained execution ledgers and receipt files; local files alone do not establish history on other machines.

## Private Blob and provider history

9. In the existing Vercel Blob dashboard or with an already-authorized read-only-capable identity, locate the `nba-v1-preview/objects/<sha256>` objects referenced by matching Redis manifests and receipts. Follow references rather than publishing or downloading the whole store. Verify each object's SHA-256 and its event, plan, exact sanitized path, receipt body hash, timestamps and cost against the corresponding ledger and settlement. A candidate reference can exist before a Blob object is saved; a missing object is unresolved. Signed bundles can contain bearer grants and must not be copied to chat. Listing and reads may incur Blob operations or transfer charges.
10. Obtain a provider account request/billing history for all keys and integrations that could have acquired these events, covering the relevant time window and, where available, event, market, region, request timestamp and charge. Reconcile it against retained receipts and claims. If the provider cannot supply sufficiently granular history, record that limitation; neither a remaining balance nor a missing claim substitutes for it.

## Return a sanitized result

11. Save a local report containing, for each event and each scoped storage identity: observation time, complete/incomplete/unavailable inventory status, `PRESENT`, `NOT_OBSERVED` or `UNKNOWN` claims, matching run IDs, reference state (`PENDING`, `CAPTURED`, `SETTLED`, `UNKNOWN`), reservation/unknown amounts, verified receipt hashes and costs, and provider audit coverage. Record `UNRESOLVED` for any missing history or ambiguous result. Do not include raw key values that contain tokens or grants, provider response bodies, endpoint URLs, credentials or nonce values. Share only the local report path and its sanitized summary.
12. After reviewing the inventory, implement and test an evidence-bound reconciliation check in the standalone command before removing its fail-closed gate. Its current `execute` command, underlying manual runner and manual dispatcher all deliberately block live execution; the inventory alone does not remove those blocks. Refresh exact scope, official injury evidence, pregame status, balance and signed approval immediately before any separately authorized dispatch.