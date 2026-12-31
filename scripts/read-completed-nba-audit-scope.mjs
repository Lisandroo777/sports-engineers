import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv.includes('--runtime-read-only')) {
  const plan = JSON.parse(await readFile(`${root}reports/nba-v2/next-live-odds-plan-2026-11-01.json`, 'utf8'));
  try {
    const output = execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run',
      '--environment', 'production', '--project', plan.project.id, '--scope', 'deepside', '--', process.execPath,
      fileURLToPath(import.meta.url), '--runtime-read-only'], { cwd: root, encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000, maxBuffer: 1048576,
      env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' } });
    const summary = JSON.parse(output.trim().split('\n').at(-1));
    console.log(JSON.stringify({ status: summary.status, candidates: summary.candidates, players: summary.players,
      paidRequests: 0, storageWrites: 0 }));
  } catch {
    console.log(JSON.stringify({ status: 'FULL_SESSION_READ_UNAVAILABLE_NO_PROVIDER_FALLBACK', paidRequests: 0, storageWrites: 0 }));
    process.exitCode = 1;
  }
} else {
  const transport = globalThis.fetch;
  const origin = new URL(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL).origin;
  const sessionId = '4ff0a463-2fd4-4eff-ad7d-8a10d07c8113';
  const prefix = `ai-session:${sessionId}`;
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(typeof input === 'string' ? input : input.url).origin, origin);
    assert.equal(init?.method, 'POST');
    const command = JSON.parse(init.body);
    assert.ok(Array.isArray(command) && command.length === 2 && command[0] === 'GET'
      && typeof command[1] === 'string' && (command[1] === prefix || new RegExp(`^${prefix}:chunk:\\d+$`).test(command[1])));
    return transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  };
  try {
    installLocalTypeScriptLoader();
    const { getResearchSession } = await import('../lib/ai/agent/sessionStore.ts');
    const session = await getResearchSession(sessionId);
    assert.ok(session?.sport === 'nba' && session.date === '2026-11-02');
    const candidates = session.candidates.map(row => ({ candidateId: row.candidateId, playerId: row.playerId,
      player: row.player, gameId: row.gameId, marketKey: row.marketKey, sampleSize: row.sampleSize,
      nbaHistory: row.nbaHistory }));
    const directory = `${root}reports/nba-v2/current-history-audit-2026-11-02`;
    await mkdir(directory, { recursive: true });
    await writeFile(`${directory}/full-session-scope.json`, JSON.stringify({ sessionId, candidates }, null, 2));
    console.log(JSON.stringify({ status: 'READ_COMPLETED_SESSION_SCOPE', candidates: candidates.length,
      players: new Set(candidates.map(row => row.playerId)).size, paidRequests: 0, storageWrites: 0 }));
  } finally { globalThis.fetch = transport; }
}