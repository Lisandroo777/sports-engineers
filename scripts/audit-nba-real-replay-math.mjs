import fs from 'node:fs';

const reportPath = 'reports/nba-v2/real-run-2026-11-28T06-42-14.720Z/real-finder-report.json';
const sourceReport = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const candidates = sourceReport.session?.candidates ?? [];

function impliedAmerican(odds) {
  if (!Number.isInteger(odds) || odds === 0) return null;
  return odds > 0 ? 100 / (odds + 100) : -odds / (-odds + 100);
}
function fairAmerican(probability) {
  if (!Number.isFinite(probability) || probability <= 0 || probability >= 1) return null;
  return Math.round(probability >= 0.5 ? -100 * probability / (1 - probability) : 100 * (1 - probability) / probability);
}
function ev(outcomes, direction, odds) {
  if (!outcomes || !Number.isInteger(odds) || odds === 0) return null;
  const win = outcomes[direction];
  const loss = outcomes[direction === 'over' ? 'under' : 'over'];
  if (!Number.isFinite(win) || !Number.isFinite(loss)) return null;
  const payout = odds > 0 ? odds / 100 : 100 / -odds;
  return (win * payout - loss) * 100;
}

const paired = new Map();
for (const candidate of candidates) {
  const key = JSON.stringify([candidate.playerId, candidate.market, candidate.line, candidate.book]);
  if (!paired.has(key)) paired.set(key, {});
  paired.get(key)[candidate.side] = candidate;
}
let pairedCount = 0;
const noVigByPair = new Map();
for (const [key, sides] of paired) {
  if (!sides.over || !sides.under) continue;
  const overImp = impliedAmerican(sides.over.odds);
  const underImp = impliedAmerican(sides.under.odds);
  if (overImp == null || underImp == null) continue;
  pairedCount += 2;
  noVigByPair.set(key, { over: overImp / (overImp + underImp), under: underImp / (overImp + underImp) });
}

const rows = [];
for (const candidate of candidates) {
  const prediction = candidate.nbaPrediction;
  const probabilities = prediction?.probabilities;
  const odds = candidate.odds;
  const validProbabilities = probabilities && [probabilities.over, probabilities.under, probabilities.push]
    .every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    && Math.abs(probabilities.over + probabilities.under + probabilities.push - 1) <= 1e-8;
  const evPercent = validProbabilities ? ev(probabilities, candidate.side, odds) : null;
  const modelProbability = validProbabilities ? probabilities[candidate.side] : null;
  const pairKey = JSON.stringify([candidate.playerId, candidate.market, candidate.line, candidate.book]);
  const noVig = noVigByPair.get(pairKey)?.[candidate.side] ?? null;
  const edge = modelProbability != null && noVig != null ? (modelProbability - noVig) * 100 : null;
  rows.push({
    candidateId: candidate.candidateId,
    player: candidate.player,
    market: candidate.market,
    line: candidate.line,
    side: candidate.side,
    sportsbook: candidate.book,
    odds,
    probabilities: validProbabilities ? probabilities : null,
    fairAmericanOdds: modelProbability == null ? null : fairAmerican(modelProbability),
    sportsbookImpliedProbability: impliedAmerican(odds),
    noVigSameLineProbability: noVig,
    evPercent,
    probabilityEdgePercent: edge,
    projection: candidate.projection,
    uncertainty: candidate.uncertainty,
    quoteStatus: prediction?.quoteStatus ?? 'UNAVAILABLE',
    validationStatus: prediction?.validationStatus ?? 'UNVALIDATED',
  });
}

const withProbabilities = rows.filter(row => row.probabilities != null).length;
const withEV = rows.filter(row => row.evPercent != null).length;
const withEdge = rows.filter(row => row.probabilityEdgePercent != null).length;
const uniqueOpportunities = new Set(rows.map(row => JSON.stringify([row.player, row.market, row.line, row.side]))).size;
const report = {
  schema: 'deepside-nba-real-replay-math/1',
  replayOnly: true,
  publishedAsCurrent: false,
  recommendationEligible: false,
  source: reportPath,
  replayClock: 'Original 2026-11-28 receipt timestamps; no live freshness rewrite',
  candidates: candidates.length,
  counts: {
    withProbabilities,
    withEV,
    withEdge,
    withFairOdds: rows.filter(row => row.fairAmericanOdds != null).length,
    withNoVigSameLineProbability: rows.filter(row => row.noVigSameLineProbability != null).length,
    exactTwoWaySportsbookPairs: Math.round(pairedCount / 2),
    distinctPlayerMarketLineSide: uniqueOpportunities,
  },
  remainingCalibrationBlockers: [
    'Frozen pregame predictions do not yet have independent completed-game outcomes.',
    'Out-of-sample calibration bins are not independently reviewed or approved.',
    'Exact sportsbook-contract settlement and push handling require auditable completed-history receipts.',
    'Historical source authenticity and bookmaker timestamp integrity remain unverified.',
    'No probability calibration, tier thresholds or publication policy is approved.',
  ],
  rows,
};
const out = 'reports/nba-v2/real-replay-math-2026-11-28.json';
fs.mkdirSync('reports/nba-v2', { recursive: true });
fs.writeFileSync(out, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ out, counts: report.counts, candidates: candidates.length, providerRequests: 0 }, null, 2));
