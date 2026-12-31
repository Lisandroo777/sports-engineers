import nativeAssert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const base = 'http://localhost:3031';
const output = fileURLToPath(new URL('../reports/nba-v2/', import.meta.url));
const date = '2026-10-30';
const report = {
  startedAt: new Date().toISOString(), base, verification: 'Mocked browser workflows only; no live provider verification.',
  status: 'running', checks: [], screenshots: [], mockedRequests: [], blockedRequests: [], errors: [],
  assertions: { passed: 0, failed: 0 }, diagnostics: [],
};
const assert = Object.fromEntries(['ok', 'equal', 'deepEqual', 'match'].map(method => [method, (...args) => {
  try {
    nativeAssert[method](...args);
    report.assertions.passed += 1;
  } catch (error) {
    report.assertions.failed += 1;
    throw error;
  }
}]));
const verify = assert;
const markets = ['h2h', 'spreads', 'totals', 'team_totals', 'player_points', 'player_rebounds',
  'player_assists', 'player_threes', 'player_points_rebounds_assists', 'player_points_rebounds',
  'player_points_assists', 'player_rebounds_assists'];
const games = Array.from({ length: 12 }, (_, index) => ({
  gameId: String(401909900 + index), eventId: (index + 1).toString(16).padStart(32, '0'),
  matchup: `Fixture Away ${index + 1} at Fixture Home ${index + 1}`,
  commenceTime: `${date}T23:30:00Z`, estimatedCredits: 24, refreshMarkets: markets, markets: [],
}));
const plan = {
  date, planToken: 'f'.repeat(64), estimatedCredits: 288, games, markets, regions: ['us', 'us2'],
  scheduledGames: 12, matchedGames: 12, estimatedRequests: 12, batches: 2, requestsPerMinute: 10,
  maxCredits: 288, maxGames: 12, maxPaidRequests: 12, unmatched: [], complete: true,
  blockReason: null, requiresConfirmation: true,
  budget: { dailyCredits: 300, dailySpent: 0, pendingCredits: 0, dailyAvailable: 300,
    providerRemaining: 6272, minProviderRemaining: 2000, providerAvailable: 4272 },
};

function chatFixture(scenario) {
  const unknown = scenario === 'unknown-validated';
  const modelVersion = unknown ? 'BROWSER_FIXTURE_UNKNOWN_MODEL' : 'NBA_MODEL_V1';
  const pick = {
    candidateId: `fixture-${scenario}`, disposition: 'RECOMMENDED',
    subject: { kind: 'PLAYER_PROP', gameId: games[0].gameId,
      player: { id: null, name: 'Fixture Research Player', team: 'Fixture Away 1' },
      market: { key: 'player_points', label: 'Points', side: 'over', line: 26.5 } },
    tierDecision: { pickTier: 'ELITE', tierReason: 'Spoofed fixture tier; not publication authorization.',
      tierScore: 90, tierRequirementsPassed: ['Fixture only'], tierRequirementsFailed: [] },
    publicationEligibility: { modelVersion, validationStatus: unknown ? 'VALIDATED' : 'UNVALIDATED',
      publishable: unknown, probabilityValidated: unknown, evValidated: unknown,
      evidenceRefs: unknown ? ['fixture-probability-review', 'fixture-ev-review'] : [],
      reason: 'Synthetic browser fixture; no production authorization.' },
    pricing: { state: 'PRICED', sportsbook: 'Fixture Book', americanOdds: -105, quoteStatus: 'CURRENT' },
    metrics: { trueProbability: 62, modelProbability: 62, evPercent: 9, researchScore: 90, tierScore: 90 },
    season: { phase: 'REGULAR', certainty: 'VERIFIED', reason: null }, researchEvidence: [], missing: [],
  };
  return {
    reply: 'Synthetic research fixture completed. No production model authorization.',
    toolTrace: [], results: [], closestMisses: [], researchSessionId: 'browser-fixture-session',
    nbaPresentation: { schemaVersion: 'deepside-nba-pick-presentation/1', outcome: 'PICKS_AVAILABLE',
      requestedSort: 'BEST', sortStatus: 'UPSTREAM_ORDER', picks: [pick], recommendedCandidateIds: [pick.candidateId],
      delivery: { totalCandidates: 1, returnedCandidates: 1 } }, nbaV2Diagnostics: [],
    meta: { sport: 'nba', date, gamesFound: 12, gamesScheduled: 12, propsFound: 1, booksFound: 1,
      candidatesFound: 1, researchComplete: true, slateComplete: true },
  };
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

async function screenshot(page, name) {
  await page.evaluate(() => window.getSelection()?.removeAllRanges());
  await page.screenshot({ path: `${output}/${name}.png`, fullPage: false, animations: 'disabled' });
  report.screenshots.push(`reports/nba-v2/${name}.png`);
}

async function noOverflow(page, label) {
  await check(`${label}: no horizontal overflow`, async () => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    verify.ok(overflow <= 1, `${overflow}px horizontal overflow`);
  });
}

async function captureFailure(page, label) {
  report.diagnostics.push({ label, snapshot: await page.locator('body').ariaSnapshot(),
    state: await page.evaluate(() => ({
      disclosures: [...document.querySelectorAll('details')].map(node => ({ open: node.open, summary: node.querySelector('summary')?.textContent })),
      tabs: [...document.querySelectorAll('[role="tab"]')].map(node => ({ text: node.textContent, selected: node.getAttribute('aria-selected') })),
      inputs: [...document.querySelectorAll('input')].map(node => ({ placeholder: node.placeholder, value: node.value, disabled: node.disabled })),
    })) });
  await screenshot(page, `platform-ui-${label}-failure`);
}

async function newFixturePage(browser, viewport, scenario) {
  const context = await browser.newContext({ viewport, serviceWorkers: 'block', reducedMotion: 'reduce' });
  const counts = { plans: [], chats: [] };
  await context.addInitScript(() => { localStorage.clear(); sessionStorage.clear(); });
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const fulfill = json => route.fulfill({ status: 200, json });
    if (url.origin !== base) {
      report.blockedRequests.push({ kind: 'external', host: url.hostname, path });
      await route.abort();
      return;
    }
    if (path === '/api/nba/research/plan' && request.method() === 'POST') {
      counts.plans.push(request.postDataJSON());
      report.mockedRequests.push({ path, method: request.method(), scenario });
      await fulfill(plan);
      return;
    }
    if (path === '/api/ai/chat' && request.method() === 'POST') {
      counts.chats.push(request.postDataJSON());
      report.mockedRequests.push({ path, method: request.method(), scenario });
      await fulfill(chatFixture(scenario));
      return;
    }
    if (path === '/api/nba/schedule' && request.method() === 'GET') {
      report.mockedRequests.push({ path, method: request.method(), scenario });
      await fulfill({ data: games.map((game, index) => ({ id: game.gameId, gameTime: game.commenceTime,
        completed: false, status: 'Scheduled', homeTeam: { id: `home-${index}`, displayName: `Fixture Home ${index + 1}` },
        awayTeam: { id: `away-${index}`, displayName: `Fixture Away ${index + 1}` } })) });
      return;
    }
    if (path.startsWith('/api/') || path === '/_next/image') {
      report.blockedRequests.push({ kind: 'local-api-or-image-proxy', path, method: request.method() });
      await route.fulfill({ status: 503, json: { error: 'Unavailable in offline browser harness', data: [] } });
      return;
    }
    const staticAsset = path.startsWith('/_next/static/') || /\.(?:png|jpg|jpeg|webp|gif|svg|ico|woff2?|ttf)$/.test(path);
    if ((request.isNavigationRequest() && path === '/ai') || (request.method() === 'GET' && staticAsset)) {
      await route.continue();
      return;
    }
    report.blockedRequests.push({ kind: 'unapproved-local', path, method: request.method() });
    await route.abort();
  });
  const page = await context.newPage();
  page.on('pageerror', error => report.errors.push({ scenario, message: error.message }));
  page.setDefaultTimeout(15000);
  await page.goto(`${base}/ai?sport=nba&date=${date}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.getByRole('tab', { name: 'AI Research', exact: true }).waitFor();
  await page.getByPlaceholder('Ask anything...').first().waitFor();
  await check(`${viewport.width}px ${scenario}: hydrated session is ready`, async () => {
    await page.waitForFunction(({ date }) => Object.values(sessionStorage).some(value => {
      try {
        const saved = JSON.parse(value);
        return saved.sport === 'NBA' && saved.date === date && saved.query === '' && Array.isArray(saved.conversation);
      } catch { return false; }
    }), { date });
    verify.equal(await page.getByRole('tab', { name: 'AI Research', exact: true }).getAttribute('aria-selected'), 'true');
  });
  return { context, page, counts };
}

async function assertEmpty(page, label) {
  const empty = page.getByRole('status', { name: 'No qualified picks', exact: true });
  await empty.waitFor();
  await check(`${label}: registry rejects spoofed ELITE recommendation`, async () => {
    assert.match(await empty.innerText(), /No qualified picks found/);
    assert.equal(await page.getByRole('region', { name: 'Qualified picks', exact: true }).count(), 0);
    const diagnostics = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Research Diagnostics' }) });
    assert.equal(await diagnostics.count(), 1);
    assert.equal(await diagnostics.evaluate(node => node.open), false);
    assert.equal(await page.locator('article[data-candidate-id]:visible').count(), 0);
  });
  return empty;
}

async function runViewport(browser, name, viewport) {
  const { context, page, counts } = await newFixturePage(browser, viewport, 'v1-research-only');
  try {
    await check(`${name}: AI mode omits custom markets, game selectors and validation`, async () => {
      assert.equal(await page.getByText('Research Filter', { exact: true }).count(), 0);
      assert.equal(await page.getByLabel('Player name', { exact: true }).count(), 0);
      assert.equal(await page.getByRole('region', { name: /NBA pregame schedule/ }).count(), 0);
      assert.equal(await page.getByRole('checkbox').count(), 0);
      assert.equal(await page.getByRole('region', { name: 'NBA prospective validation progress', exact: true }).count(), 0);
    });
    await noOverflow(page, `${name} idle`);
    await screenshot(page, `platform-ui-${name}`);
    await page.getByRole('tab', { name: 'Custom Research', exact: true }).click();
    await check(`${name}: Custom tab activates and filter is operable`, async () => {
      const filter = page.locator('details').filter({ has: page.locator('summary', { hasText: /^Research Filter$/ }) });
      await filter.waitFor();
      verify.equal(await page.getByRole('tab', { name: 'Custom Research', exact: true }).getAttribute('aria-selected'), 'true');
      if (!await filter.evaluate(node => node.open)) await filter.locator('summary').click();
      verify.equal(await filter.evaluate(node => node.open), true);
      await page.getByLabel('Player name', { exact: true }).waitFor();
      verify.equal(await page.getByLabel('Player name', { exact: true }).isEnabled(), true);
    });
    await page.getByLabel('Player name', { exact: true }).fill('Fixture Research Player');
    await page.getByLabel('Minimum American odds', { exact: true }).fill('invalid');
    await check(`${name}: invalid Custom odds show alert and prevent submission`, async () => {
      await page.locator('#nba-filter-error').waitFor();
      assert.equal(await page.locator('#nba-filter-error').getAttribute('role'), 'alert');
      assert.equal(await page.getByRole('button', { name: 'Research this NBA slate', exact: true }).isDisabled(), true);
      assert.equal(counts.chats.length, 0);
    });
    await page.getByLabel('Minimum American odds', { exact: true }).fill('-150');
    await page.getByLabel('Maximum American odds', { exact: true }).fill('+150');
    await page.getByRole('button', { name: 'Clear All', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Points Partial', exact: true }).check();
    await page.getByRole('checkbox', { name: /^under$/i }).uncheck();
    await noOverflow(page, `${name} custom`);
    await page.getByLabel('Player name', { exact: true }).scrollIntoViewIfNeeded();
    await screenshot(page, `platform-ui-${name}-custom`);
    const customResponse = page.waitForResponse(response => response.url() === `${base}/api/ai/chat`);
    await page.getByRole('button', { name: 'Research this NBA slate', exact: true }).click();
    await customResponse;
    await assertEmpty(page, `${name} Custom V1`);
    await check(`${name}: valid Custom filter reaches backend context`, async () => {
      assert.equal(counts.chats.length, 1);
      const filter = counts.chats[0].context.nbaResearchFilter;
      assert.equal(filter.playerName, 'Fixture Research Player');
      assert.equal(Number(filter.minOdds), -150);
      assert.equal(Number(filter.maxOdds), 150);
      assert.deepEqual(filter.marketIds, ['player_points']);
      assert.deepEqual(filter.sides, ['over']);
      assert.equal(counts.chats[0].refreshApproval, undefined);
    });
    await page.getByRole('tab', { name: 'AI Research', exact: true }).click();
    const input = page.getByPlaceholder('Ask anything...').first();
    await input.fill(`best elite NBA picks for ${date}`);
    await input.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Confirm full-slate research', exact: true });
    await dialog.waitFor();
    await check(`${name}: 12-game cost confirmation precedes chat`, async () => {
      verify.equal(games.length * markets.length * plan.regions.length, 288);
      verify.equal(plan.estimatedCredits, games.reduce((total, game) => total + game.estimatedCredits, 0));
      const text = await dialog.innerText();
      for (const expected of [/12 NBA games/, /288 Odds API credits/, /12 requests/, /2 rate-limited batches/,
        /hard cap 288/, /300 of 300/, /6,272/]) assert.match(text, expected);
      assert.equal(await dialog.locator('li').count(), 12);
      assert.deepEqual(counts.plans, [{ date }]);
      assert.equal(counts.chats.length, 1, 'No additional chat may run before AI confirmation');
      assert.equal(await page.getByText('Research Filter', { exact: true }).count(), 0);
      assert.equal(await page.getByRole('checkbox').count(), 0);
      assert.equal(await page.getByRole('region', { name: /NBA pregame schedule/ }).count(), 0);
      assert.equal(await page.getByRole('region', { name: 'NBA prospective validation progress', exact: true }).count(), 0);
    });
    await noOverflow(page, `${name} confirmation`);
    await dialog.scrollIntoViewIfNeeded();
    await screenshot(page, `platform-ui-${name}-confirmation`);
    await dialog.getByRole('button', { name: 'Confirm & research', exact: true }).dblclick();
    const empty = await assertEmpty(page, `${name} AI V1`);
    await check(`${name}: double-click yields one approved run; AI ignores persisted Custom filters`, async () => {
      assert.equal(counts.chats.length, 2);
      const approved = counts.chats.filter(body => body.refreshApproval);
      assert.equal(approved.length, 1);
      assert.deepEqual(approved[0].refreshApproval, { sport: 'nba', date, maxCredits: 288, maxGames: 12,
        selectedGameIds: games.map(game => game.gameId), planToken: plan.planToken });
      assert.deepEqual(approved[0].context.nbaResearchFilter, { marketIds: markets, sides: ['over', 'under'], ranking: 'BEST' });
    });
    await noOverflow(page, `${name} results`);
    await empty.scrollIntoViewIfNeeded();
    await screenshot(page, `platform-ui-${name}-results`);
  } catch (error) {
    await captureFailure(page, name);
    throw error;
  } finally {
    await context.close();
  }
  const unknown = await newFixturePage(browser, viewport, 'unknown-validated');
  try {
    await unknown.page.getByPlaceholder('Ask anything...').first().fill(`best elite NBA picks for ${date}`);
    await unknown.page.getByPlaceholder('Ask anything...').first().press('Enter');
    const dialog = unknown.page.getByRole('dialog', { name: 'Confirm full-slate research', exact: true });
    await dialog.waitFor();
    assert.equal(unknown.counts.chats.length, 0);
    await dialog.getByRole('button', { name: 'Confirm & research', exact: true }).click();
    await assertEmpty(unknown.page, `${name} unknown VALIDATED metadata`);
    assert.equal(unknown.counts.chats.length, 1);
    await noOverflow(unknown.page, `${name} unknown model results`);
    await screenshot(unknown.page, `platform-ui-${name}-unknown-results`);
  } catch (error) {
    await captureFailure(unknown.page, `${name}-unknown`);
    throw error;
  } finally {
    await unknown.context.close();
  }
}

let browser;
try {
  await mkdir(output, { recursive: true });
  try {
    const response = await fetch(`${base}/ai?sport=nba&date=${date}`, { signal: AbortSignal.timeout(10000), redirect: 'manual' });
    nativeAssert.equal(response.status, 200, `Server returned HTTP ${response.status}`);
    await response.body?.cancel();
  } catch (error) {
    report.status = 'blocked';
    throw new Error(`Port 3031 is not ready. No browser tests ran and no server was started: ${error.message}`);
  }
  const { chromium } = await import('/private/tmp/deepside-browser-check/node_modules/playwright-core/index.mjs');
  browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
  for (const [name, viewport] of [['desktop', { width: 1440, height: 1000 }], ['mobile', { width: 390, height: 844 }]]) {
    try {
      await runViewport(browser, name, viewport);
    } catch (error) {
      report.errors.push({ viewport: name, message: error.message });
    }
  }
  nativeAssert.equal(report.errors.length, 0, 'Browser workflow or page errors occurred; see results JSON');
  report.status = 'passed';
} catch (error) {
  if (report.status !== 'blocked') report.status = 'failed';
  report.errors.push({ message: error.message });
  process.exitCode = report.status === 'blocked' ? 2 : 1;
} finally {
  try {
    await browser?.close();
  } catch (error) {
    report.errors.push({ message: `Browser cleanup failed: ${error.message}` });
    report.status = 'failed';
    process.exitCode = 1;
  }
  report.finishedAt = new Date().toISOString();
  await writeFile(`${output}/platform-ui-results.json`, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ status: report.status, passed: report.checks.filter(entry => entry.status === 'passed').length,
    failed: report.checks.filter(entry => entry.status === 'failed').length, assertions: report.assertions, errors: report.errors,
    results: 'reports/nba-v2/platform-ui-results.json' }, null, 2));
}