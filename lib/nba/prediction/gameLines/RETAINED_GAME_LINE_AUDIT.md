# NBA game-line acceptance checklist

Scope: moneyline, spread, full-game total, team total. This is an offline audit,
not an authorization, a current-odds feed, an end-to-end live verification, or
evidence that model probabilities are accurate. Counts are outcomes, not
independent games or independent samples.

## Retained evidence

* `data/nba-v3/live-market-verification/2026-10-24T00-13-19.899Z/quotes.json`,
  SHA-256 `ce9908d25f66896115492528a87c61b84d655aeaf413e22de8a15e03f8072cc8`:
  Houston at San Antonio, provider `49fc89a9696a9a20b658732b34ce61c4`,
  observed 2026-10-24T00:13:20.434Z, provider tip 01:40Z. Standard market
  counts below are raw and agree with the offline game quote normalizer.
* `reports/nba-v2/live-pilot-results-2026-11-01/odds-e8559eaac12af915cfe6597644620c13.json`,
  SHA-256 `e9433bb71894bb736695ac5f3d1d2d1017ef30837171ccd362bb3db0a49c9a3f`:
  Boston at Orlando, observed 16:26:49.085Z. Historical execution records
  ESPN `401909903`.
* `reports/nba-v2/live-pilot-results-2026-11-01/odds-fc3e945a5be88d3f933456bc512c956d.json`,
  SHA-256 `1a7ccfa92a74a3812bc68772485cc308c96d2c4e971beb3be3fcb578b41b19a4`:
  Brooklyn at Indiana, observed 16:26:50.836Z. Historical execution records
  ESPN `401909904`.
* The Nov. 1 receipts each contain 40 moneyline, 40 spread, 40 game-total and
  90 team-total outcomes. Historical `all-market-qualification.json` reports
  exact descriptive history for 80/80/80/180 respective quotes, but zero
  scored game candidates and zero historical/current game rankings per market.
  Those historical report claims are not independently replayed forecasts.
* `reports/nba-v2/public-history-backfill/report.json` identifies 318 retained
  ESPN completed summaries. All 318 summary and associated historical-odds
  SHA-256 values match the manifest; all have final status and two numeric
  scores. The summaries span 2024-10-22 to 2025-11-13; none match the dates of
  the three 2026 receipts. All 320 JSON odds files in
  `data/nba-v2/historical/{2025,2026}` contained **zero** of the four standard
  game-line markets and zero separate alternate game-line markets. Matching a
  different-year matchup by name would be false identity. No matched genuine
  game-line quote/final-score pair or frozen pregame game-line forecast was
  established in this bounded search.

## Market-by-market acceptance

* **Moneyline — blocked for publication.** October: 38 outcomes, 19 books.
  DraftKings Houston +154 / San Antonio -185. No separate alternate moneyline
  market was established. November: 40 outcomes per receipt; DraftKings
  Boston -270 / Orlando +220 and Brooklyn +142 / Indiana -170. Synthetic
  win/loss and source-quote price/EV arithmetic pass; no matched real outcome,
  forward prediction, calibration sample or validated model probability.
* **Spread — blocked for publication.** October: 38 standard outcomes,
  19 books, six distinct signed points -5.5 through +5.5; DraftKings Houston
  +4.5 -105 / San Antonio -4.5 -115. Separate alternate spreads: 701 outcomes,
  11 books, 107 signed points -37.5 through +34.5. November: 40 standard
  outcomes per receipt; DraftKings Boston -7.5 -105 and Brooklyn +3.5 -105.
  Synthetic signed-line win/loss/push and EV pass. No matched real settlement,
  forward prediction or calibrated probability.
* **Game total — blocked for publication.** October: 38 standard outcomes,
  19 books, three lines 224.5–225.5; DraftKings over 224.5 -108 / under -112.
  Separate alternate totals: 920 outcomes, 12 books, 111 lines 186.5–266.5.
  November: 40 standard outcomes per receipt; DraftKings over 220.5 -110
  and over 231.5 -110 respectively. Synthetic over/under/push and EV pass.
  No matched real settlement, forward prediction or calibrated probability.
* **Team total — blocked for publication.** October: 84 standard outcomes,
  10 books, nine lines 108.5–116.5; DraftKings Houston over 110.5 -102 /
  under -118 and San Antonio over 114.5 -105 / under -115. Separate alternate
  team totals: 530 outcomes, seven books, 59 lines 84.5–141.5. November:
  90 standard outcomes per receipt; DraftKings Boston over 113.5 -115 and
  Brooklyn over 114.5 -105. Synthetic team binding, over/under/push and EV
  pass. No matched real settlement, forward prediction or calibration.

For the October receipt, all counted standard and separate alternate outcomes
have integer American prices of magnitude at least 100; all corresponding
market/book updates precede receipt observation. This is receipt-specific, not
an assertion about all sportsbooks. `normalizeNBAGameQuotes` deliberately does
not map the separate `alternate_*` provider markets into modeled quotes; the
broader research path may retain them as research-only.

## Shared gates and blockers for all four

* **Identity:** the shared GAME_LINE evidence admission requires verified
  matchup, both source event IDs, matching teams and candidate tipoff. The
  game bridge now fails closed: plain events and caller/stored proof claims
  cannot verify game identity. Research cards remain visible and unresolved.
  The shared admission gate also rejects game lines until authenticated
  provider-source proof is available; see follow-up below.
  No claim that the three real receipts passed the full website identity workflow.
* **Research/model:** synthetic tests cover same-season/phase team samples,
  history cutoffs, missing possessions, overtime exclusion and joint-score
  consistency. The model requires at least ten qualifying games per team and
  uses possession proxies and an unvalidated scenario distribution. Injury and
  lineup assessment is a separate gate; no numerical injury/rotation impact is
  inferred. Real, as-of, source-bound team history and full injury/rotation
  context for the three target games were not independently replayed.
* **Pricing:** genuine retained quote fields are tested against independent
  expected values, but the paired two-score weights are explicitly synthetic.
  Integer-line pushes and conditional fair odds are verified synthetically.
  No retrospective forecast or real-outcome profitability is invented.
* **Ranking/classification:** `NBA_GAME_LINES_V1` remains UNVALIDATED and
  non-publishable, so game classification is PASS even with synthetic positive
  EV and readiness; website ranking also has independent identity, evidence,
  freshness and NBA -600-or-better price gates. The LOW THRESHOLD table defines
  player-stat thresholds, not game-line thresholds; do not infer one.
* **Freshness/unavailability:** historical quotes are not current. Synthetic
  tests reject stale/future-observed quotes and mismatched identities; retained
  samples also become stale when assessed two hours after observation. The V1
  receipt path fails the entire game-line bundle if any selected market needs
  refresh, even if other markets are fresh. This conservative cross-market
  availability limitation is not bypassed; independent-market continuation
  would require a coordinated contract change.
* **Delivery:** the historical pilot had two actual provider requests, then an
  oversized-response failure. Its historical report describes a subsequent
  read-only recovery and desktop/mobile diagnostic cards, but those examples
  are player cards, not proof of game-line publication. There were zero
  qualified game rankings in the retained market-specific report. No current
  live acquisition-to-Finder-to-outcome verification was performed.
* **Authorization/budget/recovery:** synthetic authorization and cache-only
  recovery checks pass. The actual paid refresh fence remains
  `V1_ACQUISITION_CONSISTENCY_UNPROVEN`; do not bypass it. Isolated Redis budget
  and process-interruption suites skipped: Redis binaries and
  `DEEPSIDE_REDIS_TEST_DIR` were unavailable. No claim of independently verified
  crash recovery, concurrent budget enforcement or production readiness.

## Changes and reproducible checks

`markets.ts` now rejects negative totals and conflicting selected teams and
fails closed for negative/nonfinite/zero-mass scenario weights or invalid
scores. Before the latter fix, a synthetic zero-weight scenario returned
`PRICED` with NaN probabilities and EV; the focused regression failed. This is
an input-integrity fence, not a model or frozen-holdout revision.

`presentationBridge.ts` binds game-only proofs as above. The existing V1 player
bridge test expectation was updated to the effective evaluation-time cutoff,
as requested; player/shared implementation is outside this audit's ownership.
`retainedReceipts.offline.test.ts` pins the three source file hashes and exact
standard quote counts, checks four DraftKings source quotes per event and tests
pricing with explicitly artificial scores. Fetch is stubbed to throw.

Commands run from repository root:

The following read-only independent recount produced the October counts and
timestamp/price checks in the market checklist:

```
node -e 'const fs=require("fs");const f="data/nba-v3/live-market-verification/2026-10-24T00-13-19.899Z/quotes.json",r=JSON.parse(fs.readFileSync(f)),keys=["h2h","spreads","totals","team_totals","alternate_spreads","alternate_totals","alternate_team_totals"];for(const key of keys){let b=new Set(),a=[],updates=[];for(const book of r.data.bookmakers)for(const m of book.markets||[])if(m.key===key){b.add(book.key);updates.push(m.last_update||book.last_update);for(const o of m.outcomes||[])a.push(o);}let ps=a.map(x=>x.point).filter(Number.isFinite);let prices=a.map(x=>x.price);console.log(JSON.stringify({key,books:b.size,outcomes:a.length,lines:new Set(ps).size,min:ps.length?Math.min(...ps):null,max:ps.length?Math.max(...ps):null,validPrices:prices.filter(x=>Number.isInteger(x)&&Math.abs(x)>=100).length,updatesAfterObservation:updates.filter(t=>!Number.isFinite(Date.parse(t))||Date.parse(t)>Date.parse(r.observedAt)).length}));}'
node -e 'const fs=require("fs");for(const y of ["2025","2026"]){const p="data/nba-v2/historical/"+y;const files=fs.readdirSync(p).filter(x=>x.endsWith(".json"));let totals={},events=0,withGame=0;for(const f of files){try{const d=JSON.parse(fs.readFileSync(p+"/"+f));const e=d.data||{};events++;let found=false;for(const b of e.bookmakers||[])for(const m of b.markets||[]){if(["h2h","spreads","totals","team_totals","alternate_spreads","alternate_totals","alternate_team_totals"].includes(m.key)){totals[m.key]=(totals[m.key]||0)+(m.outcomes||[]).length;found=true;}}if(found)withGame++;}catch{}}console.log(y,JSON.stringify({files:files.length,events,withGame,outcomes:totals}));}'
```

The second command counted 158 files in 2025 and 162 in 2026, both with zero
game-market events. Manifest/final-status verification:

```
node -e 'const fs=require("fs");const crypto=require("crypto");let r=JSON.parse(fs.readFileSync("reports/nba-v2/public-history-backfill/report.json")),tot={files:0,correctSummary:0,correctOdds:0,finals:0,teamScores:0,missing:0};for(const x of r.summaryFiles){try{const p=x.season===2025?`data/nba-v2/historical/2025/espn-${x.espnId}.json`:`data/nba-v2/historical/2026/espn-${x.espnId}.json`;const s=fs.readFileSync(x.path),o=fs.readFileSync(p);tot.files++;if(crypto.createHash("sha256").update(s).digest("hex")===x.sha256)tot.correctSummary++;if(crypto.createHash("sha256").update(o).digest("hex")===x.oddsSha256)tot.correctOdds++;const h=JSON.parse(s).header?.competitions?.[0];if(h?.status?.type?.completed)tot.finals++;if(h?.competitors?.length===2&&h.competitors.every(z=>Number.isInteger(Number(z.score))))tot.teamScores++;}catch{tot.missing++;}}console.log(JSON.stringify(tot));'
```

Result: 318 files, 318 matching summary hashes, 318 matching odds hashes, 318
final statuses, 318 two-score records, zero missing.

```
npx vitest run lib/nba/prediction/gameLines/retainedReceipts.offline.test.ts lib/nba/prediction/gameLines/markets.test.ts lib/nba/prediction/gameLines/model.test.ts lib/nba/prediction/gameLines/backtest.test.ts lib/nba/prediction/gameLines/receiptResearch.test.ts lib/nba/prediction/gameLines/recommendations.test.ts lib/nba/prediction/gameLines/quotes.test.ts lib/nba/prediction/gameLines/pipeline.test.ts
```

Result: 8 files / 55 tests passed. After refining the retained-quote expected
probabilities, `npx vitest run lib/nba/prediction/gameLines/retainedReceipts.offline.test.ts lib/nba/prediction/gameLines/markets.test.ts`
passed 2 files / 16 tests.

```
npx vitest run lib/nba/prediction/gameLines/presentationBridge.test.ts lib/nba/presentation/matchup.test.ts lib/nba/evidenceCandidates.test.ts
```

Result: 166 passed, one failed. The existing player V1 replay test expects
`originalInputReproduced: true` but receives `false`; its effective `modelAsOf`
now matches. This shared player-model provenance issue remains unresolved here.

```
npx vitest run lib/nba/prediction/localSlateRecurringAuthorization.test.ts lib/nba/prediction/v1AcquisitionRecovery.test.ts lib/nba/prediction/researchReceipt.test.ts lib/nba/prediction/localSlateSharedBudget.offline.test.ts lib/nba/prediction/localSlateCrashRecovery.test.ts
```

Result: 8 passed, 25 skipped (two Redis-dependent files).

```
npx eslint lib/nba/prediction/gameLines/markets.ts lib/nba/prediction/gameLines/markets.test.ts lib/nba/prediction/gameLines/retainedReceipts.offline.test.ts lib/nba/prediction/gameLines/presentationBridge.ts lib/nba/prediction/gameLines/presentationBridge.test.ts
npx tsc --noEmit --incremental false
```

ESLint passed. TypeScript failed in shared `freshFinderReceipt.ts:121` because
`inputs.modelBinding` is incompatible with the `SportProjection` input index
signature. No shared file was changed to conceal that failure.

All commands in this audit were offline/local; no provider was called, no live
storage changed, and no deployment, subscription, push or merge was performed.

## Provider-event provenance finding (2026-12-18; before fail-closed change)

The original bridge received only plain
`{id, homeTeam, awayTeam, commenceTime}` objects. Its caller in
`lib/ai/agent/runner.ts` gets them from `loadNBAResearchEvents`, whose
`nba:research-events:v1:<date>` cache index contains event fields, not an
authenticated receipt reference. The per-event research cache is also mutable
and does not provide an independently authenticated archive/index binding.
Hashing these supplied values, or computing a new digest of an old local file,
would prove neither provider origin nor linkage to an approved capture.

V1 has stronger, conditional machinery: `readV1AcquisitionHistory` checks the
event claim, purchased index, settled run reference, hash-addressed plan and
receipt, and authoritative ledger settlement; `readV1SingleGameReceipt`
validates the envelope, source body and event. Those checks rely on the
documented trusted-store/archive assumptions. The ordinary bridge invocation
has neither the trusted archive/index dependencies nor a validated run binding;
the Nov. 1 retained JSON and `execution.json` are not V1 archived receipt/index
envelopes. Moreover, shared `NBAProviderMatchupEvent` has no receipt proof and
`NBAMatchup.source` can describe only ESPN. The shared identity gate therefore
cannot revalidate provider provenance after presentation/serialization. A
bridge-only field comparison or caller-supplied digest would not close the gap.

The initial focused `providerProvenance.offline.test.ts` used the genuine Nov. 1 Boston
receipt bytes and explicitly synthetic ESPN scoreboard/team IDs at the original
observation time; it does not assert a real historical ESPN binding. With the
same names/time and an invented 32-character provider event ID, the bridge
returned `VERIFIED` and the shared `nbaResearchIdentityExclusions` returned no
identity exclusions. This establishes unsafe admission, not publication
eligibility. The original desired rejection was an expected failure. The real receipt has not been authenticated as a V1
indexed capture. All network calls were denied in the test.

```
npx vitest run lib/nba/prediction/gameLines/providerProvenance.offline.test.ts --reporter=verbose
npx eslint lib/nba/prediction/gameLines/providerProvenance.offline.test.ts
```

At that checkpoint: 2 passed and 1 expected failure; ESLint passed. See the
subsequent fail-closed results below.

The bridge now keeps both genuine-looking and invented plain events unresolved,
and shared game-line identity admission rejects even a structurally valid
matchup until authenticated provider receipt binding exists. A combined
offline integration run passed 628 tests with one skip, including both
provider-event cases and all four game-line market regressions. These changes
block ranking rather than authenticate the retained receipts.

Follow-up requires coordination on the shared runner, matchup/evidence contract
and consumer: supply a trusted server-side capture reference, authenticate the
index/run/plan/receipt (and settlement as required) against protected storage,
bind exact event, teams, times and candidate quote, and retain/revalidate the
provider-source proof at identity admission. Missing or untrusted evidence must
remain unresolved; stale/current and publication gates must remain independent.
