import { readFileSync } from 'node:fs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const sessionId = '3c77e69f-8d25-44ed-8fb6-3df88248faad';
const args = process.argv.slice(2);
const artifact = args.find(arg => arg.startsWith('--artifact='));
if (args.length !== 1 || (!artifact && args[0] !== '--stored')) {
  throw new Error('Use --stored or --artifact=/path/to/existing-session.json');
}
installLocalTypeScriptLoader();
const transport = globalThis.fetch;
let reads = 0;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  const configured = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const command = JSON.parse(init?.body ?? 'null');
  if (artifact || !configured || url.origin !== new URL(configured).origin || init?.method !== 'POST'
    || !Array.isArray(command) || command.length !== 2 || command[0] !== 'GET'
    || !(command[1] === `ai-session:${sessionId}` || new RegExp(`^ai-session:${sessionId}:chunk:\\d+$`).test(command[1]))) {
    throw new Error('AUDIT_NETWORK_DENIED');
  }
  reads++;
  return transport(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(15000) });
};
try {
  const parsed = artifact ? JSON.parse(readFileSync(artifact.slice('--artifact='.length), 'utf8')) : null;
  const session = artifact ? parsed.session ?? parsed
    : await (await import('../lib/ai/agent/sessionStore.ts')).getResearchSession(sessionId);
  if (!session || session.sport !== 'nba' || session.date !== '2026-11-07') {
    throw new Error('EXACT_SAVED_SESSION_UNAVAILABLE');
  }
  const { auditSavedNBASession } = await import('../lib/nba/savedSessionAudit.ts');
  console.log(JSON.stringify({ status: 'SAVED_SESSION_AUDITED', sessionId, ...auditSavedNBASession(session), storageReads: reads }));
} catch {
  console.log(JSON.stringify({ status: 'EXACT_SAVED_SESSION_AUDIT_UNAVAILABLE', sessionId,
    paidRequests: 0, storageWrites: 0, storageReads: reads,
    blocker: 'Exact session not readable through supplied configuration or artifact. No provider fallback.' }));
  process.exitCode = 1;
} finally {
  globalThis.fetch = transport;
}