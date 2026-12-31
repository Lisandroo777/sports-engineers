# NBA V1 hosted worker scheduling preparation

**Prepared only; not configured, activated, or approved for deployment.** No scheduler URL, bearer value, deployment-protection bypass credential, provider credential, or cadence is recorded here.

## Proposed authenticated invocation

An external scheduler could issue a parameter-free `GET` to the protected Preview deployment's `/api/nba/research/slate-worker` endpoint. It must send `Authorization: Bearer <CRON_SECRET>`; the handler validates that header with the shared constant-time cron authorizer and rejects query parameters. The `CRON_SECRET` value must be independently provisioned into the scheduler's secret manager and the matching Preview runtime environment through an explicitly authorized process. Never put it in a URL, source file, report, or command-line argument.

This authorization is separate from Vercel deployment protection. Whether a non-interactive scheduler can reach the protected Preview, and which least-privilege Vercel bypass mechanism would be required, are unverified. Do not configure a bypass credential until that access path is reviewed and separately approved.

Each invocation is bounded to eight worker steps or 120 seconds (within a 300-second route limit). It prioritizes approved execution jobs, then handles preparation only when execution has no runnable job. Queue leases and signed jobs provide application-level concurrency controls; they do not prove external scheduler delivery, eliminate all overlaps, or establish production readiness. An operator must inspect job state after an uncertain 503 rather than assume the step did or did not complete.

## Current blockers and non-activation

- The worker endpoint runs only when `VERCEL_ENV=preview`, `NBA_V1_HOSTED_SLATE_WORKER_ENABLED=true`, and `NBA_V1_DURABLE_WORKER_SEARCH=true`. Those flags remain disabled/unset locally; no hosted values were changed.
- `vercel.json` currently schedules only `/api/nba/prospective-validation/cron`. The V1 cron route is a disabled `NOT_CONFIGURED` stub and does not invoke workers.
- Vercel Cron targets Production, while this worker endpoint explicitly rejects Production. Adding the worker path to `vercel.json` would not provide the intended Preview scheduler and is deliberately not done.
- A third-party scheduler's Preview reachability, protected-deployment authentication, monitoring, missed/duplicate/overlap behavior, cadence, and associated usage costs have not been verified or approved.
- Cross-store acquisition consistency remains unproven. The hard fail-closed gate is intentionally retained; scheduling must not be used to bypass it or treated as authorization for acquisitions.

The ignored `.env.nba-v1-worker.local` file is a disabled, blank-credential preparation template; its filename is not automatically loaded by Next.js or the local worker. The local process still requires an explicit `DEEPSIDE_LOCAL_NBA_WORKER=true` environment setting to start, refuses to run on Vercel, and has not been started.
