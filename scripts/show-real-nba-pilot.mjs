import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = `${root}reports/nba-v2/live-pilot-results-2026-11-01`;
const historical = process.argv.includes('--historical');
const base = process.env.REAL_PILOT_BASE ?? 'http://127.0.0.1:3035';
const payload = JSON.parse(readFileSync(`${directory}/${historical ? 'historical-research-result' : 'research-result'}.json`, 'utf8'));
const { chromium } = await import('/private/tmp/deepside-browser-check/node_modules/playwright-core/index.mjs');
const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
const checks = [];
try {
  for (const [name, viewport] of [['desktop', { width: 1440, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    let providerRequestAttempts = 0;
    if (historical) await context.addInitScript(timestamp => {
      Date.now = () => timestamp;
    }, Date.parse(payload.meta.replayAt));
    await context.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      if (/the-odds-api|openai|upstash|attom|ava\.ai/i.test(url.hostname)) providerRequestAttempts++;
      if (url.hostname === 'a.espncdn.com' && /^\/i\/headshots\/nba\/players\/full\/\d+\.png$/.test(url.pathname)) return route.continue();
      if (url.origin !== base) return route.abort();
      if (url.pathname === '/api/ai/chat') return route.fulfill({ status: 200, json: payload });
      if (url.pathname.startsWith('/api/') || url.pathname === '/_next/image') return route.fulfill({ status: 503, json: { data: [], error: 'No provider requests in real-result replay' } });
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => console.error(error.message));
    await page.goto(`${base}/ai?sport=nba&date=2026-11-01`, { waitUntil: 'networkidle' });
    await page.getByRole('tab', { name: 'Custom Research', exact: true }).click();
    await page.getByRole('button', { name: 'Research this NBA slate', exact: true }).click();
    try {
      await page.getByRole('region', { name: 'Research Rankings', exact: true }).waitFor();
    } catch (error) {
      console.error((await page.locator('body').innerText()).slice(-6000));
      throw error;
    }
    const diagnostics = page.locator('details').filter({ has: page.locator('summary', { hasText: 'Research Diagnostics' }) });
    if (!historical) await diagnostics.locator(':scope > summary').click();
    const first = page.locator(historical ? '[data-research-candidate-id]' : 'article[data-candidate-id]').first();
    await first.scrollIntoViewIfNeeded();
    await first.locator('img').evaluateAll(async images => {
      await Promise.all(images.map(image => image.complete ? Promise.resolve() : new Promise(resolve => {
        image.addEventListener('load', resolve, { once: true });
        image.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 8000);
      })));
    });
    let loadedRankedPhotos = 0;
    if (historical) {
      const cards = page.locator('[data-research-candidate-id]');
      assert.equal(await cards.count(), 20);
      for (const card of await cards.all()) {
        await card.scrollIntoViewIfNeeded();
        const photo = card.locator('img').first();
        await photo.waitFor();
        await page.waitForFunction(image => image.complete && image.naturalWidth > 0, await photo.elementHandle());
        assert.match(await photo.getAttribute('src'), /^https:\/\/a\.espncdn\.com\/i\/headshots\/nba\/players\/full\/\d+\.png$/);
        loadedRankedPhotos++;
      }
      assert.equal(payload.meta.delivery.researchTotal, 231);
      await first.scrollIntoViewIfNeeded();
    }
    assert.equal(providerRequestAttempts, 0);
    if (historical) await page.evaluate(replayAt => {
      const banner = document.createElement('div');
      banner.textContent = `HISTORICAL REPLAY ONLY · ${replayAt} · Prices are expired, not current recommendations`;
      banner.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#78350f;color:white;padding:12px;font-size:12px';
      document.body.appendChild(banner);
    }, payload.meta.replayAt);
    await page.screenshot({ path: `${directory}/${historical ? 'historical-rankings' : 'real-cards'}-${name}.png`, animations: 'disabled' });
    checks.push({ viewport: name, source: 'Actual purchased provider response and recovered research result; no synthetic replacement',
      visibleCard: await first.innerText(), renderedCards: await page.locator('article[data-candidate-id]').count(),
      activeRankings: historical ? 0 : await page.locator('[data-research-candidate-id]').count(),
      historicalRankings: historical ? payload.meta.delivery.researchTotal : 0,
      deliveredHistoricalRankings: historical ? payload.nbaPresentation.researchRankings.length : 0,
      visibleRankedCards: await page.locator('[data-research-candidate-id]').count(),
      loadedRankedPhotos,
      photoLoaded: await first.locator('img').evaluateAll(images => images.some(image => image.complete && image.naturalWidth > 0)),
      horizontalOverflow: await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1),
      providerRequests: providerRequestAttempts });
    assert.equal(checks.at(-1).horizontalOverflow, false);
    assert.equal(checks.at(-1).photoLoaded, true);
    await context.close();
  }
} finally { await browser.close(); }
writeFileSync(`${directory}/${historical ? 'historical-render-verification' : 'render-verification'}.json`, JSON.stringify(checks, null, 2));
console.log(JSON.stringify(checks, null, 2));