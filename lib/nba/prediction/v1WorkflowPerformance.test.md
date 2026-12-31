# Offline V1 Workflow Performance Harness

Test-only production-code measurements, not hosted performance or paid-pilot authorization.
No runtime modules or existing tests need edits. Run without loading an env file.

```sh
env NODE_OPTIONS= \
  DEEPSIDE_REDIS_TEST_DIR=/private/tmp/deepside-historical-redis/redis-7.4.2/src \
  DEEPSIDE_WORKFLOW_CAPTURED_EVIDENCE=/private/tmp/deepside-current-public-20261205-qy1dJu/strict-serialized.json \
  DEEPSIDE_WORKFLOW_CAPTURED_SHA256=4614d877457a62b973081b5ec2837d98674577f2f00df6192d3504653184b908 \
  ./node_modules/.bin/vitest run \
  lib/nba/prediction/v1WorkflowPerformance.helper.test.ts \
  lib/nba/prediction/v1WorkflowPerformance.offline.redis.test.ts
```

Redis binaries are a prerequisite, not downloaded by the harness. Omit captured
input variables to run only the fresh synthetic workflow; without the Redis
directory the integrated Redis test is explicitly skipped. Repeat the command
for independent cold-worker samples; compare medians rather than a single run.

## Workloads

- Captured: hash-pinned 35-player evidence, original public/official source bytes,
  restoration, strict source verification, serialization, public preparation
  replay, and near-tipoff readiness decision at its recorded clock. Actual injury
  PDF parsing, revision selection and roster binding run. HTTPS TLS response
  metadata is simulated transport, not a real TLS verification measurement.
  A readiness rejection is recorded as BLOCKED, never treated as pilot readiness.
- Fresh synthetic: 35 invented players, 16 history rows each, 70 quote contracts,
  scheduled nine hours ahead of the actual host clock. Real signed authorization,
  double preflight, strict preparation and source custody, canonical plan,
  Redis reservation/claim/settlement, receipt verification, Finder/model,
  streaming archive, registry and website publication approval.
- Recovery: a real Redis publication write followed by a simulated lost reply,
  production website readback recovery, then AOF SIGKILL/restart. Verify receipt,
  publication and compressed research session reload; exercise four ranking
  pages and assert 70 unique candidates.

Provider HTTP and KV/Blob transports are the only mocked module boundaries.
Redis uses an isolated Unix socket, no TCP listener, appendonly enabled and
appendfsync always. The subprocess environment excludes inherited credentials.
TCP is denied in the test worker; unexpected provider URLs fail closed. No
provider, hosted KV, Blob, deployment or paid operation is contacted.

## Results

The test prints WORKFLOW_PERFORMANCE_RESULT with a private directory, results
path and SHA-256. Results and archives are intentionally retained under
/private/tmp/deepside-v1-workflow-performance-* with owner-only file permissions.
The directory also retains Redis AOF data. Delete only that printed directory
when its evidence is no longer needed.

results.json contains monotonic per-operation timings, paired production
diagnostic stages with unrounded observed timings, counters, readiness decision,
source-code hashes, source drift flag, and per-object archive hashes/read counts.
results.json.sha256 verifies the exact report. Timings overlap and must not be
summed as an exclusive total. redis-cli process startup and AOF fsync are included
in Redis transport measurements; neither represents hosted connection pooling.

Inspect repeated archive reads and full publication verification during each
ranking page. Captured restore, strict reads, serialization and readiness each
revalidate evidence; compare their timings to locate duplicate-work candidates.
Measurements identify investigation targets, not permission to remove checks.

Missing integrated coverage is explicit in the report: real provider latency,
live source availability, hosted contention, fresh near-tipoff acquisition,
browser/operator-cookie activation, and multi-game/full-slate acquisition.
The existing synthetic bundle suite covers operator HTTP/cookie gating; existing
offline Redis acquisition tests cover additional uncertain-settlement failures.