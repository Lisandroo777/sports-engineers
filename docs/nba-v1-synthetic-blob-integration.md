# Synthetic NBA V1 private archive probe

This is a synthetic integration fixture, not a hosted coordinator, scheduler, prospective result, or sportsbook settlement. It creates a fictional pregame capture, archives it privately, restores it in a fresh process, and grades a fictional final summary using the actual V1 capture and outcome processor. The grading clock is simulated; no sports provider is contacted.

Run the offline test without credentials or network access:

```sh
node --test scripts/nba-v1-synthetic-blob-integration.test.mjs
```

For a later authorized run, independently confirm that the Blob store is private, designated for preview, and approved for this probe. Supply its read/write token securely through the environment without exposing it in a command, transcript, or shared environment file. Set `NBA_V1_BLOB_PREVIEW_STORE_ID` to that store's ID, then run:

```sh
NBA_V1_BLOB_SYNTHETIC_PROBE=true VERCEL_ENV=preview node scripts/nba-v1-synthetic-blob-integration.mjs
```

The probe checks that the selected store ID matches the token, but cannot independently establish whether the store is authorized or exclusively for preview. It does not load environment files or use paid-provider credentials. Its child receives only the Blob token and minimal environment variables. Console output contains only a generic success or failure message, not archive references, private data, or provider errors.

The capture archive contains the unchanged capture manifest and files. A separate private archive contains the outcome revision and a report explicitly labeled synthetic, with the capture archive reference. Objects are content-addressed and may persist even after a failure; the probe does not delete remote objects because chunks may be shared. Remove them only using an independently authorized store retention process. Local temporary files are removed on normal completion and handled failures; an abrupt process or machine termination may require manual cleanup of the private `nba-v1-synthetic-*` directory in the system temporary directory.