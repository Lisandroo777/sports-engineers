# NBA Browser Readiness: Phase 4

## Scope and result

PASS for deterministic candidate-component browser rendering on desktop and mobile. This is not a production prediction, athlete-photo delivery, authentication, or full Next application certification.

Candidate identity:

```text
/private/tmp/deepside-nba-nfl-preview-20261113
```

The candidate is a filesystem snapshot, not a Git worktree. The existing main-workspace presentation browser test was inspected but not run unchanged: it expects an older card contract, including publication behavior incompatible with this candidate's stricter registry. Instead, an isolated Vite build imports the actual candidate cards, headshot resolver, desktop sidebar, mobile navigation, CSS, publication rules, and research rankers without modifying them. No user-facing application page was added.

## Observed browser results

| Check | Desktop | Mobile |
| --- | --- | --- |
| Viewport | 1440 x 1000 | 390 x 844 |
| Rendered card instances | 14 | 14 |
| Decoded card image elements | 13 | 13 |
| Image intrinsic dimensions | 1254 x 1254 | 1254 x 1254 |
| Image rendered dimensions | 44 x 44 | 44 x 44 |
| Document/body scroll width | 1440 / 1440 | 390 / 390 |
| Overflowing main/card/heading elements | 0 | 0 |
| Unhandled page errors | 0 | 0 |
| Application API requests | 0 | 0 |
| Unmatched external page requests | 0 | 0 |
| Intercepted image requests served locally | 1 | 1 |
| Failed-image fallback | Initials, 44 x 44 | Initials, 44 x 44 |

Fourteen instances represent repeated views of seven synthetic candidates: three Best Evidence rows, two Most Likely rows, two Best Value rows, and seven Watchlist rows. They are not fourteen distinct predictions. Browser assertions and screenshot inspection confirmed readable market/line/book/odds text, wrapped mobile sort controls, and no horizontal page/card overflow at these sizes.

Navigation retained DeepSide AI, Games, Research Lab, Matchups, and Picks; the sidebar also retained Settings and System Health. No Players, Saved, or Alerts navigation entries were introduced. The mobile drawer opens and closes, and the bottom navigation has the same five main entries. Destination routes and access control were not exercised by this static harness.

## Exact fixtures and metric gates

All fixture identities, quotes, evidence, hashes, availability, and model provenance are synthetic UI contract inputs. The fixture clock is fixed at 2026-11-16T12:00:00.000Z; synthetic tipoff is two hours later. No synthetic source metadata is asserted to be authentic ESPN evidence.

- `supported-a`: Points over 24.5, Fixture Book -110, provisional probability 61.0%, provisional EV 8.2%.
- `supported-b`: same market/price, provisional probability 57.0%, provisional EV 12.3%.
- `blocked-provenance`: replay mismatch; probability and EV remain unavailable despite supplied numeric values.
- `stale`: quote timestamp ten minutes old; excluded from current rankings, saved price visibly labeled not current, probability and EV withheld.
- `unpriced`: no sportsbook/price; probability and EV withheld.
- `forged-validation`: payload claims validated/publishable NUKE status and supplies 99.9% probability and 88.8% EV. The unchanged publication registry rejects it: zero qualified picks, RESEARCH_ONLY tier, and blank validated probability/EV/edge fields.
- `game-spread`: Fixture Home -3.5 spread, Fixture Book -110; market formatting verified with validated metrics withheld.

Best Evidence order was blocked-provenance, supported-a, supported-b. Most Likely reordered to supported-a, supported-b; Best Value reordered to supported-b, supported-a. Both sorts excluded unsupported estimates. The blocked candidate can still rank by evidence completeness, which is explicitly not win probability. Supported provisional estimates appear only with UNVALIDATED, not-calibrated, not-a-recommendation labels.

The production registry authorizes no validated NBA probability/EV publication in this candidate. No registry entry or gate was changed or mocked. The fixtures exercise the existing provisional UI predicate, not actual model replay or the upstream authenticity of a prediction.

## Image evidence and safety

No authentic athlete photograph is available in the candidate public assets. ESPN headshot requests for the synthetic player ID were fulfilled inside Playwright with the existing local DeepSide logo bitmap. Its SHA-256 is `6379315ad975bd5b14c75d1472825b3d691c222191d4700140c466e892462f6e`; size is 591739 bytes. This proves image decoding, dimensions, and rendering only, not athlete identity or remote CDN availability. A second render deliberately denies the image and verifies the unchanged initials fallback, with no broken image in the tested card.

Build and static-server children receive an allowlisted environment, no inherited credentials, and a preload denying outbound fetch and sockets. Vite env-file loading is disabled. Browser contexts are fresh with service workers blocked; all application API paths are intercepted, unknown external requests aborted, and the image fixture fulfilled locally. Chrome uses background-networking disable flags and a non-loopback DNS denial rule. No provider API, live storage, paid network, or environment secret was accessed by this QA harness.

The loopback server serves only fixture artifacts, identity JSON, and the local bitmap. It does not import server/provider code. Source hashes are checked against disk before and after the browser run. Existing frontend/model/gate files remain unchanged. Neither the existing port 3159 preview nor either Next build output was used.

## Reproduction and artifacts

Run from any directory; the runner uses the explicit candidate root and child cwd:

```sh
node /private/tmp/deepside-nba-nfl-preview-20261113/scripts/nba-browser-readiness/run.cjs build
node /private/tmp/deepside-nba-nfl-preview-20261113/scripts/nba-browser-readiness/run.cjs serve
node /private/tmp/deepside-nba-nfl-preview-20261113/scripts/nba-browser-readiness/run.cjs browser
```

The serve command is foreground and must run in a separate terminal; stop it afterward. The browser runner uses the already-installed Playwright runtime under /private/tmp/deepside-browser-tooling and system Google Chrome. The runner closes Chrome after completion. The temporary server from this QA run was stopped.

Evidence directory:

```text
/private/tmp/deepside-nba-nfl-preview-20261113/.cache/nba-browser-readiness/
  identity.json
  results.json
  desktop-viewport.png
  desktop-full.png
  desktop-rankings.png
  desktop-watchlist.png
  desktop-image-fallback.png
  mobile-viewport.png
  mobile-full.png
  mobile-rankings.png
  mobile-watchlist.png
  mobile-navigation.png
  mobile-image-fallback.png
```

Use the ordinary viewport screenshots to inspect fixed navigation. Tall section/full-page screenshots can place fixed navigation over the stitched capture and are not separate evidence of persistent content occlusion. The mobile navigation capture waits for the opening transition to settle.

Identity JSON records the candidate root and SHA-256 hashes for nine owning source files. The card component hash is `0a138556d23b7afafcc2a54b57af301c69920614cfd6daf0ac9cfe812a8cbdf1`. Results JSON records both viewport measurements, image details, fixture gate results, navigation entries, screenshot paths, PASS, and unchanged source hashes. This report is stored in the main workspace; harness and screenshot artifacts remain in the explicit candidate snapshot.

## Remaining limits

No concrete frontend bug was established in this scoped run; no existing frontend or model code was edited. Authentic athlete portraits, live quotes/predictions, full Next route composition, authentication/private destination access, pagination, and actual API response handling remain outside this fixture-render certification. The synthetic future-event/quote clock does not demonstrate current real-world sportsbook availability.