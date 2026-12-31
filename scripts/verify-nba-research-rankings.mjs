import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';

const base = new URL(process.env.NBA_RANKINGS_BASE ?? 'http://127.0.0.1:3032');
const output = fileURLToPath(new URL('../reports/nba-v2/', import.meta.url));
const date = '2026-10-30';
const sessionId = '12345678-1234-4234-8234-123456789abc';
const pageEndpoint = '/api/nba/research/rankings';
const scopeSource = await readFile(new URL('../lib/nba/fullSlateScope.ts', import.meta.url), 'utf8');
const scopeLiteral = scopeSource.match(/NBA_FULL_SLATE_MARKETS = (\[[\s\S]*?\]) as const/);
assert.ok(scopeLiteral, 'Shared full-slate market declaration must be available');
const markets = JSON.parse(scopeLiteral[1].replaceAll("'", '"'));
assert.equal(markets.length, 12);
const games = Array.from({ length: 12 }, (_, index) => ({
  gameId: `fixture-game-${index + 1}`, eventId: (index + 1).toString(16).padStart(32, '0'),
  matchup: `Synthetic Away ${index + 1} @ Synthetic Home ${index + 1}`,
  estimatedCredits: markets.length * 2, refreshMarkets: [...markets],
  markets: markets.map(id => ({ id, state: 'MISSING', needsRefresh: true })),
}));
const planFixture = { date, planToken: 'a'.repeat(64), markets, regions: ['us', 'us2'],
  scheduledGames: games.length, matchedGames: games.length, estimatedRequests: games.length,
  estimatedCredits: games.length * markets.length * 2, maxCredits: games.length * markets.length * 2,
  maxGames: games.length, complete: true, requiresConfirmation: true, unmatched: [], games };
const report = {
  startedAt: new Date().toISOString(), base: base.origin, status: 'running',
  verification: 'Synthetic offline browser fixtures only. No live provider or production validation proof.',
  limitations: ['Real cache was previously verified absent; this run does not verify a real research pipeline.',
    'Twelve-game discovery and 288-credit cost are mocked plan contracts, not live schedule/provider evidence.',
    'Null player IDs exercise PlayerHeadshot initials fallback; no real photo or player identity is fabricated.'],
  expectedOutputs: ['reports/nba-v2/research-rankings-desktop.png', 'reports/nba-v2/research-rankings-mobile.png'],
  checks: [], screenshots: [], mockedRequests: [], blockedRequests: [], errors: [],
  console: [], requestFailures: [], diagnostics: [], allowedDevSockets: [],
};

function candidate(candidateId, name, score, quoteStatus = 'CURRENT') {
  return {
    candidateId, disposition: 'RESEARCH_ONLY', tierDecision: null,
    subject: { kind: 'PLAYER_PROP', gameId: 'fixture-game',
      player: { id: null, name, team: 'Fixture Team' },
      market: { key: 'player_points', label: 'Points', side: 'over', line: 20.5 } },
    scoreSource: 'SHARED_RESEARCH_ANALYZER',
    researchQuality: { sampleSize: 10, historySampleSize: 10, independentSignals: 3,
      evidenceCoverage: 50, dataQuality: 70, trapRisk: 20, uncertainty: 3,
      injuryStatus: 'UNKNOWN', roleStatus: 'UNKNOWN', reasons: ['Synthetic fixture quality only.'] },
    publicationEligibility: { modelVersion: 'NBA_MODEL_V1', validationStatus: 'UNVALIDATED',
      publishable: false, probabilityValidated: false, evValidated: false, evidenceRefs: [],
      reason: 'Synthetic fixture; no reviewed probability or EV authorization.' },
    pricing: { state: 'PRICED', sportsbook: 'Fixture Book', americanOdds: -110, quoteStatus,
      quoteTimestamp: new Date().toISOString() },
    metrics: { trueProbability: null, modelProbability: null, evPercent: null, researchScore: score, tierScore: null },
    season: { phase: 'REGULAR', certainty: 'VERIFIED', reason: null },
    researchEvidence: [
      ...['HISTORY', 'PROJECTION', 'OPPONENT'].map(category => ({ id: `${candidateId}-${category}`,
        category, source: 'Synthetic browser fixture', supportable: true,
        detail: `Synthetic ${category.toLowerCase()} evidence; not real player statistics.`,
        observedAt: null, stance: 'SUPPORTING' })),
      { id: `${candidateId}-counter`, category: 'RESEARCH', source: 'Synthetic browser fixture',
        detail: 'Synthetic counter-case: history cannot establish a validated prediction.', observedAt: null, stance: 'COUNTER' },
    ],
    missing: ['Synthetic history only; lineup and predictive calibration unverified.'],
  };
}

function chatFixture() {
  const picks = [candidate('fixture-c', 'Fixture Guard C', 75),
    candidate('fixture-stale', 'Fixture Stale Guard', 90, 'STALE'),
    candidate('fixture-a', 'Fixture Guard A', 86),
    candidate('fixture-weak', 'Fixture Weak Guard', 65),
    candidate('fixture-missing-score', 'Fixture Unscored Guard', null),
    candidate('fixture-b', 'Fixture Guard B', 81)];
  return {
    reply: 'Synthetic research fixture. No real player statistics or validated betting recommendations.',
    results: [], closestMisses: [], toolTrace: [], researchSessionId: sessionId, nbaV2Diagnostics: [],
    nbaPresentation: { schemaVersion: 'deepside-nba-pick-presentation/1', outcome: 'RESEARCH_ONLY',
      requestedSort: 'BEST', sortStatus: 'SOURCE_ORDER', picks, recommendedCandidateIds: [],
      delivery: { totalCandidates: picks.length, returnedCandidates: picks.length } },
    meta: { sport: 'nba', date, gamesFound: games.length, gamesScheduled: games.length, propsFound: picks.length,
      booksFound: 1, candidatesFound: picks.length, researchComplete: true, slateComplete: true,
      delivery: { researchTotal: 50, researchReturned: 3, researchSessionId: sessionId,
        researchPageEndpoint: pageEndpoint, researchHasMore: true } },
  };
}

function savedCandidates() {
  return Array.from({ length: 50 }, (_, index) => candidate(`saved-${String(index + 1).padStart(2, '0')}`,
    `Synthetic Saved Guard ${String(index + 1).padStart(2, '0')}`, 86 - index * 11 / 49));
}

async function check(name, action) {
  try {
    await action();
    report.checks.push({ name, status: 'passed' });
  } catch (error) {
    report.checks.push({ name, status: 'failed', error: error.message });
    throw error;
  }
}

async function serverReady() {
  assert.ok(['http:', 'https:'].includes(base.protocol), 'BASE must use HTTP or HTTPS');
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'BASE must be loopback; remote servers are not allowed');
  await new Promise((resolve, reject) => {
    const socket = createConnection({ host: base.hostname.replace(/^\[|\]$/g, ''),
      port: Number(base.port || (base.protocol === 'https:' ? 443 : 80)) });
    socket.setTimeout(5000);
    socket.once('connect', () => { socket.destroy(); resolve(); });
    socket.once('timeout', () => { socket.destroy(); reject(new Error('Connection timed out')); });
    socket.once('error', reject);
  });
}

async function runViewport(browser, name, viewport) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const chats = [];
  const unexpected = [];
  const plans = [];
  const pages = [];
  await context.addInitScript(() => { localStorage.clear(); sessionStorage.clear(); });
  await context.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url());
    const requestId = url.searchParams.get('id');
    if (url.host === base.host && url.pathname === '/_next/hmr' && requestId
      && url.protocol === (base.protocol === 'https:' ? 'wss:' : 'ws:')) {
      report.allowedDevSockets.push({ viewport: name, kind: 'local-next-hmr-debug-channel', url: socket.url() });
      const server = socket.connectToServer();
      server.onMessage(() => {});
      return;
    }
    report.blockedRequests.push({ viewport: name, kind: 'websocket', url: socket.url() });
    socket.close();
  });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const entry = { viewport: name, path, method: request.method() };
    if (url.origin !== base.origin) {
      report.blockedRequests.push({ ...entry, kind: 'external', host: url.hostname });
      return route.abort();
    }
    if (path === '/api/ai/chat' && request.method() === 'POST') {
      chats.push(request.postDataJSON());
      report.mockedRequests.push(entry);
      return route.fulfill({ status: 200, json: chatFixture() });
    }
    if (path === '/api/nba/research/plan' && request.method() === 'POST') {
      plans.push(request.postDataJSON());
      report.mockedRequests.push({ ...entry, body: request.postDataJSON(), synthetic: true });
      return route.fulfill({ status: 200, json: planFixture });
    }
    if (path === pageEndpoint && request.method() === 'POST') {
      const body = request.postDataJSON();
      pages.push(body);
      report.mockedRequests.push({ ...entry, body, synthetic: true });
      const expected = { researchSessionId: sessionId, date, page: pages.length, pageSize: 20 };
      if (JSON.stringify(body) !== JSON.stringify(expected) || pages.length > 3) {
        unexpected.push({ ...entry, body });
        return route.fulfill({ status: 400, json: { error: 'Unexpected synthetic paging scope' } });
      }
      const picks = savedCandidates().slice((body.page - 1) * 20, body.page * 20);
      return route.fulfill({ status: 200, json: { researchSessionId: sessionId, date,
        page: body.page, pageSize: 20, exactTotal: 50, returned: picks.length,
        hasMore: body.page < 3, nextPage: body.page < 3 ? body.page + 1 : null,
        nbaPresentation: { ...chatFixture().nbaPresentation, picks } } });
    }
    if (path === '/api/nba/schedule' && request.method() === 'GET') {
      report.mockedRequests.push(entry);
      return route.fulfill({ status: 200, json: { data: games.map((game, index) => ({ id: game.gameId,
        gameTime: `${date}T23:30:00Z`, completed: false, status: 'Scheduled',
        homeTeam: { id: `fixture-home-${index}`, displayName: `Synthetic Home ${index + 1}` },
        awayTeam: { id: `fixture-away-${index}`, displayName: `Synthetic Away ${index + 1}` } })) } });
    }
    if (path.startsWith('/api/') || path === '/api' || path === '/_next/image') {
      if (path === '/api/ai/chat' || path === '/api/nba/research/plan') unexpected.push(entry);
      report.blockedRequests.push({ ...entry, kind: 'local-api-or-image-proxy' });
      return route.fulfill({ status: 503, json: { error: 'Unavailable in offline rankings harness', data: [] } });
    }
    const staticAsset = path.startsWith('/_next/static/')
      || /\.(?:png|jpe?g|webp|gif|svg|ico|woff2?|ttf)$/.test(path);
    if (request.method() === 'GET' && ((request.isNavigationRequest() && path === '/ai') || staticAsset)) {
      return route.continue();
    }
    report.blockedRequests.push({ ...entry, kind: 'unapproved-local' });
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  page.on('console', message => report.console.push({ viewport: name, type: message.type(), text: message.text() }));
  page.on('requestfailed', request => report.requestFailures.push({ viewport: name,
    url: request.url(), resourceType: request.resourceType(), error: request.failure()?.errorText }));
  page.on('pageerror', error => report.errors.push({ viewport: name, message: error.message }));
  try {
    await page.goto(`${base.origin}/ai?sport=nba&date=${date}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await check(`${name}: hydration completes before automatic AI submission`, async () => {
      await page.getByRole('tab', { name: 'AI Research', exact: true }).waitFor();
      await page.waitForFunction(expectedDate => Object.values(sessionStorage).some(value => {
        try {
          const saved = JSON.parse(value);
          return saved.sport === 'NBA' && saved.date === expectedDate && saved.query === '' && Array.isArray(saved.conversation);
        } catch { return false; }
      }), date);
    });
    await check(`${name}: automatic prompt discovers mocked 12-game 288-credit plan before chat`, async () => {
      await page.getByPlaceholder('Ask anything...', { exact: true }).fill('best NBA plays today');
      await page.getByRole('button', { name: 'Search', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: 'Confirm full-slate research', exact: true });
      await dialog.waitFor();
      assert.deepEqual(plans, [{ date }]);
      assert.equal(chats.length, 0);
      assert.match(await dialog.innerText(), /all 12 NBA games/);
      assert.match(await dialog.innerText(), /288 Odds API credits/);
      assert.equal(await dialog.locator('li').count(), 12);
      for (const game of games) assert.ok((await dialog.innerText()).includes(game.matchup));
      const response = page.waitForResponse(item => new URL(item.url()).pathname === '/api/ai/chat' && item.request().method() === 'POST');
      await dialog.getByRole('button', { name: 'Confirm & research', exact: true }).evaluate(button => { button.click(); button.click(); });
      await response;
    });
    const rankings = page.getByRole('region', { name: 'Research Rankings', exact: true });
    const validated = page.getByRole('heading', { name: 'Validated Picks', exact: true });
    const empty = page.getByRole('status', { name: 'No qualified picks', exact: true });
    await rankings.waitFor();
    await empty.waitFor();
    await check(`${name}: double confirmation sends one mocked approval with every game and exact shared markets`, async () => {
      assert.equal(chats.length, 1);
      assert.deepEqual(chats[0].refreshApproval, { sport: 'nba', date, maxCredits: 288, maxGames: 12,
        selectedGameIds: games.map(game => game.gameId), planToken: planFixture.planToken });
      assert.deepEqual(chats[0].context.nbaResearchFilter.marketIds, markets);
      assert.equal(chats[0].context.date, date);
      assert.equal(chats[0].messages.at(-1).content, 'best NBA plays today');
      assert.deepEqual(plans, [{ date }]);
      assert.deepEqual(unexpected, []);
      assert.equal(await page.getByRole('dialog', { name: 'Confirm full-slate research', exact: true }).count(), 0);
    });
    await check(`${name}: scores 86/81/75 rank; weak 65, stale 90 and unscored remain excluded`, async () => {
      const rows = rankings.locator('[data-research-candidate-id]');
      assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-research-candidate-id'))),
        ['fixture-a', 'fixture-b', 'fixture-c']);
      for (const [index, score] of [86, 81, 75].entries()) {
        assert.ok(await rows.nth(index).isVisible());
        assert.match(await rows.nth(index).innerText(), new RegExp(`${score}/100`));
        assert.match(await rows.nth(index).innerText(), /Fixture Guard [ABC]/);
        assert.match(await rows.nth(index).innerText(), /Quote current/);
        assert.match(await rows.nth(index).innerText(), /Synthetic history/);
        assert.match(await rows.nth(index).innerText(), /Risk:/);
        assert.match(await rows.nth(index).innerText(), /Sample 10.*Data quality 70\/100.*3 independent signals/);
        const avatar = rows.nth(index).locator('div.rounded-full').filter({ hasText: /^FG$/ });
        assert.equal(await avatar.count(), 1, 'PlayerHeadshot initials fallback must render');
        assert.ok(await avatar.isVisible());
        assert.equal(await rows.nth(index).locator('img').count(), 0, 'Synthetic players must not use real photos');
      }
      assert.equal(await rankings.locator('[data-research-candidate-id="fixture-weak"]').count(), 0);
      assert.equal(await rankings.locator('[data-research-candidate-id="fixture-stale"]').count(), 0);
      assert.equal(await rankings.locator('[data-research-candidate-id="fixture-missing-score"]').count(), 0);
    });
    await check(`${name}: research and empty validated results coexist without betting claims`, async () => {
      assert.ok(await rankings.isVisible());
      assert.ok(await validated.isVisible());
      assert.ok(await empty.isVisible());
      const text = await rankings.innerText();
      assert.match(text, /UNVALIDATED RESEARCH/);
      assert.match(text, /not win probability/i);
      assert.match(text, /Not approved betting recommendations/);
      assert.doesNotMatch(text, /\b(?:NUKE|ELITE|SHARP|EDGE|LEAN|PASS)\b|\d+(?:\.\d+)?%|official betting tier|true probability|model probability|EV percent/i);
      assert.equal(await page.getByRole('region', { name: 'Qualified picks', exact: true }).count(), 0);
      assert.match(await empty.innerText(), /No qualified picks found/);
      const diagnostics = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Research Diagnostics' }) });
      assert.equal(await diagnostics.count(), 1);
      assert.equal(await diagnostics.evaluate(node => node.open), false);
      assert.equal(await page.locator('article[data-candidate-id]:visible').count(), 0);
      assert.equal(await rankings.locator('details[open]').count(), 0);
      await diagnostics.locator(':scope > summary').click();
      for (const player of ['Fixture Weak Guard', 'Fixture Stale Guard', 'Fixture Unscored Guard']) {
        assert.ok((await diagnostics.innerText()).includes(player), `${player} must remain in diagnostics`);
      }
      await diagnostics.locator(':scope > summary').click();
    });
    await check(`${name}: full-page screenshot contains both result sections without horizontal overflow`, async () => {
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Horizontal overflow');
      const bounds = await page.locator('[data-nba-presentation]').evaluate(node => {
        const research = node.querySelector('[aria-label="Research Rankings"]');
        const heading = [...node.querySelectorAll('h2')].find(item => item.textContent === 'Validated Picks');
        const status = node.querySelector('[aria-label="No qualified picks"]');
        return [research, heading, status].map(item => {
          const rect = item.getBoundingClientRect();
          return { top: rect.top + scrollY, bottom: rect.bottom + scrollY, width: rect.width, height: rect.height };
        });
      });
      assert.ok(bounds.every(rect => rect.width > 0 && rect.height > 0));
      assert.ok(bounds[0].bottom <= bounds[1].top + 1);
      assert.ok(bounds[1].bottom <= bounds[2].top + 1);
      const presentation = page.locator('[data-nba-presentation]');
      const captureHeight = Math.ceil((await presentation.boundingBox()).height + 250);
      await page.setViewportSize({ width: viewport.width, height: Math.max(viewport.height, captureHeight) });
      await presentation.scrollIntoViewIfNeeded();
      const filename = `research-rankings-${name}.png`;
      await page.screenshot({ path: `${output}/${filename}`, fullPage: true, animations: 'disabled' });
      report.screenshots.push({ viewport: name, path: `reports/nba-v2/${filename}`, fullPage: true,
        sections: ['Research Rankings', 'Validated Picks', 'No qualified picks'], bounds,
        captureViewport: page.viewportSize(), interactionViewport: viewport });
      await page.setViewportSize(viewport);
    });
    await check(`${name}: compact three-row state browses saved pages with global ranks and no refresh`, async () => {
      assert.equal(await rankings.locator('[data-research-candidate-id]').count(), 3);
      const chatCount = chats.length;
      const planCount = plans.length;
      await rankings.getByRole('button', { name: 'Browse all 50 saved research candidates', exact: true }).click();
      for (const pageNumber of [1, 2, 3]) {
        if (pageNumber > 1) await rankings.getByRole('button', { name: 'Next saved page', exact: true }).click();
        await rankings.getByText(`Page ${pageNumber} · 50 currently eligible`, { exact: true }).waitFor();
        const rows = rankings.locator('[data-research-candidate-id]');
        const offset = (pageNumber - 1) * 20;
        const expected = savedCandidates().slice(offset, offset + 20);
        assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-research-candidate-id'))),
          expected.map(pick => pick.candidateId));
        for (const [index, pick] of expected.entries()) {
          assert.ok((await rows.nth(index).innerText()).includes(`#${offset + index + 1} ${pick.subject.player.name}`));
          assert.ok((await rows.nth(index).innerText()).includes(`${pick.metrics.researchScore}/100`));
        }
        assert.equal(await rankings.getByRole('button', { name: 'Previous saved page', exact: true }).isDisabled(), pageNumber === 1);
      }
      assert.ok(await rankings.getByRole('button', { name: 'Next saved page', exact: true }).isDisabled());
      assert.deepEqual(pages, [1, 2, 3].map(page => ({ researchSessionId: sessionId, date, page, pageSize: 20 })));
      assert.equal(chats.length, chatCount);
      assert.equal(plans.length, planCount);
      assert.deepEqual(unexpected, []);
      assert.equal(report.blockedRequests.filter(entry => entry.viewport === name && entry.kind === 'external').length, 0);
      report.diagnostics.push({ viewport: name, synthetic: true, initialEligible: 3,
        excluded: ['fixture-weak', 'fixture-stale', 'fixture-missing-score'], savedTotal: 50,
        pagesVerified: [1, 2, 3], chatRequests: chats.length, planRequests: plans.length,
        avatars: 'PlayerHeadshot initials fallback only; real photos not verified' });
    });
  } catch (error) {
    report.diagnostics.push({ viewport: name, state: await page.evaluate(() => ({
      url: location.href, readyState: document.readyState, sessionStorage: { ...sessionStorage },
      scripts: [...document.scripts].filter(node => node.src).map(node => ({ src: node.src, type: node.type })),
      tabs: [...document.querySelectorAll('[role="tab"]')].map(node => ({ text: node.textContent, selected: node.getAttribute('aria-selected') })),
      inputs: [...document.querySelectorAll('input')].map(node => ({ placeholder: node.placeholder, value: node.value, disabled: node.disabled })),
    })).catch(() => null) });
    report.errors.push({ viewport: name, message: error.message, snapshot: await page.locator('body').ariaSnapshot().catch(() => 'Unavailable') });
    throw error;
  } finally {
    await context.close();
  }
}

let browser;
try {
  await mkdir(output, { recursive: true });
  try {
    await serverReady();
  } catch (error) {
    report.status = 'blocked';
    throw new Error(`Server unavailable at ${base.origin}; no browser checks ran and no server was started: ${error.message}`);
  }
  const { chromium } = await import('/private/tmp/deepside-browser-check/node_modules/playwright-core/index.mjs');
  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  for (const [name, viewport] of [['desktop', { width: 1440, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    try { await runViewport(browser, name, viewport); } catch (error) {
      if (!report.errors.some(entry => entry.viewport === name)) report.errors.push({ viewport: name, message: error.message });
    }
  }
  assert.equal(report.errors.length, 0, 'Browser errors occurred; see results JSON');
  assert.equal(report.screenshots.length, 2, 'Both desktop and mobile outputs are required');
  report.status = 'passed';
} catch (error) {
  if (report.status !== 'blocked') report.status = 'failed';
  report.errors.push({ message: error.message });
  process.exitCode = report.status === 'blocked' ? 2 : 1;
} finally {
  try { await browser?.close(); } catch (error) {
    report.errors.push({ message: `Browser cleanup failed: ${error.message}` });
    report.status = 'failed';
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(`${output}/research-rankings-results.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ status: report.status, checks: report.checks, screenshots: report.screenshots,
    errors: report.errors, results: 'reports/nba-v2/research-rankings-results.json' }, null, 2));
}