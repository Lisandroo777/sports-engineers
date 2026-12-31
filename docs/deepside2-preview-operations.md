# DeepSide 2 private Preview operations

This document describes the private Preview runtime and its remaining activation
steps. A deployment alone does not establish that the queue or worker is running.

## Runtime boundaries

- Research submission and result reads are enabled only in Vercel Preview when
  `DEEPSIDE2_LIVE_RESEARCH_ENABLED=true`. Hosted Production remains disabled.
- Preview requests require same-origin checks and the existing NBA operator
  passkey session. `/ai` offers passkey sign-in only when the API reports that
  authentication is required.
- Durable job state uses the isolated Redis namespace selected by
  `DEEPSIDE_PREVIEW_STORAGE_NAMESPACE`. Private artifact objects use the
  matching `deepside2/previews/<namespace>/private/artifacts/sha256/` prefix.
- The separate worker allows bounded HTTPS ESPN NBA research reads, the NBA
  injury-report index and its narrowly scoped official PDF URLs, the configured
  Preview KV endpoint, and the official Vercel Blob API plus the isolated
  private artifact path. Its global Fetch and Undici transports reject other
  destinations; it has no sportsbook acquisition path. Official injury rows
  require an exact game and captured roster match. Source failures and
  conflicting reports remain unresolved, and an absent row does not establish
  availability.
- One-game acquisition preparation may use the authenticated NBA alternate
  injury index after a timeout or HTTP 403. If an ESPN target summary times out
  twice, it may use captured scoreboard metadata and records the missing
  summary explicitly. Unavailable individual player profiles or histories are
  omitted; unsupported picks do not become eligible.
- Private Blob reads enforce the artifact size limit while streaming, including
  when transport compression removes the response length, and verify the hash.
- Research API results stream as uncompressed JSON from the function. Vercel's
  CDN handles transport compression; adding another compression layer leaves
  unreadable gzip bytes after the browser decodes the CDN response.
- The worker scheduler runs outside the website request lifecycle. Each claim
  runs in a killable worker thread with a 15-minute pass timeout; queue leases
  and completed-phase checkpoints allow a terminated pass to resume after lease
  expiry. An interrupted phase restarts, while retained artifacts are preserved.
- The worker uses a dedicated Redis connection pool with a 60-second idle
  lifetime, so the 10-second lease heartbeat can reuse connections. This does
  not remove the need for a reliable network or an independently hosted worker.
  A transport failure during lease renewal permits one retry of the same fenced
  renewal; stale or expired ownership still stops the claim.
- Resubmitting an identical failed or source-unavailable live search creates at
  most three deterministic retry generations; terminal jobs remain unchanged.
  Retries fail closed if paid acquisition or publication is enabled.
- A new search reuses in-flight work, but refreshes completed research when its
  oldest source capture is at least 15 minutes old or a researched game has
  reached tipoff. Refreshes are linked deterministically to the completed
  result so concurrent submissions share one new job. Existing saved results
  remain readable; older results with no source-window timestamp refresh
  conservatively. Refreshes do not authorize sportsbook purchases.
- An authorized recovery link can carry an existing job in the URL fragment to
  a new Preview origin. The page saves the job locally and removes the fragment;
  results from an earlier NBA slate date are labeled historical.

## Required Preview configuration

Configure these only after deployment approval:

- `VERCEL_ENV=preview` in the Vercel app and explicitly set to `preview` in
  the separate worker process.
- `DEEPSIDE2_LIVE_RESEARCH_ENABLED=true`.
- A unique `DEEPSIDE_PREVIEW_STORAGE_NAMESPACE` matching
  `^[a-z][a-z0-9-]{7,63}$`.
- One complete durable KV pair: `KV_REST_API_URL` and `KV_REST_API_TOKEN`, or
  `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
- `BLOB_READ_WRITE_TOKEN` with private Blob read/write access.
- The existing operator-session settings:
  `NBA_OPERATOR_SESSIONS_ENABLED=true`, the approved
  `NBA_OPERATOR_VERCEL_USER_ID` and `NBA_OPERATOR_VERCEL_USERNAME`, and
  `PAID_RESEARCH_OPERATOR_SECRET`. The operator passkey must already be
  enrolled for the exact protected Preview origin.
- `DEEPSIDE2_QUEUE_INITIALIZATION_TOKEN` with at least 32 bytes of entropy for
  the one-time queue bootstrap. Do not put its value in source control.
- Vercel Preview deployment protection enabled for the private website.

Use an isolated, newly allocated Preview namespace. The queue initializer scans
the namespace and refuses to initialize it if any execution records already
exist. It does not reset queues.

## Start sequence

After configuration is approved and the empty Preview namespace is verified:

1. Run `npm run deepside2:preview-queue:init` once from a trusted operator
   environment.
2. Run `npm run deepside2:preview-worker` as a separately supervised Node
   process with the same Preview KV and Blob configuration.
3. If no passkey is enrolled for this deployment's exact origin, open the
   protected `/ai/enroll` page and start enrollment. In a separate trusted
   terminal, run
   `node --env-file=/tmp/deepside2-preview-worker.env scripts/approve-preview-passkey-enrollment.mjs --origin=https://<preview-host>`
   and paste the displayed code into the hidden prompt. Return to the same
   browser and complete the passkey ceremony. The code expires after ten minutes;
   never send it in chat. The approval script verifies the existing Redis
   endpoint and only approves an unexpired enrollment for that exact origin.
4. Open the protected `/ai` Preview, authenticate with the enrolled research
   passkey, and submit a normal NBA search. In the updated local candidate,
   an optional Eastern Time game date selects an upcoming slate; leaving it
   blank selects today.

The website UI labels live outputs as unvalidated research. When a current,
verified receipt is available, the research view can show estimates and rank
them without granting recommendation or tier eligibility. Historical and
expired quotes must not be used as current prices. The separate one-off
approval required for any future paid acquisition remains unchanged.
The locally updated live view offers Best, Most likely, Best value, Low
threshold and Straights; Best provides all eligible rows in incremental
batches. Best balances the
estimated probability and EV with sample size and the count of source-backed
evidence. Straights accepts valid odds of -180 or better, including plus odds.
Player research rankings require the model's minimum usable sample and a
source-backed player game-log capture; missing availability remains explicit.
These changes require a separate Preview deployment before hosted use. No
NUKE, ELITE, EDGE or LEAN tier is assigned to unvalidated research.
Market coverage is partial when any game or player context is incomplete, or
when not every applicable game or player has a projection for that market.
The live pipeline retains up to 15 historical summaries per team so that games
excluded by the game model do not automatically reduce its sample below the
10-game minimum. Coverage remains partial when verified evidence is insufficient.
Previously queued unversioned searches retain their original 10-game limit;
new searches use the revised bound after the updated website is deployed.

## Cloud worker candidate

The candidate in `deploy/deepside2-worker/` runs the existing Preview worker
as one Vercel daemon in `iad1` with 2 GiB of memory. Its configuration is not
the project's active `vercel.json`: it must only be staged into an isolated
candidate and deployed to the `deepside2-worker` custom environment after
explicit approval. Vercel daemons do not run in ordinary Preview deployments.

The custom environment needs the existing Preview Redis REST URL and token,
the existing private Blob token, `DEEPSIDE2_LIVE_RESEARCH_ENABLED=true`, and
`DEEPSIDE_PREVIEW_STORAGE_NAMESPACE=deepside-nba-research-v1`. Vercel must
provide `VERCEL=1`, `VERCEL_ENV=preview`, and
`VERCEL_TARGET_ENV=deepside2-worker`. The worker refuses to start if the
environment, namespace, Redis endpoint or Blob store identity differs, or if
an Odds API key is present. Scope only the necessary variables; Vercel passes
deployment variables to daemon image builds as build arguments. Build the image
without storage credentials, push it to the private Vercel Container Registry,
and deploy a digest-pinned daemon with the Build Output API and
`vercel deploy --prebuilt`. Do not rebuild the image with storage credentials
in the build environment. The worker-only deployment does not replace the
existing Preview website.

The daemon reads verified receipts and runs the existing research and pricing
operations; it does not acquire odds or receive a sportsbook key. Price refresh
is requested while the existing research page is open. It is not a daily
research scheduler. After three failed passes without completed work, the
cloud worker logs `PAUSED_AFTER_FAILURES` and waits for an operator restart
instead of repeatedly consuming a job's attempts. A successful idle poll
does not clear this limit. The limit is process-local and resets on a daemon
restart; repeated platform restarts can therefore still consume job attempts.
Startup configuration errors also leave the process paused rather than
restarting automatically. Monitor restarts and pause the daemon if they recur.

At the published `iad1` rate of $0.0106 per GB-hour, 2 GB for 730 hours is
approximately $15.48 per month for provisioned memory before plan credits.
Active CPU, Redis, Blob and other usage are additional; there is no verified
total spending ceiling. This is an estimate, not a hosted reliability result.
