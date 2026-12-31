import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = `${root}reports/nba-v2/live-pilot-results-2026-11-01`;
if (!process.argv.includes('--runtime')) {
  try {
    console.log(execFileSync('/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel', ['env', 'run', '--environment', 'production',
      '--project', 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX', '--scope', 'deepside', '--', process.execPath,
      fileURLToPath(import.meta.url), '--runtime'], { cwd: root, timeout: 120000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
  } catch { console.log('RECOVERY_FAILED_NO_PROVIDER_REQUESTS'); process.exitCode = 1; }
} else {
  const transport = globalThis.fetch;
  const origin = new URL(process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim()).origin;
  const token = process.env.KV_REST_API_TOKEN?.trim() || process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const command = JSON.parse(init.body ?? '[]');
    if (url.origin !== origin || !['GET', 'SCAN', 'HGETALL', 'HGET'].includes(command[0])) throw new Error('READ_ONLY_RECOVERY_NETWORK_BLOCKED');
    return transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
  };
  installLocalTypeScriptLoader();
  registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const candidate = new URL(`${specifier}/index.ts`, context.parentURL);
      if (candidate.pathname.startsWith(root) && existsSync(candidate)) return nextResolve(candidate.href, context);
    }
    return nextResolve(specifier, context);
  } });
  const command = async args => {
    const response = await fetch(origin, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args) });
    const body = await response.json();
    if (!response.ok || body.error) throw new Error('READ_ONLY_RECOVERY_STORAGE_FAILED');
    return body.result;
  };
  const { getResearchSession } = await import('../lib/ai/agent/sessionStore.ts');
  const { buildNBAResearchPresentation } = await import('../lib/nba/prediction/gameLines/presentationBridge.ts');
  const { compactNBAResearchDelivery } = await import('../lib/nba/researchDelivery.ts');
  const sessions = [];
  let cursor = '0';
  do {
    const result = await command(['SCAN', cursor, 'MATCH', 'ai-session:*', 'COUNT', 100]);
    cursor = String(result[0]);
    for (const key of result[1]) {
      const id = key.slice('ai-session:'.length);
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      const session = await getResearchSession(id);
      if (session?.sport === 'nba' && session.date === '2026-11-01' && Date.parse(session.generatedAt) >= Date.parse('2026-11-01T16:26:00Z')) sessions.push({ id, session });
    }
  } while (cursor !== '0');
  sessions.sort((first, second) => Date.parse(second.session.generatedAt) - Date.parse(first.session.generatedAt));
  const found = sessions[0];
  if (!found) throw new Error('ACTUAL_PILOT_SESSION_NOT_FOUND');
  writeFileSync(`${directory}/saved-session.json`, JSON.stringify(found.session, null, 2));
  const presentation = buildNBAResearchPresentation(found.session, found.session.queryIntent, []);
  const result = compactNBAResearchDelivery({ reply: 'Real cached NBA research from the approved two-game test. No validated recommendations.',
    results: [], closestMisses: [], toolTrace: [], researchSessionId: found.id, nbaPresentation: presentation,
    meta: { sport: 'nba', date: found.session.date, ...found.session.toolMeta } });
  writeFileSync(`${directory}/research-result.json`, JSON.stringify(result, null, 2));
  const ledger = await command(['HGETALL', 'deepside:odds:auto:v2:day:2026-11-01']);
  const recovery = { recoveredAt: new Date().toISOString(), researchSessionId: found.id, generatedAt: found.session.generatedAt,
    candidatesAnalyzed: found.session.candidates.length, gameCandidates: found.session.gameCandidates?.length ?? 0,
    presentationCandidates: presentation.picks.length, eligibleRankings: presentation.researchRankings.length,
    returnedCards: result.nbaPresentation.picks.length, rankings: presentation.researchRankings,
    exclusionCounts: Object.entries(presentation.researchRankingExclusions.reduce((counts, row) => {
      for (const reason of row.reasons) counts[reason] = (counts[reason] ?? 0) + 1; return counts;
    }, {})), ledger: Object.fromEntries(Array.from({ length: ledger.length / 2 }, (_, index) => [ledger[index * 2], ledger[index * 2 + 1]])),
    providerRequests: 0, storageWrites: 0 };
  writeFileSync(`${directory}/recovery.json`, JSON.stringify(recovery, null, 2));
  console.log(JSON.stringify({ ...recovery, rankings: recovery.rankings.slice(0, 5) }, null, 2));
}