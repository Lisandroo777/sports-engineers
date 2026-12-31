import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGET, sha256, auditSavedPlayerPoints } from './isolated-nba-test-safety.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = resolve(root, '.cache/nba-paid-response-audit');
const execution = JSON.parse(readFileSync(resolve(root, 'reports/AGENT_3A_CONTROLLED_EXECUTION_RESULT.json')));
const originalPath = resolve(execution.localEvidenceDirectory, 'original-response.json');
const original = readFileSync(originalPath);
const saved = JSON.parse(original);
const bundlePath = resolve(directory, 'identity-sources.json');
const normalize = name => name.toLowerCase().replace(/[.']/g, '').replace(/\s+/g, ' ').trim();

if (process.argv[2] === '--capture-free-evidence') {
  const receipts = [];
  const get = async path => {
    const url = new URL(path);
    assert.ok(url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password);
    assert.ok(url.origin === 'https://site.api.espn.com'
      && /^\/apis\/site\/v2\/sports\/basketball\/nba\/(teams\/(8|20)\/roster|summary)$/.test(url.pathname)
      || url.origin === 'https://site.web.api.espn.com'
      && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+$/.test(url.pathname));
    if (url.pathname.endsWith('/summary')) url.searchParams.set('event', TARGET.gameId);
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(10000), headers: { accept: 'application/json' } });
    assert.ok(response.ok && !response.redirected, 'PUBLIC_EVIDENCE_UNAVAILABLE');
    const body = await response.text();
    receipts.push({ url: url.href, observedAt: new Date().toISOString(), sha256: sha256(body), body });
    return JSON.parse(body);
  };
  const rosters = [];
  for (const id of [8, 20]) rosters.push(await get(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${id}/roster`));
  const names = [...new Set(saved.data.bookmakers.flatMap(book => book.markets.flatMap(market => market.outcomes.map(row => row.description))))];
  const candidates = rosters.flatMap(roster => roster.athletes ?? []).filter(athlete => {
    const name = normalize(athlete.fullName ?? athlete.displayName ?? '');
    return names.some(quoted => normalize(quoted) === name || normalize(quoted).split(' ').slice(0, 2).join(' ') === name.split(' ').slice(0, 2).join(' '));
  });
  for (const athlete of candidates) await get(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${athlete.id}`);
  await get('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(bundlePath, JSON.stringify({ originalSHA256: sha256(original), receipts }, null, 2), { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ status: 'PUBLIC_IDENTITY_EVIDENCE_CAPTURED', freeRequests: receipts.length, sportsbookRequests: 0 }));
} else {
  assert.equal(process.argv[2], '--offline');
  globalThis.fetch = async () => { throw new Error('OFFLINE_NETWORK_DENIED'); };
  const bundle = JSON.parse(readFileSync(bundlePath));
  assert.equal(sha256(original), bundle.originalSHA256);
  for (const row of bundle.receipts) assert.equal(sha256(row.body), row.sha256, 'SOURCE_DIGEST_MISMATCH');
  const rosters = bundle.receipts.filter(row => row.url.includes('/roster')).map(row => JSON.parse(row.body));
  const profiles = bundle.receipts.filter(row => row.url.includes('/athletes/')).map(row => JSON.parse(row.body));
  const targetSummary = JSON.parse(bundle.receipts.find(row => row.url.includes('/summary?')).body);
  const result = auditSavedPlayerPoints(saved.data, { rosters, profiles, targetSummary });
  const now = Date.now();
  const freshRows = result.verified.filter(row => {
    const timestamp = Date.parse(row.originalTimestamp);
    return timestamp <= now && now - timestamp <= 300000;
  });
  const hook = installLocalTypeScriptLoader();
  let currentNormalizedQuotes;
  try {
    const { normalizeNBAResearchReceipt } = await import('../lib/nba/prediction/researchReceipt.ts');
    currentNormalizedQuotes = normalizeNBAResearchReceipt({ observedAt: saved.observedAt, regions: ['us', 'us2'],
      requestedMarkets: ['player_points'], data: result.filtered }, { id: TARGET.eventId, tipoff: TARGET.providerTipoff,
      homeTeam: TARGET.home, awayTeam: TARGET.away }, { marketIds: ['player_points'], sides: ['over', 'under'], ranking: 'BEST' }, now);
  } finally { hook.deregister(); }
  const report = { status: 'OFFLINE_IDENTITY_AUDIT_ONLY', auditedAt: new Date(now).toISOString(),
    originalSHA256: sha256(original), originalObservedAt: saved.observedAt, sourcesObservedAfterAcquisition: true,
    eventVerified: result.eventVerified, identities: result.identities, verifiedQuotes: result.verified,
    quarantinedQuotes: result.quarantined, verifiedQuoteCount: result.verified.length,
    quarantinedQuoteCount: result.quarantined.length, currentFreshQuoteCount: freshRows.length,
    existingNormalizerCurrentEligibleCount: currentNormalizedQuotes.length,
    modelCandidatesEvaluated: 0, researchCards: 0, supportedProbabilities: 0, validatedRecommendations: 0,
    rankingModes: { BEST: 'UNAVAILABLE_NOT_EVALUATED', MOST_LIKELY: 'UNAVAILABLE_NOT_EVALUATED', BEST_VALUE: 'UNAVAILABLE_NOT_EVALUATED' },
    replayStatus: 'No as-of model/history/context inputs were retained by the stopped run. New identity receipts do not backfill acquisition-time evidence. Stale original prices cannot be made current by replay.',
    additionalSportsbookRequests: 0, additionalCredits: 0 };
  writeFileSync(resolve(directory, 'identity-audit.json'), JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ ...report, verifiedQuotes: undefined, quarantinedQuotes: undefined }, null, 2));
}
assert.equal(sha256(readFileSync(originalPath)), sha256(original), 'ORIGINAL_RESPONSE_CHANGED');