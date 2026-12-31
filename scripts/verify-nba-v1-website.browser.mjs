import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.NBA_BROWSER_MODULE ?? '/private/tmp/deepside-v1-browser/node_modules/playwright-core');
const origin = process.env.NBA_V1_WEBSITE_ORIGIN ?? 'http://127.0.0.1:3160';
const date = process.env.NBA_V1_WEBSITE_DATE ?? '2026-11-30';
const output = '.cache/nba-v1-website-browser';
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true,
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const runId = randomUUID();
  const paidRequests = [];
  page.on('request', request => {
    if (new URL(request.url()).hostname.endsWith('the-odds-api.com')) paidRequests.push(request.url());
  });
  await page.goto(`${origin}/ai?sport=nba&date=${date}`, { waitUntil: 'networkidle' });
  const input = page.getByPlaceholder('Ask anything...');
  await input.fill(`NBA V1 RUN ${runId} player points research ${date}`);
  const responsePromise = page.waitForResponse(response => response.url() === `${origin}/api/ai/chat`
    && response.request().method() === 'POST', { timeout: 180_000 });
  await input.press('Enter');
  const response = await responsePromise;
  const result = await response.json();
  assert.equal(response.status(), 200, JSON.stringify(result));
  assert.equal(result.meta.v1Delivery, 'SYNTHETIC_CURRENT_PUBLICATION');
  assert.equal(result.nbaV1Publication.runId, runId);
  assert.equal(result.nbaV1Publication.synthetic, true);
  assert.ok(result.nbaPresentation.picks.length > 0);
  await page.getByText('SYNTHETIC CURRENT-PUBLICATION FIXTURE', { exact: false }).waitFor();
  const cards = page.locator('article');
  assert.ok(await cards.count() > 0);
  await page.screenshot({ path: `${output}/desktop.png`, fullPage: true });
  const rankings = await page.request.post(`${origin}/api/nba/research/rankings`, {
    data: { researchSessionId: result.researchSessionId, date, page: 1, pageSize: 20, sort: 'BEST' },
  });
  const rankingPage = await rankings.json();
  assert.equal(rankings.status(), 200, JSON.stringify(rankingPage));
  assert.equal(rankingPage.publicationMode, 'SYNTHETIC_CURRENT_PUBLICATION');
  assert.ok(rankingPage.returned > 0, JSON.stringify(rankingPage.diagnostics));
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
  await page.screenshot({ path: `${output}/mobile.png`, fullPage: true });
  assert.deepEqual(paidRequests, []);
  let historical = null;
  if (process.env.NBA_V1_HISTORICAL_SESSION) {
    const historicalId = process.env.NBA_V1_HISTORICAL_SESSION;
    const historyPage = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await historyPage.goto(`${origin}/ai?sport=nba&date=2026-11-29`, { waitUntil: 'networkidle' });
    await historyPage.getByPlaceholder('Ask anything...').fill(`NBA V1 HISTORY ${historicalId} retained receipt research 2026-11-29`);
    const historyResponsePromise = historyPage.waitForResponse(response => response.url() === `${origin}/api/ai/chat`
      && response.request().method() === 'POST', { timeout: 60_000 });
    await historyPage.getByPlaceholder('Ask anything...').press('Enter');
    const historyResponse = await historyResponsePromise;
    const historyResult = await historyResponse.json();
    assert.equal(historyResponse.status(), 200, JSON.stringify(historyResult));
    assert.equal(historyResult.meta.v1Delivery, 'HISTORICAL_RECEIPTS_ONLY_NO_PREDICTIONS');
    assert.ok(historyResult.nbaPresentation.picks.length > 0);
    for (const pick of historyResult.nbaPresentation.picks) {
      assert.equal(pick.pricing.quoteStatus, 'EXPIRED');
      assert.equal(pick.metrics.trueProbability, null);
      assert.equal(pick.metrics.evPercent, null);
      assert.equal(pick.provisionalModel, undefined);
    }
    await historyPage.getByText('HISTORICAL RETAINED RECEIPTS ONLY', { exact: false }).waitFor();
    await historyPage.screenshot({ path: `${output}/historical-desktop.png`, fullPage: true });
    await historyPage.locator('article').first().scrollIntoViewIfNeeded();
    await historyPage.screenshot({ path: `${output}/historical-cards.png` });
    historical = { sessionId: historicalId, returned: historyResult.nbaPresentation.picks.length,
      retainedQuotes: historyResult.meta.historicalReceiptCount, originalPredictions: 0,
      priceStatus: 'EXPIRED', chatIntercepted: false };
  }
  const summary = { origin, date, runId, researchSessionId: result.researchSessionId,
    publication: result.nbaV1Publication, cards: result.nbaPresentation.picks.length,
    renderedCards: await cards.count(), rankings: rankingPage.returned,
    validatedRecommendations: result.nbaPresentation.recommendedCandidateIds.length,
    synthetic: true, chatIntercepted: false, browserOddsRequests: 0, historical };
  await writeFile(`${output}/summary.json`, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
} finally { await browser.close(); }