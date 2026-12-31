import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = new URL(process.env.NBA_HISTORICAL_UI_URL ?? 'http://127.0.0.1:3159');
assert.ok(['localhost', '127.0.0.1'].includes(target.hostname), 'LOCAL_PREVIEW_ONLY');
const artifact = JSON.parse(readFileSync(resolve(root, 'data/nba/verified-execution.json')));
const served = await fetch(new URL('/api/nba/research/execution', target)).then(response => response.json());
assert.deepEqual(served, artifact, 'PREVIEW_WORKTREE_IDENTITY_MISMATCH');
const { chromium } = createRequire(import.meta.url)(process.env.NBA_BROWSER_MODULE ?? 'playwright');
const browser = await chromium.launch({ headless: true, executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
const output = resolve(root, 'reports/nba-historical-ui-verification');
mkdirSync(output, { recursive: true });
const results = [];
try {
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block' });
    const deniedRequests = [];
    await context.route('**/*', async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === target.origin) {
        if (url.pathname.startsWith('/api/') && url.pathname !== '/api/nba/research/execution') {
          deniedRequests.push(url.pathname);
          return route.fulfill({ status: 200, json: {} });
        }
        return route.continue();
      }
      if (url.hostname === 'a.espncdn.com' && request.resourceType() === 'image') return route.continue();
      deniedRequests.push(url.hostname + url.pathname);
      return route.abort();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(new URL('/ai?sport=NBA&date=2026-11-04', target).href, { waitUntil: 'domcontentloaded' });
    const section = page.getByRole('region', { name: 'Verified NBA execution results' });
    await section.waitFor();
    const cards = section.locator('[data-historical-candidate-id]');
    assert.equal(await cards.count(), 17);
    for (const original of artifact.modes.BEST.nbaPresentation.picks) {
      const card = section.locator(`[data-historical-candidate-id="${original.candidateId}"]`);
      const text = await card.innerText();
      assert.ok(text.includes(original.subject.player.name));
      assert.ok(text.includes(original.pricing.sportsbook));
      assert.ok(text.includes(String(original.pricing.americanOdds)));
      assert.ok(text.includes(original.pricing.quoteTimestamp));
      assert.ok(text.includes('EXPIRED'));
    }
    await section.getByRole('tab', { name: 'MOST LIKELY 0', exact: true }).click();
    assert.ok((await section.getByRole('tabpanel').innerText()).includes('Explicit current game-specific AVAILABLE'));
    assert.equal(await cards.count(), 0);
    await section.getByRole('tab', { name: 'BEST VALUE 0', exact: true }).click();
    assert.ok((await section.getByRole('tabpanel').innerText()).includes('finite push-aware EV'));
    assert.equal(await cards.count(), 0);
    await section.getByRole('tab', { name: 'BEST 17', exact: true }).click();
    await section.locator('h2').evaluate(element => element.scrollIntoView({ block: 'start' }));
    await page.waitForFunction(() => Array.from(document.querySelectorAll('[data-nba-execution] img')).filter(image => {
      const bounds = image.getBoundingClientRect();
      return bounds.top < innerHeight && bounds.bottom > 0;
    }).every(image => image.complete && image.naturalWidth > 0));
    const layout = await page.evaluate(() => ({ viewport: innerWidth, contentWidth: document.documentElement.scrollWidth,
      cards: Array.from(document.querySelectorAll('[data-historical-candidate-id]')).length }));
    assert.ok(layout.contentWidth <= layout.viewport, 'HORIZONTAL_OVERFLOW');
    assert.equal(layout.cards, 17);
    assert.deepEqual(errors, []);
    const screenshot = resolve(output, `${viewport.width}.png`);
    await page.screenshot({ path: screenshot });
    results.push({ viewport, ...layout, tabsVerified: true, originalQuotesVerified: 17, visibleImagesLoaded: true,
      pageErrors: errors.length, unrelatedRequestsBlocked: deniedRequests.length, screenshot });
    await context.close();
  }
  writeFileSync(resolve(output, 'result.json'), JSON.stringify({ runId: artifact.runId, historicalOnly: true,
    previewArtifactIdentityVerified: true, sportsbookRequests: 0, results }, null, 2));
  console.log(JSON.stringify({ runId: artifact.runId, historicalOnly: true, sportsbookRequests: 0, results }));
} finally { await browser.close(); }