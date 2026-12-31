# Local NBA Finder Handoff

This local-only path consumes existing artifacts. It does not discover games, request sportsbook data, access credentials, admit recommendations, or overwrite a snapshot. Offline PDF mode handles one game; official HTTPS mode handles all games in the supplied plan.

Provide a JSON manifest under `/private/tmp` with this shape. Every referenced file must be a real, non-symlinked absolute path under `/private/tmp`.

```json
{
  "plan": "/private/tmp/example/plan.json",
  "receipt": "/private/tmp/example/event.provider-response.json",
  "identities": "/private/tmp/example/identities.json",
  "game": {
    "gameId": "GAME_ID_FROM_PLAN",
    "slateDate": "YYYY-MM-DD",
    "startsAt": "SCHEDULED_START_FROM_PLAN",
    "matchup": "AWAY@HOME",
    "homeTeamId": 1,
    "awayTeamId": 2,
    "teams": [
      { "teamId": 1, "reportName": "HOME_TEAM_NAME" },
      { "teamId": 2, "reportName": "AWAY_TEAM_NAME" }
    ]
  },
  "candidates": [{ "path": "/private/tmp/example/candidate.json", "sha256": "CANDIDATE_SHA256" }],
  "pdf": "/private/tmp/example/injury-report.pdf",
  "pdfSha256": "PDF_SHA256",
  "pdfUrl": "EXACT_OFFICIAL_REPORT_URL"
}
```

Use the real team IDs and names, an existing plan and event receipt for the same game, and candidate hashes from the research manifest. The identities file is an array of dated `IdentityEntry` records. It must resolve all explicit player rows in the selected report game, including exact report-name aliases. The PDF timestamp, official URL filename, slate date, teams, matchup and dated roster must match; the report must be no more than six hours old and the game must not have started.

```sh
node scripts/materialize-nba-local-finder.mjs /private/tmp/example/manifest.json /private/tmp/example/finder-snapshot.json
```

Point the development server's `NBA_LOCAL_FINDER_SNAPSHOT_PATH` at that output and load the local snapshot in Finder for the matching date. The output preserves receipt hashes, observation times, books, lines and prices. Quote timestamps are displayed as such and do not establish current prices.

An externally supplied URL and digest do not prove that the local PDF came from the NBA. Until authenticated acquisition provenance is available, all cards remain `UNKNOWN_UNVERIFIED_SOURCE` and `HOLD_AVAILABILITY_UNKNOWN`, even when the parser extracts a status. An unlisted player is never treated as available. Local hashes likewise establish consistency, not provider origin.

For official HTTPS mode, the manifest contains `plan`, `identities`, `pdfUrl`, and a `games` array. Each entry contains `game`, `receipt`, and `candidates` with the same shapes as above. The array must include every game in the plan exactly once.

```sh
node scripts/materialize-nba-local-finder.mjs /private/tmp/example/manifest.json /private/tmp/example/finder-snapshot.json --official-https
```

This mode fetches the PDF directly from the allowlisted NBA HTTPS host, verifies the TLS connection, parses the returned bytes, and binds explicit designations to dated player identities. Unlisted players and teams with missing submissions remain unknown. The snapshot records that origin was authenticated at fetch time; its mutable local bytes are not independently authenticated afterward. All cards remain research-only, and observations must be refreshed before relying on them.