# Near-Tipoff Offline Production Pipeline Benchmark

This is production-code execution with synthetic source-bound bytes, not hosted
performance, current NBA evidence, or authorization for paid operation. No runtime
files were changed. The parent-owned local pregrant store is used directly;
the HTTP operator/manual-run route, cookies and hosted deployment are not exercised.

Run without an env file:

```sh
env NODE_OPTIONS= \
  DEEPSIDE_REDIS_TEST_DIR=/private/tmp/deepside-historical-redis/redis-7.4.2/src \
  node scripts/nba-near-tipoff-performance.mjs
```

The runner starts three independent cold Vitest workers, each with a 120-second
process-group deadline, and preserves reports, fixtures, source captures, archives,
compiled saved snapshots and hashes in owner-only private temporary directories.
It exits nonzero on a pipeline failure, timeout or source drift. Nothing is deployed,
no real provider requests occur, and no hosted storage is written. Public HTTPS/TLS
metadata and provider bodies are simulated; the real PDF parser, injury index
selection, official roster collector and source binding execute. Redis is a real
isolated Unix-socket process with real TIME, AOF and appendfsync always, using a new
redis-cli subprocess per command. No logical Redis clock substitution is used.

## Exact Workload

- Actual host Date clock, tipoff three hours ahead, minute-rounded current Eastern
  official report time no later than collection. No nine-hour readiness bypass.
- Two teams, 35 unique synthetic identities and source-bound histories; both roster
  identity captures verified by the production collector.
- Nine eligible Detroit players NOT_LISTED_ON_SUBMITTED_REPORT with recent history;
  one explicit AVAILABLE Detroit player excluded for insufficient history; 25 OUT.
- Twelve history games per supported player, two for the excluded AVAILABLE player.
- Points, rebounds and assists, two books and different book lines: 420 supplied
  quote sides, 108 eligible distinct contracts, 312 excluded quote sides.
- Pregrant discovery, provider observation, preflight, strict preparation, readiness,
  store save and store resolve precede actual grant signing. Acquisition runs all
  archive/readback, manifest, reference, reservation, claim, dispatch, receipt and
  settlement checks. The actual full Finder bundle is archived and registered.

## Three Cold Samples

Aggregate retained at:
`/private/tmp/deepside-v1-workflow-performance-IjVVT4/near-tipoff-three-cold-samples.json`

SHA-256: `aa77f64c6f676fe93245ccc9e0bb688b74cd9dbfef8506d5599eebb41c1460e3`

| Measurement | Sample 1 | Sample 2 | Sample 3 |
| --- | ---: | ---: | ---: |
| Worker total, seconds | 14.425 | 10.137 | 9.086 |
| Grant to dispatch, ms | 234 | 168 | 136 |
| Grant to acquisition complete, ms | 416 | 283 | 237 |
| Grant to publication failure, ms | 9310 | 5792 | 5333 |
| Grant to failure recovery complete, ms | 10580 | 7591 | 6538 |
| Grant remaining at dispatch, ms | 59766 | 59832 | 59864 |
| Preparation remaining at dispatch, ms | 297991 | 298587 | 299023 |
| Quote remaining at publication failure, ms | 290924 | 294376 | 294803 |
| Quote remaining after recovery, ms | 289654 | 292577 | 293598 |

All three have no timeouts, zero unexpected provider requests, zero TCP attempts,
90 simulated public responses, one discovery response and one simulated acquisition
response. Six credits are accounted only in isolated test Redis; actual spend is zero.
The aggregate hashes 258 conservatively reachable local dependency files, including
type-only/unused imports, records local git changes, and reports no source drift.
Per-sample reports also hash the principal production modules and archive objects.

### Required Stage Timings

Production diagnostic medians, milliseconds, include diagnostic storage overhead.
Names are scoped by acquisition versus publication where reused.

| Stage | Median ms |
| --- | ---: |
| Pregrant discovery including checks | 57.859 |
| Pregrant provider balance observation | 10.655 |
| Pregrant preflight | 454.555 |
| Strict public preparation/readiness/store, combined pregrant total | 980.423 |
| Readiness alone, nested | 15.070 |
| Store save with required checks, nested | 63.544 |
| Store resolve before grant | 243.626 |
| Acquisition DISCOVERY, includes store resolve | 253.284 |
| Acquisition PROVIDER_OBSERVATION | 11.954 |
| Acquisition PREFLIGHT/signing | 12.412 |
| Acquisition PUBLIC_RESEARCH_PREPARATION/readback | 10.217 |
| Acquisition ARCHIVE | 14.239 |
| Acquisition MANIFEST | 18.929 |
| Acquisition REFERENCE | 17.356 |
| Acquisition RESERVE | 19.256 |
| Acquisition CLAIM | 17.359 |
| Acquisition CAPTURE/dispatch | 33.203 |
| Acquisition REFERENCE_CAPTURE | 16.956 |
| Acquisition SETTLEMENT | 33.048 |
| Acquisition RECEIPT | 10.485 |
| Bundle REGISTRY_PREFLIGHT | 13.143 |
| Bundle CAPTURE/source restoration and eligibility | 210.931 |
| Bundle FINDER | 3152.999 |
| Bundle ARCHIVE | 239.172 |
| Bundle ARCHIVE_READBACK, first | 226.863 |
| Bundle ARCHIVE_READBACK, second | 232.729 |
| Bundle REGISTER | 18.495 |
| Bundle REGISTRY_READBACK | 11.169 |
| Bundle FRESHNESS | 23.544 |
| Bundle PUBLISH, rejected | 226.642 |
| Unpublished snapshot build session | 6.442 |
| Unpublished snapshot compressed save | 357.719 |
| Unpublished compiled saved page | 345.518 |
| Failure recovery AOF restart | 11.654 |
| Failure recovery receipt read | 4.979 |
| Failure recovery publication absent | 3.335 |
| Failure recovery compressed session reload | 220.752 |

Timings overlap; do not sum them as exclusive totals. Grant-to-failure and
grant-to-recovery intervals include all required work plus harness assertions,
post-acquisition ledger verification, imports and uninstrumented orchestration.
The raw operation records preserve archive and Redis timings rather than hiding
them in the Finder number. This is not a hosted latency prediction.

## Production Blocker And Recovery Gap

Every sample reaches real Finder, private archive, registry and freshness checks,
then fails publication with CANDIDATE_LIMIT, surfaced as
V1_BUNDLE_PUBLISH_UNCERTAIN_PUBLISH. Finder JSON is 37,824,979 to 37,824,980 bytes,
above the production 33,554,432-byte candidate limit. The earlier 162-contract
probe was 57,119,807 bytes and failed the same check. Prediction fields were valid;
grant and quote expiry were not the cause. No cap or validator was bypassed.

The Redis publication write is never reached, so simulated lost-ack publication
recovery and published rankings/session recovery cannot be claimed. After rejection,
real AOF SIGKILL/restart, settled receipt recovery, publication absence and compressed
unpublished session reload pass. The actual archived Finder result also goes through
production buildResearchSessionFromCandidates, unclassifiedNBAPropResearch and
buildSavedNBAResearchPage. The retained compiled page is explicitly an unpublished
saved snapshot with expired quotes and no publication authority, not a current
published result. This does not substitute for publication-dependent snapshot delivery.

## Repeated Finder Checks And Cache Hotspot

Each 108-contract Finder performs two preparedPlayerAvailability calls: 216 total,
median 1,342.733 ms. The complete run also records 119 strict evidence reads
(743.536 ms) and 110 official-capture checks (681.334 ms); these totals include
preparation/bundle checks in addition to the per-contract Finder checks. Timers
wrap the real functions; they do not bypass validation. The large source-bound
proof is repeatedly verified by these independent calls.

The contextBundleCache deletion executes 108 times; 99 delete an existing entry.
Nine unique players nevertheless cause 108 buildNBAResearchContext calls, median
138.228 ms. Deletion itself is only 0.245 ms: the hotspot is forced reconstruction,
not Map.delete CPU. Ninety-nine builds are repeated for the same player key;
removing them requires runtime-owner review of freshness and invalidation semantics.
No runtime optimization was attempted here.