# Saved NBA Research Rankings

`POST /api/nba/research/rankings`

```json
{ "researchSessionId": "5b0d188a-dc76-4208-bd33-fb8ada01d835", "date": "2026-10-30", "page": 1, "pageSize": 20, "sort": "BEST" }
```

`researchSessionId` must be a UUID, `date` a real YYYY-MM-DD calendar date matching
the saved NBA session, and `page` a positive safe integer. `pageSize` defaults to
20 and must be an integer from 1 through 20. Page arithmetic must stay within safe
integer bounds. Missing, expired, wrong-sport and wrong-date sessions return 404;
invalid input returns 400; unavailable storage or an oversized response returns 503.

Optional `sort` accepts only `BEST`, `MOST_LIKELY`, or `BEST_VALUE`. Omission
preserves the saved query's mode. Sorting applies to the complete eligible pool
before pagination. BEST ranks evidence completeness for structured candidates;
MOST_LIKELY requires a target-bound, exactly replayed existing-model probability;
BEST_VALUE additionally requires an exact same-book paired-price value comparison.
All three remain unvalidated research and grant no betting publication authority.
Page cards preserve provisional model provenance so client checks can revalidate
the selected mode and expire the original quote without changing its timestamp.

In production the route requires the existing session/date-bound, expiring signed
grant in `x-deepside-research-share`; a session UUID alone is insufficient. Local
non-production reads bypass that grant check. Preserve private-deployment protection
and do not treat capability access as per-user ownership or expose session links
publicly. Responses use `Cache-Control: private, no-store`.

Only saved storage is read (including Redis when configured). The synchronous
presentation builder and shared research ranking rules are rerun in a
`withCachedOddsOnly` scope. Existing V1 inputs may be replayed locally to verify
provisional estimates; no new model is introduced. No finder, provider acquisition,
session mutation, quote refresh or paid acquisition is invoked. Missing saved
identity proof is not backfilled, and stale quotes remain excluded.

## Parent Integration

Initial chat metadata at `meta.delivery` includes `researchTotal`,
`researchReturned`, `researchHasMore`, `researchSessionId` and
`researchPageEndpoint`. These describe the full eligible non-recommended research
pool versus the initially delivered cards, not the diagnostic pool.

Paging responses return these exact top-level fields:

- `researchSessionId`, `date`, `page`, `pageSize`
- `exactTotal`: current eligible saved ranking size, before paging
- `returned`: number of cards on this page
- `hasMore`, `nextPage`: continuation; `nextPage` is null at the end
- `diagnostics`: `{ totalCandidates, excludedCandidates }`; excluded counts include
  records removed by the shared eligibility and candidate-ID deduplication rules
- `nbaPresentation`: `{ schemaVersion, outcome, requestedSort, sortStatus, picks,
  researchRankings, recommendedCandidateIds, recommendations, researchedCandidates }`

Pass `nbaPresentation` to the existing presentation consumer. `picks` contains
only the selected ranking rows; `researchedCandidates` contains the same cards,
`researchRankings` contains their global 1-based ranks, and recommendation arrays
are empty. This is unvalidated research, not betting publication.

Start paging at page 1 with a fixed page size rather than deriving a page offset
from the initial mixed delivery. Replace that initial research subset with page 1,
then append subsequent pages by candidate ID. Eligibility is checked against the
current clock on every request: quote expiry can change totals and offsets between
requests. Stable totals/order are guaranteed for an unchanged eligible pool, not
across expiry. Pages past the end return an empty result with the exact total.

Cards retain three distinct supportable supporting evidence categories before
quote/context evidence is truncated. Responses remain capped at 512000 bytes;
oversized pages fail explicitly instead of silently omitting ranking rows.