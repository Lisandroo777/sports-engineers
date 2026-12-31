# NBA Pick Presentation Contract

This namespace consumes upstream candidate values and a six-tier decision. It does not compute model tiers, prices, or rankings. It enforces publication authorization independently of supplied tier labels.

`buildPickPresentation` copies identity, source tier decisions, quotes, season context, and evidence without mutating its input. Publication requires explicit `publicationEligibility` metadata matching the reviewed model authorization in `lib/nba/publication.ts`, including probability and EV validation with review evidence references. Unknown models and missing metadata fail closed. No production NBA model is currently authorized; V1 and game-line V1 are unvalidated, and V2 remains research-only without changes to its frozen sources.

Unauthorized candidates have disposition `RESEARCH_ONLY`, null approved probability/EV metrics, and explicitly named `researchEstimates.unvalidatedProbability`, `unvalidatedModelProbability`, and `unvalidatedEvPercent`. These estimates remain diagnostics, never qualification evidence. Source tier decisions are retained for audit but do not grant publication, and unauthorized tier badges are hidden by the cards. Authorized candidates also need finite probability/EV metrics; NUKE additionally requires score exactly 100 and valid NBA American odds of -600 or better.

Missing odds remain `pricing.state: 'UNPRICED'`. Missing tier decisions or evidence produce `RESEARCH_ONLY`. An authorized source `PASS` remains `PASS`. Cards additionally require current verified pricing and a verified supported season phase. Final NBA selection and client-result filtering independently reject unauthorized rows, including stored or spoofed tiers. Positive UI tests use an explicitly reviewed test-only model registration; they do not authorize a production model.

Game-line markets are `MONEYLINE`, `SPREAD`, `TOTAL`, and `TEAM_TOTAL`. Their support here describes card shape only; it does not claim that any upstream model or data source can produce a market.

The requested sort is descriptive. Pass authoritative candidate ID orders from the upstream BEST, MOST LIKELY, or BEST VALUE selectors in `upstreamRankings`, keyed by that sort mode. Only the matching mode is applied. Without it, input order is preserved and `sortStatus` is `SOURCE_ORDER`. Unlisted IDs remain in their original relative order. No local probability, EV, tier score, or other metric is used to sort.

An empty input yields `NO_QUALIFIED_PICKS`; no placeholder pick or PASS card is synthesized. PASS inputs are omitted by default and included only when `includePasses` is true.