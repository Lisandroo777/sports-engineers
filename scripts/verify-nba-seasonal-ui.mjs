import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { createConnection } from 'node:net';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installLocalTypeScriptLoader, WORKSPACE } from './verify-nba-seasonal-research.mjs';

const base = new URL(process.env.SEASONAL_UI_BASE ?? 'http://127.0.0.1:3034');
const output = fileURLToPath(new URL('../reports/nba-v2/', import.meta.url));
const date = '2026-11-01';
const report = {
  startedAt: new Date().toISOString(), base: base.origin, status: 'running',
  verification: 'Synthetic offline shared-analyzer and browser contract verification only; no live providers or production authorization.',
  checks: [], screenshots: [], mockedRequests: [], blockedRequests: [], errors: [],
};

async function check(name, action) {
  try {
    await action();
    report.checks.push({ name, status: 'passed' });
  } catch (error) {
    report.checks.push({ name, status: 'failed', error: error.message });
    throw error;
  }
}

async function buildFixture() {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = () => { throw new Error('Network forbidden while building synthetic seasonal evidence'); };
  const loader = installLocalTypeScriptLoader();
  const directoryLoader = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith(pathToFileURL(`${WORKSPACE}/`).href)) {
        const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
        if (candidate.href.startsWith(pathToFileURL(`${WORKSPACE}/`).href) && existsSync(fileURLToPath(candidate))) {
          return nextResolve(candidate.href, context);
        }
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const [{ buildNBASeasonalResearch }, { analyzePickCandidate }, { buildNBAResearchPresentation }, rankings] = await Promise.all([
      import('../lib/nba/seasonalResearch.ts'), import('../lib/ai/eliteResearchFilter.ts'),
      import('../lib/nba/prediction/gameLines/presentationBridge.ts'), import('../lib/nba/researchRankings.ts'),
    ]);
    const now = new Date().toISOString();
    const targetTipoff = new Date(Date.now() + 3600000).toISOString();
    const logs = (count, season, variable = false) => Array.from({ length: count }, (_, index) => ({
      gameId: `synthetic-${season}-${index}`, season, phase: 'REGULAR',
      date: new Date(Date.UTC(season - 1, season === 2027 ? 9 : 2, 29 - index)).toISOString(),
      opponent: 'Synthetic Opponent', opponentAbbreviation: 'SYN', homeAway: 'home', result: 'W',
      stats: { points: variable ? (index % 2 ? 60 : 0) : 20, minutes: 30 },
    }));
    const records = [];
    const proofs = [];
    for (const scenario of ['stable', 'weak', 'stale']) {
      const candidateId = `seasonal-${scenario}`;
      const player = `Synthetic ${scenario === 'stable' ? 'Seasonal' : scenario === 'weak' ? 'Weak' : 'Stale'} Guard`;
      const line = scenario === 'weak' ? 29.5 : 5.5;
      const seasonal = buildNBASeasonalResearch({ playerId: 990000001, playerName: player, market: 'points',
        targetSeason: 2027, targetPhase: 'REGULAR', targetTipoff, currentTeamId: 990001,
        logs: logs(3, 2027, scenario === 'weak'), priorLogs: logs(40, 2026, scenario === 'weak'),
        expectedMinutes: 30, contextAsOf: now, roleStatus: 'STABLE', injuryStatus: 'AVAILABLE',
        rosterChange: 'UNKNOWN', coachingChange: 'UNKNOWN',
        roleEvidence: ['Synthetic observed stable rotation workload; not a provider receipt.'],
        opponentEvidence: ['Synthetic measured opponent context; not real team statistics.'],
      });
      const observations = seasonal.provenance.records.flatMap(cohort => cohort.observations);
      const hitRate = 100 * observations.filter(row => row.stat > line).reduce((sum, row) => sum + row.weight, 0);
      const input = { candidateId, sport: 'nba', playerId: seasonal.playerId, player, market: 'points', line,
        direction: 'over', isAlternate: false, projection: seasonal.expectedStat,
        projectionUncertainty: seasonal.statUncertainty, historicalRates: [hitRate], sampleSize: 40,
        oddsAmerican: -110, marketFairProbability: null, matchupAvailable: true, usageAvailable: true,
        roleKnown: true, gameContextAvailable: true, opponentPersonnelAvailable: false,
        marketConfirmationAvailable: false, statusKnown: true, lastUpdatedAt: now, requiredMarketSupported: true };
      const analysis = analyzePickCandidate(input);
      const source = { id: 'synthetic-context', provider: 'SYNTHETIC', url: 'https://fixture.invalid/opponent',
        recordId: null, publishedAt: null, updatedAt: now, fetchedAt: now, freshness: 'FRESH' };
      const contextEvidence = [{ id: 'synthetic-opponent', kind: 'DERIVED', state: 'AVAILABLE', metric: 'opponent',
        value: 30, units: 'points', detail: 'Synthetic measured opponent context, not real statistics.', direction: 'HELPS',
        directionBasis: 'Synthetic above-baseline observation', markets: ['points'], reliability: 'HIGH',
        reliabilityReasons: [], sourceRefs: [source], sample: null, missingReasons: [], dependencyIds: [], correlationGroup: 'OPPONENT' }];
      records.push({ candidateId, rank: records.length + 1, playerId: seasonal.playerId, teamId: 990001, player,
        team: 'Synthetic Team', opponent: 'Synthetic Opponent', gameId: 'synthetic-game', market: 'Points', marketKey: 'player_points',
        line, direction: 'over', book: 'Synthetic Book', odds: -110, availableBooks: 1,
        projection: seasonal.expectedStat, projectionUncertainty: seasonal.statUncertainty, edge: analysis.edge,
        l5Rate: hitRate, l10Rate: hitRate, l20Rate: hitRate, seasonRate: hitRate,
        researchScore: analysis.researchScore, signalAgreement: analysis.signalAgreement, signalsAvailable: analysis.signalsAvailable,
        evidenceCoverage: analysis.evidenceCoverage, priceFreshness: 'FRESH', priceCurrent: true,
        trueProbability: null, modelProbability: null, evPercent: null, priceEdgePercent: null, playerEdgePercent: null,
        breakEvenProbability: analysis.breakEvenProbability, isAlternate: false, dataQuality: analysis.dataQuality, trapRisk: analysis.trapRisk,
        qualification: 'REJECT', eliteQualified: false, valueQualified: false, rejectionReasons: [], grade: null, priceGrade: null,
        projectedRange: null, bestAlternateLine: null, howItLoses: ['Synthetic history cannot establish a calibrated win probability.'],
        evidenceBoard: [], outlierDependencePercent: null, position: 'G', historicalHitRate: hitRate, sampleSize: 3,
        projectionReliability: 'HIGH', crossBookThreshold: null, marketMovement: null, outlierAnalysis: null,
        roleContext: { requirement: 'Synthetic stable role', status: 'STABLE', confidence: 'HIGH', workloadTrend: 'STABLE', reasons: [] },
        opponentContext: null, injuryContext: { status: 'AVAILABLE' }, nbaInjuryEvidence: 'AVAILABLE', weatherContext: null,
        retrievedAt: scenario === 'stale' ? new Date(Date.now() - 360000).toISOString() : now,
        pickTier: null, tierScore: null, tierReason: null, tierRequirementsPassed: [], tierRequirementsFailed: [],
        nbaPrediction: { modelVersion: 'NBA_MODEL_V1', validationStatus: 'UNVALIDATED', sampleSize: 3,
          targetSeason: 2027, targetPhase: 'REGULAR', expectedStat: seasonal.expectedStat, statUncertainty: seasonal.statUncertainty,
          quoteStatus: 'CURRENT', asOf: now, contextEvidence, contextMissing: [], reasons: ['Synthetic context only; no verified provider evidence.'] },
        nbaSeasonalResearch: seasonal,
        nbaSeasonalAnalysis: { ...analysis, seasonalEvidence: seasonal, eliteQualified: false, valueQualified: false,
          researchQualified: false, qualification: 'REJECT', trueProbability: null, evPercent: null,
          modelVersion: seasonal.version, validationStatus: 'UNVALIDATED' },
      });
      proofs.push({ scenario, input, analysis, seasonal });
    }
    const session = { sport: 'nba', date, queryIntent: 'Synthetic NBA seasonal props', generatedAt: now, candidates: records,
      gameCandidates: [], modeledGames: [], toolMeta: { gamesFound: 1, gamesScheduled: 1, propsFound: 3, booksFound: 1,
        candidatesFound: 3, eliteFound: 0, cached: true, dataFreshnessSeconds: 0, budgetLimited: false } };
    const snapshot = structuredClone(session);
    const presentation = buildNBAResearchPresentation(session, 'NBA seasonal props', []);
    await check('actual seasonal module, shared score, bridge metadata and ranking gates', () => {
      assert.deepEqual(session, snapshot);
      const stable = proofs[0];
      assert.ok(stable.analysis.researchScore >= 80 && stable.analysis.researchScore <= 90, `Expected 85ish shared score, received ${stable.analysis.researchScore}`);
      assert.ok(stable.analysis.dataQuality > 75);
      assert.equal(stable.seasonal.provenance.inputOrigin, 'CALLER_SUPPLIED');
      assert.equal(stable.seasonal.provenance.sourceVerified, false);
      assert.equal(stable.seasonal.currentGames, 3);
      assert.equal(stable.seasonal.priorGames, 40);
      assert.equal(stable.seasonal.eligibleForResearch, true);
      assert.ok(stable.seasonal.eligibilityProof.contextFresh);
      assert.deepEqual(presentation.researchRankings.map(row => row.candidateId), ['seasonal-stable']);
      assert.equal(presentation.researchRankings[0].researchScore, stable.analysis.researchScore);
      assert.equal(presentation.researchRankings[0].label, 'UNVALIDATED EARLY-SEASON RESEARCH');
      assert.ok(proofs[1].analysis.researchScore < 75);
      assert.ok(presentation.researchRankingExclusions.find(row => row.candidateId === 'seasonal-weak').reasons.some(reason => /WATCH band/.test(reason)));
      assert.ok(presentation.researchRankingExclusions.find(row => row.candidateId === 'seasonal-stale').reasons.some(reason => /Quote timestamp/.test(reason)));
      assert.deepEqual(presentation.recommendations, []);
      assert.deepEqual(presentation.recommendedCandidateIds, []);
      for (const pick of presentation.picks) {
        assert.equal(pick.scoreSource, 'SHARED_RESEARCH_ANALYZER');
        assert.equal(pick.disposition, 'RESEARCH_ONLY');
        assert.equal(pick.publicationEligibility.publishable, false);
        assert.equal(pick.metrics.trueProbability, null);
        assert.equal(pick.metrics.modelProbability, null);
        assert.equal(pick.metrics.evPercent, null);
        assert.equal(pick.researchEstimates.unvalidatedProbability, null);
        assert.equal(pick.researchEstimates.unvalidatedModelProbability, null);
        assert.equal(pick.researchEstimates.unvalidatedEvPercent, null);
      }
      const quality = presentation.picks.find(pick => pick.candidateId === 'seasonal-stable').researchQuality;
      assert.equal(quality.seasonal.currentSeason, 2027);
      assert.equal(quality.seasonal.priorSeason, 2026);
      assert.ok(Math.abs(quality.seasonal.weightedEffectiveSampleSize - stable.seasonal.effectiveSampleSize) < 1e-9);
    });
    for (const pick of presentation.picks) pick.subject.player.id = null;
    assert.deepEqual(rankings.nbaResearchRankingSummary(presentation.picks).map(row => row.candidateId), ['seasonal-stable']);
    report.pipeline = { synthetic: true, derivation: 'buildNBASeasonalResearch -> analyzePickCandidate -> buildNBAResearchPresentation -> shared ranking gate',
      displayIdentity: 'Internal synthetic numeric ID is removed for initials-only browser presentation; no player photo or identity claim.',
      proofs, presentation };
    return { reply: 'Synthetic seasonal research demo only. No real provider statistics or approved betting recommendations.',
      results: [], closestMisses: [], toolTrace: [], researchSessionId: '12345678-1234-4234-8234-123456789abc',
      nbaPresentation: presentation, nbaV2Diagnostics: [], meta: { sport: 'nba', date, ...session.toolMeta,
        researchComplete: true, slateComplete: true } };
  } finally {
    directoryLoader.deregister();
    loader.deregister();
    globalThis.fetch = originalFetch;
  }
}

async function serverReady() {
  assert.ok(['http:', 'https:'].includes(base.protocol));
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname), 'Only a loopback production preview is allowed');
  assert.ok(!base.username && !base.password && base.pathname === '/' && !base.search && !base.hash, 'BASE must be an origin without credentials');
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: base.hostname.replace(/^\[|\]$/g, ''), port: Number(base.port || (base.protocol === 'https:' ? 443 : 80)) });
    socket.setTimeout(3000);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Connection timed out')); });
    socket.once('error', reject);
  });
}

async function runViewport(browser, name, viewport, fixture) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const chats = [];
  await context.addInitScript(() => { localStorage.clear(); sessionStorage.clear(); });
  await context.routeWebSocket('**/*', socket => {
    report.blockedRequests.push({ viewport: name, kind: 'websocket', url: socket.url() });
    socket.close();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const entry = { viewport: name, method: request.method(), path: url.pathname };
    if (url.origin !== base.origin) {
      report.blockedRequests.push({ ...entry, kind: 'external', host: url.hostname });
      return route.abort();
    }
    if (url.pathname === '/api/ai/chat' && request.method() === 'POST') {
      chats.push(request.postDataJSON());
      report.mockedRequests.push(entry);
      return route.fulfill({ status: 200, json: fixture });
    }
    if (url.pathname === '/api/nba/schedule' && request.method() === 'GET') {
      report.mockedRequests.push(entry);
      return route.fulfill({ status: 200, json: { data: [{ id: 'synthetic-game', gameTime: new Date(Date.now() + 3600000).toISOString(),
        completed: false, status: 'Scheduled', homeTeam: { id: null, displayName: 'Synthetic Home' },
        awayTeam: { id: null, displayName: 'Synthetic Away' } }] } });
    }
    if (url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname === '/_next/image') {
      report.blockedRequests.push({ ...entry, kind: 'local-api-or-image-proxy' });
      return route.fulfill({ status: 503, json: { error: 'Blocked in synthetic seasonal UI verifier', data: [] } });
    }
    const asset = url.pathname.startsWith('/_next/static/') || /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf)$/.test(url.pathname);
    if (request.method() === 'GET' && (asset || (request.isNavigationRequest() && url.pathname === '/ai'))) return route.continue();
    report.blockedRequests.push({ ...entry, kind: 'unapproved-local' });
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('pageerror', error => report.errors.push({ viewport: name, message: error.message }));
  try {
    await page.goto(`${base.origin}/ai?sport=nba&date=${date}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await check(`${name}: production hydration and Custom cached research request`, async () => {
      await page.getByRole('tab', { name: 'AI Research', exact: true }).waitFor();
      await page.waitForFunction(expectedDate => Object.values(sessionStorage).some(value => {
        try { const saved = JSON.parse(value); return saved.sport === 'NBA' && saved.date === expectedDate && saved.query === '' && Array.isArray(saved.conversation); }
        catch { return false; }
      }), date);
      await page.getByRole('tab', { name: 'Custom Research', exact: true }).click();
      assert.equal(await page.getByRole('tab', { name: 'Custom Research', exact: true }).getAttribute('aria-selected'), 'true');
      const response = page.waitForResponse(item => new URL(item.url()).pathname === '/api/ai/chat' && item.request().method() === 'POST');
      await page.getByRole('button', { name: 'Research this NBA slate', exact: true }).click();
      await response;
      assert.equal(chats.length, 1);
      assert.equal(chats[0].refreshApproval, undefined);
      assert.equal(chats[0].context.date, date);
      assert.ok(chats[0].context.nbaResearchFilter);
      assert.equal(await page.getByRole('dialog', { name: 'Confirm full-slate research', exact: true }).count(), 0);
    });
    const region = page.getByRole('region', { name: 'Research Rankings', exact: true });
    await region.waitFor();
    const row = region.locator('[data-research-candidate-id="seasonal-stable"]');
    const quality = fixture.nbaPresentation.picks.find(pick => pick.candidateId === 'seasonal-stable').researchQuality;
    await check(`${name}: actual shared score, seasonal cohorts, weights and uncertainty render honestly`, async () => {
      assert.deepEqual(await region.locator('[data-research-candidate-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-research-candidate-id'))), ['seasonal-stable']);
      const text = await row.innerText();
      assert.ok(text.includes(`${report.pipeline.proofs[0].analysis.researchScore}/100`));
      assert.match(text, /Source research score/);
      assert.match(text, /UNVALIDATED EARLY-SEASON RESEARCH/);
      assert.match(text, /Current 2026-2027 REGULAR: 3 games; baseline 2025-2026 REGULAR: 40 games/);
      assert.ok(text.includes(`Weighting: current ${(quality.seasonal.currentWeight * 100).toFixed(1)}%, baseline ${(quality.seasonal.priorWeight * 100).toFixed(1)}%`));
      assert.ok(text.includes(`heuristic stat uncertainty ${quality.seasonal.statUncertainty.toFixed(1)}`));
      assert.ok(text.includes(`Data quality ${quality.dataQuality}/100`));
      assert.match(text, /Continuity: roster unknown, coaching unknown, role stable; availability available/);
      assert.match(text, /not calibrated win probability or an official tier/);
      assert.match(text, /source is not independently verified/);
      assert.doesNotMatch(text, /\b(?:ELITE|NUKE|SHARP|EDGE|LEAN)\b|true probability|model probability|EV percent/i);
      const percentageLines = text.split('\n').filter(line => /\d+(?:\.\d+)?%/.test(line));
      assert.equal(percentageLines.length, 1);
      assert.match(percentageLines[0], /^Weighting:/);
      assert.equal(await row.locator('img').count(), 0);
      await page.getByRole('status', { name: 'No qualified picks', exact: true }).waitFor();
      assert.equal(await page.getByRole('region', { name: 'Qualified picks', exact: true }).count(), 0);
    });
    await check(`${name}: weak and stale evidence stays diagnostic, not ranked`, async () => {
      const diagnostics = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Research Diagnostics' }) });
      assert.equal(await diagnostics.count(), 1);
      await diagnostics.locator(':scope > summary').click();
      for (const candidateId of ['seasonal-weak', 'seasonal-stale']) {
        const card = diagnostics.locator(`[data-candidate-id="${candidateId}"]`);
        await card.waitFor();
        assert.equal(await card.getAttribute('data-tier'), 'RESEARCH_ONLY');
        assert.equal(await card.locator('[data-seasonal-research]').count(), 1);
        assert.equal(await region.locator(`[data-research-candidate-id="${candidateId}"]`).count(), 0);
        const numbers = await card.locator('dl dd').allTextContents();
        assert.ok(numbers.every(value => !/\d/.test(value)), 'Diagnostic probability, EV, edge and official score must be suppressed');
      }
      assert.match(await diagnostics.locator('[data-candidate-id="seasonal-stale"]').innerText(), /Verified price unavailable/);
      await diagnostics.locator(':scope > summary').click();
      assert.equal(await diagnostics.evaluate(node => node.open), false);
    });
    await check(`${name}: responsive layout and real screenshot`, async () => {
      await row.scrollIntoViewIfNeeded();
      assert.ok(await row.isVisible());
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), 'Horizontal overflow');
      const bounds = await row.boundingBox();
      assert.ok(bounds && bounds.width > 0 && bounds.height > 0);
      assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= viewport.width + 1);
      const summary = row.locator('[data-seasonal-research]');
      assert.ok(await summary.isVisible());
      const clipped = await summary.locator('p').evaluateAll(nodes => nodes.some(node => node.scrollWidth > node.clientWidth + 1));
      assert.equal(clipped, false, 'Seasonal summary text clipped');
      const filename = `seasonal-research-${name}.png`;
      await page.screenshot({ path: `${output}/${filename}`, fullPage: true, animations: 'disabled' });
      report.screenshots.push({ viewport: name, path: `reports/nba-v2/${filename}`, fullPage: true, bounds, interactionViewport: viewport });
    });
    assert.equal(report.blockedRequests.filter(entry => entry.viewport === name && entry.path === '/api/nba/research/plan').length, 0, 'Cached Custom workflow must not request paid planning');
  } catch (error) {
    report.errors.push({ viewport: name, message: error.message, snapshot: await page.locator('body').ariaSnapshot().catch(() => 'Unavailable') });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  const fixture = await buildFixture();
  if (process.argv.includes('--proof-only')) {
    report.status = 'proof-only';
  } else {
    try { await serverReady(); }
    catch (error) { report.status = 'blocked'; throw new Error(`Server unavailable or disallowed at ${base.origin}; no screenshots created and no server started: ${error.message}`); }
    await mkdir(output, { recursive: true });
    let playwright;
    try { playwright = await import('playwright-core'); }
    catch { playwright = await import('/private/tmp/deepside-browser-check/node_modules/playwright-core/index.mjs'); }
    browser = await playwright.chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
    for (const [name, viewport] of [['desktop', { width: 1440, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
      await runViewport(browser, name, viewport, fixture);
    }
    assert.equal(report.errors.length, 0, 'Browser errors occurred');
    assert.equal(report.screenshots.length, 2);
    report.status = 'passed';
  }
} catch (error) {
  if (report.status !== 'blocked') report.status = 'failed';
  report.errors.push({ message: error.message });
  process.exitCode = report.status === 'blocked' ? 2 : 1;
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  await mkdir(output, { recursive: true });
  await writeFile(`${output}/seasonal-research-results.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ status: report.status, checks: report.checks, screenshots: report.screenshots,
    score: report.pipeline?.proofs[0].analysis.researchScore, errors: report.errors,
    results: 'reports/nba-v2/seasonal-research-results.json' }, null, 2));
}