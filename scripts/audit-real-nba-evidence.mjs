import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = `${root}reports/nba-v2/live-pilot-results-2026-11-01`;
globalThis.fetch = async () => { throw new Error('Offline evidence replay: network forbidden'); };
installLocalTypeScriptLoader();
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
    if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
  }
  return nextResolve(specifier, context);
} });
const { buildNBAResearchPresentation } = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');
const { compactNBAResearchDelivery } = await import('../lib/nba/researchDelivery.ts');
const session = JSON.parse(readFileSync(`${directory}/saved-session.json`, 'utf8'));
const seen = new Set();
const pool = session.candidates.filter(candidate => {
  const key = `${candidate.gameId}|${candidate.player}|${candidate.marketKey}`;
  if ((candidate.nbaSeasonalAnalysis?.researchScore ?? 0) < 75 || seen.has(key)) return false;
  seen.add(key); return true;
});
const gameIds = [...new Set(pool.map(candidate => candidate.gameId))];
const selected = gameIds.flatMap(gameId => {
  const games = pool.filter(candidate => candidate.gameId === gameId);
  return [...new Set(games.map(candidate => candidate.marketKey))].flatMap(market => games.filter(candidate => candidate.marketKey === market).slice(0, 4)).slice(0, 12);
});
const inspected = selected.map(candidate => ({ candidateId: candidate.candidateId, player: candidate.player,
  gameId: candidate.gameId, market: candidate.marketKey, line: candidate.line, side: candidate.direction,
  book: candidate.book, odds: candidate.odds, score: candidate.nbaSeasonalAnalysis.researchScore,
  facts: (candidate.nbaResearchEvidence?.context.evidence ?? []).filter(entry => entry.state === 'AVAILABLE'
    && ['FACT', 'DERIVED'].includes(entry.kind)).map(entry => ({ id: entry.id, group: entry.correlationGroup,
    value: entry.value, direction: entry.direction, reliability: entry.reliability,
    measured: entry.sample?.measured, freshness: entry.sourceRefs.map(source => source.freshness) })),
}));
const replayAt = session.generatedAt;
const realNow = Date.now;
let historical;
let historicalDelivery;
try {
  Date.now = () => Date.parse(replayAt);
  historical = buildNBAResearchPresentation(session, session.queryIntent, []);
  historicalDelivery = compactNBAResearchDelivery({ reply: `Historical replay of purchased NBA evidence at ${replayAt}; prices are not current.`,
    results: [], closestMisses: [], toolTrace: [], researchSessionId: null, nbaPresentation: historical,
    meta: { sport: 'nba', date: session.date, historicalReplay: true, replayAt } });
} finally { Date.now = realNow; }
const current = buildNBAResearchPresentation(session, session.queryIntent, []);
for (const entry of inspected) {
  const card = historical.picks.find(pick => pick.candidateId === entry.candidateId);
  entry.supportingCategories = [...new Set((card?.researchEvidence ?? [])
    .filter(evidence => evidence.supportable === true && evidence.stance === 'SUPPORTING')
    .map(evidence => evidence.category))];
  entry.historicalQualified = historical.researchRankings.some(row => row.candidateId === entry.candidateId);
}
const counts = presentation => {
  const result = {};
  for (const row of presentation.researchRankingExclusions ?? []) for (const reason of row.reasons) result[reason] = (result[reason] ?? 0) + 1;
  return result;
};
const report = { inspectedAt: new Date().toISOString(), inspectedCount: inspected.length, inspected,
  historicalReplay: { label: 'HISTORICAL REPLAY ONLY: original saved timestamp, not current odds', at: replayAt,
    candidateCount: historical.picks.length, rankings: historical.researchRankings, exclusions: counts(historical) },
  current: { rankings: current.researchRankings, exclusions: counts(current) }, providerRequests: 0 };
writeFileSync(`${directory}/evidence-audit.json`, JSON.stringify(report, null, 2));
writeFileSync(`${directory}/historical-research-result.json`, JSON.stringify(historicalDelivery, null, 2));
console.log(JSON.stringify({ inspected: inspected.length, historicalRankings: historical.researchRankings.length,
  currentRankings: current.researchRankings.length, examples: inspected.slice(0, 2), historicalExclusions: counts(historical),
  currentExclusions: counts(current), providerRequests: 0 }, null, 2));