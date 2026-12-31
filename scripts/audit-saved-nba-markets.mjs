import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = `${root}reports/nba-v2/live-pilot-results-2026-11-01`;
globalThis.fetch = async () => { throw new Error('Offline market audit: network forbidden'); };
installLocalTypeScriptLoader();
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
    const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
    if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
  }
  return nextResolve(specifier, context);
} });
const { NBA_RESEARCH_MARKETS, nbaMarketAvailability } = await import('../lib/nba/researchMarkets.ts');
const { NBA_VERIFIED_RESEARCH_MARKETS } = await import('../lib/nba/prediction/researchReceipt.ts');
const { NBA_FULL_SLATE_MARKETS } = await import('../lib/nba/fullSlateScope.ts');
const { buildNBAResearchPresentation } = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');
const session = JSON.parse(readFileSync(`${directory}/saved-session.json`, 'utf8'));
const realNow = Date.now;
let historical;
try {
  Date.now = () => Date.parse(session.generatedAt);
  historical = buildNBAResearchPresentation(session, session.queryIntent, []);
} finally { Date.now = realNow; }
const current = buildNBAResearchPresentation(session, session.queryIntent, []);
const rankings = new Set(historical.researchRankings.map(row => row.candidateId));
const exclusions = new Map(historical.researchRankingExclusions.map(row => [row.candidateId, row.reasons]));
const markets = NBA_RESEARCH_MARKETS.map(entry => {
  const candidates = session.candidates.filter(row => row.marketKey === entry.candidateKey);
  const research = session.nbaPresentationResearch.filter(row => row.subject.market.key === entry.id);
  const records = [...candidates, ...research];
  const reasons = {};
  for (const row of records) for (const reason of exclusions.get(row.candidateId) ?? []) reasons[reason] = (reasons[reason] ?? 0) + 1;
  const history = research.filter(row => row.researchEvidence?.some(evidence => evidence.category === 'DESCRIPTIVE_HISTORY'
    && /\d+ completed/.test(evidence.detail) && !/unavailable/i.test(evidence.detail)));
  const ranked = candidates.filter(row => rankings.has(row.candidateId)).length;
  assert.ok(records.every(row => rankings.has(row.candidateId) || exclusions.has(row.candidateId)), `Unaccounted market ${entry.id}`);
  return { id: entry.id, candidateKey: entry.candidateKey, connection: entry.connection,
    verifiedQuoteContract: NBA_VERIFIED_RESEARCH_MARKETS.includes(entry.id),
    automaticFullSlate: NBA_FULL_SLATE_MARKETS.includes(entry.id),
    savedScoredCandidates: candidates.length, savedResearchQuotes: research.length,
    exactDescriptiveHistory: history.length, unavailableDescriptiveHistory: research.length - history.length,
    historicalRankings: ranked, currentRankings: 0, exclusionReasons: reasons,
    classification: records.length ? ranked ? 'OBSERVED_RANKED_RESEARCH_ONLY' : 'OBSERVED_EXCLUDED_RESEARCH_ONLY'
      : NBA_VERIFIED_RESEARCH_MARKETS.includes(entry.id) ? 'NOT_OBSERVED_IN_SAVED_PURCHASE' : 'UNSUPPORTED_QUOTE_CONTRACT',
    blocker: nbaMarketAvailability(entry) };
});
assert.equal(session.candidates.length, 958);
assert.equal(session.nbaPresentationResearch.length, 6478);
assert.equal(historical.researchRankings.length, 231);
assert.equal(current.researchRankings.length, 0);
assert.equal(markets.reduce((sum, row) => sum + row.savedScoredCandidates, 0), 958);
assert.equal(markets.reduce((sum, row) => sum + row.savedResearchQuotes, 0), 6478);
const report = { auditedAt: new Date().toISOString(), replayAt: session.generatedAt,
  scope: 'Saved actual receipts/session only; no discovery, providers, Redis or model changes',
  candidates: 958, researchQuotes: 6478, totalPresentationRecords: historical.picks.length,
  historicalRankings: 231, currentRankings: 0, qualifiedBets: current.recommendations.length,
  catalogMarkets: markets.length, observedQuoteMarkets: markets.filter(row => row.savedResearchQuotes).length,
  unsupportedQuoteContracts: markets.filter(row => !row.verifiedQuoteContract).length,
  verifiedButNotObserved: markets.filter(row => row.verifiedQuoteContract && !row.savedResearchQuotes).length,
  providerRequests: 0, markets };
writeFileSync(`${directory}/all-market-qualification.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify({ ...report, markets: markets.map(({ id, savedScoredCandidates, savedResearchQuotes,
  exactDescriptiveHistory, historicalRankings, classification }) => ({ id, savedScoredCandidates, savedResearchQuotes,
  exactDescriptiveHistory, historicalRankings, classification })) }, null, 2));