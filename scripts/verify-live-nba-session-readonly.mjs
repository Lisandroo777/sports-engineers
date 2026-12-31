import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sessionId = 'ba3f9de4-45f4-44b2-aa50-bb4cf06ce366';
const output = `${root}reports/nba-v2/saved-live-session-2026-11-02`;
if (!process.argv.includes('--runtime-read-only')) {
  try {
    const text = execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run',
      '--environment', 'production', '--project', 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX', '--scope', 'deepside', '--',
      process.execPath, fileURLToPath(import.meta.url), '--runtime-read-only'], { cwd: root, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 1048576,
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
    const summary = JSON.parse(text.trim().split('\n').at(-1));
    console.log(JSON.stringify(summary, null, 2));
  } catch (error) {
    const lines = String(error.stdout ?? '').trim().split('\n');
    let status = 'SAVED_SESSION_READ_UNAVAILABLE_NO_FALLBACK_NO_PAID_REQUEST';
    try { const report = JSON.parse(lines.at(-1)); if (/^[A-Z_]+$/.test(report.status)) status = report.status; } catch {}
    console.log(JSON.stringify({ status, paidRequests: 0, productionWrites: 0 })); process.exitCode = 1;
  }
} else {
  const transport = globalThis.fetch;
  const origin = new URL(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL).origin;
  const prefix = `ai-session:${sessionId}`;
  let reads = 0;
  let storedMeta = null;
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, '/');
    assert.equal(url.search, '');
    assert.equal(init?.method, 'POST');
    const command = JSON.parse(init.body);
    assert.ok(Array.isArray(command) && command.length === 2 && command[0] === 'GET'
      && typeof command[1] === 'string' && (command[1] === prefix || new RegExp(`^${prefix}:chunk:\\d+$`).test(command[1])));
    assert.ok(++reads <= 4000);
    const response = await transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
    assert.ok(response.ok);
    if (command[1] === prefix) {
      const envelope = await response.clone().json();
      if (envelope.result) {
        const stored = JSON.parse(envelope.result);
        storedMeta = { savedAt: stored.savedAt, expiresAt: stored.expiresAt };
      }
    }
    return response;
  };
  try {
    installLocalTypeScriptLoader();
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === 'next/server') return next('next/server.js', context);
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
        if (candidate.pathname.startsWith(root) && existsSync(candidate)) return next(candidate.href, context);
      }
      return next(specifier, context);
    } });
    const { POST } = await import('../app/api/nba/research/rankings/route.ts');
    const { getResearchSession } = await import('../lib/ai/agent/sessionStore.ts');
    const session = await getResearchSession(sessionId);
    assert.ok(session?.sport === 'nba' && session.date === '2026-11-02' && storedMeta?.expiresAt > Date.now());
    const mirror = `${root}.cache/ai-sessions`;
    await mkdir(mirror, { recursive: true, mode: 0o700 });
    await writeFile(`${mirror}/${sessionId}.json`, JSON.stringify({ id: sessionId, ...storedMeta, session }),
      { flag: 'wx', mode: 0o600 });
    const pages = [];
    let total = null;
    for (let page = 1; page <= 100; page++) {
      const response = await POST(new Request('http://127.0.0.1/api/nba/research/rankings', { method: 'POST',
        body: JSON.stringify({ researchSessionId: sessionId, date: '2026-11-02', page, pageSize: 20, mode: 'SAVED_SNAPSHOT' }) }));
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
      const payload = await response.json();
      assert.equal(payload.mode, 'SAVED_SNAPSHOT');
      assert.equal(payload.priceStatus, 'EXPIRED');
      assert.equal(payload.currentEligible, 0);
      if (total == null) total = payload.exactTotal;
      assert.equal(payload.exactTotal, total);
      assert.ok(payload.nbaPresentation.picks.every(pick => pick.pricing.quoteStatus === 'EXPIRED'
        && pick.metrics.trueProbability === null && pick.metrics.evPercent === null));
      pages.push(payload);
      if (!payload.hasMore) break;
    }
    const picks = pages.flatMap(page => page.nbaPresentation.picks);
    assert.equal(picks.length, total);
    assert.equal(new Set(picks.map(pick => pick.candidateId)).size, total);
    const currentResponse = await POST(new Request('http://127.0.0.1/api/nba/research/rankings', { method: 'POST',
      body: JSON.stringify({ researchSessionId: sessionId, date: '2026-11-02', page: 1, pageSize: 20 }) }));
    const current = await currentResponse.json();
    assert.equal(currentResponse.status, 200);
    const summary = { status: 'READ_ONLY_SESSION_RECOVERY_VERIFIED', researchSessionId: sessionId,
      snapshotAt: pages[0].snapshotAt, savedAt: storedMeta?.savedAt, expiresAt: storedMeta?.expiresAt,
      verifiedAt: new Date().toISOString(), exactTotal: total, pageSizes: pages.map(page => page.returned),
      currentRankings: current.exactTotal, prices: 'EXPIRED', validatedPicks: 0,
      storageReads: reads, productionWrites: 0, paidRequests: 0,
      localMirror: '.cache/ai-sessions/ba3f9de4-45f4-44b2-aa50-bb4cf06ce366.json',
      retentionExtended: false };
    await mkdir(output, { recursive: true, mode: 0o700 });
    await writeFile(`${output}/pages.json`, JSON.stringify(pages, null, 2), { mode: 0o600 });
    await writeFile(`${output}/frontend-fixture.json`, JSON.stringify({ ...pages[0], exactTotal: total,
      nbaPresentation: { ...pages[0].nbaPresentation, picks, researchedCandidates: picks,
        researchRankings: pages.flatMap(page => page.nbaPresentation.researchRankings) } }, null, 2), { mode: 0o600 });
    await writeFile(`${output}/verification.json`, JSON.stringify(summary, null, 2), { mode: 0o600 });
    console.log(JSON.stringify(summary));
  } catch (error) {
    const status = error.code === 'ERR_MODULE_NOT_FOUND' ? 'LOCAL_MODULE_RESOLUTION_FAILED'
      : error.code === 'ERR_ASSERTION' ? 'SAVED_SESSION_ASSERTION_FAILED'
        : 'SAVED_SESSION_VERIFICATION_FAILED';
    console.log(JSON.stringify({ status, paidRequests: 0, productionWrites: 0 }));
    process.exitCode = 1;
  } finally { globalThis.fetch = transport; }
}