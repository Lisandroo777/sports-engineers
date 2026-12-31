import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module';
import fs, { appendFileSync, closeSync, fsyncSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const main = resolve(process.cwd());
const typescript = createRequire(import.meta.url)('typescript');
const [root, mode, directoryName = 'ledger', fence = 'closed'] = process.argv.slice(2);
if (process.env.NODE_ENV !== 'test' || !['closed', 'hypothetical'].includes(fence)) throw new Error('OFFLINE_FIXTURE_ONLY');
if (mode === 'raw-response') {
  const originalOpen = fs.openSync;
  const originalFsync = fs.fsyncSync;
  let responseFd;
  fs.openSync = (...args) => {
    const fd = originalOpen(...args);
    if (typeof args[0] === 'string' && args[0].endsWith('.provider-response.json')) responseFd = fd;
    return fd;
  };
  fs.fsyncSync = fd => {
    originalFsync(fd);
    if (fd === responseFd) process.kill(process.pid, 'SIGKILL');
  };
  syncBuiltinESMExports();
}
registerHooks({ resolve(specifier, context, nextResolve) {
  try { return nextResolve(specifier, context); }
  catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.') || /\.[cm]?[jt]s$/.test(specifier)) throw error;
    return nextResolve(`${specifier}.ts`, context);
  }
}, load(url, context, nextLoad) {
  // Only this synthetic child substitutes a future proven fence for legacy
  // post-dispatch crash tests. The closed-mode restart test uses the real gate.
  if (fence === 'hypothetical' && url.endsWith('/lib/nba/prediction/v1AcquisitionConsistencyGate.ts')) {
    return { format: 'module', shortCircuit: true, source: 'export function assertV1AcquisitionConsistencyProven() {}' };
  }
  if (url.endsWith('/lib/odds/autoRefreshLedger.ts')) return { format: 'module', shortCircuit: true,
    source: typescript.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
      compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
    }).outputText };
  if (url.endsWith('/lib/storage/kv.ts')) return { format: 'module', shortCircuit: true, source: `
    import { execFile } from 'node:child_process';
    import { promisify } from 'node:util';
    export const hasDurableKV = () => true;
    // The fixture supplies only its Unix-socket Redis transport. It has no
    // hosted/shared endpoint identity and must not claim one.
    export const getSharedAcquisitionLedgerStatus = () => ({
      configured: false, source: null, identity: null, namespace: 'deepside:odds:auto:v2:',
    });
    export const allowLocalPersistenceFallback = () => false;
    const unexpectedStorage = () => { throw new Error('UNEXPECTED_FIXTURE_STORAGE'); };
    // The real cache-only guard imports the odds client and its cache modules.
    // Keep those imports real, but forbid incidental cache/session access.
    export const kvGetJson = unexpectedStorage;
    export const kvSetJson = unexpectedStorage;
    export const kvSetNx = unexpectedStorage;
    export const kvDel = unexpectedStorage;
    export const kvDeleteByPrefix = unexpectedStorage;
    export async function kvEval(script, keys, args) {
      const { stdout } = await promisify(execFile)(process.env.TEST_REDIS_CLI,
        ['-s', process.env.TEST_REDIS_SOCKET, '--json', 'EVAL', script, String(keys.length), ...keys, ...args.map(String)]);
      return JSON.parse(stdout);
    }
  ` };
  return nextLoad(url, context);
} });

globalThis.fetch = () => { throw new Error('UNEXPECTED_NETWORK'); };
const { createLocalSlateApprovalScope } = await import(pathToFileURL(join(main, 'lib/nba/prediction/localSlateApprovalScope.ts')));
const { initializeLocalSlateLedger } = await import(pathToFileURL(join(main, 'lib/nba/prediction/localSlateAcquisitionLedger.ts')));
const { dispatchLocalSlateEvent } = await import(pathToFileURL(join(main, 'lib/nba/prediction/localSlatePaidDispatcher.ts')));
const { issueNBAOperatorGrant } = await import(pathToFileURL(join(main, 'lib/nba/operatorGrant.ts')));

const directory = join(root, directoryName);
const eventId = 'a'.repeat(32);
const now = Date.parse('2026-11-23T22:00:00Z');
const secret = 'synthetic-only-operator-secret-1234567890';
const markets = ['player_points', 'player_rebounds', 'player_assists'];
const regions = ['us', 'us2'];
const game = { gameId: '401910036', eventId, home: 'Charlotte Hornets', away: 'Memphis Grizzlies',
  scheduledStart: '2026-11-24T00:00:00Z', providerStart: '2026-11-24T00:10:00Z', offsetMinutes: 10,
  conservativeCutoff: '2026-11-24T00:00:00.000Z', expectedCredits: 6,
  path: `/v4/sports/basketball_nba/events/${eventId}/odds` };
const approvalScope = createLocalSlateApprovalScope({ slateDate: '2026-11-23', games: [game], markets, regions, oddsFormat: 'american', nowMs: now });
const unsigned = { version: 1, mode: 'OFFLINE_PROPOSAL_NO_DISPATCH', slateDate: '2026-11-23', evaluatedAt: new Date(now).toISOString(),
  discoverySha256: '1'.repeat(64), scoreboardSha256: '2'.repeat(64), markets, regions, oddsFormat: 'american', maximumRequests: 1,
  expectedCredits: 6, retries: 0, games: [game], excluded: [], approvalScope, paidAuthorization: 'NOT_GRANTED' };
const actualUnsigned = mode === 'ledger-mismatch' ? { ...unsigned, discoverySha256: '3'.repeat(64) } : unsigned;
const plan = { ...actualUnsigned, planSha256: createHash('sha256').update(JSON.stringify(actualUnsigned)).digest('hex') };
if (mode === 'init') {
  mkdirSync(directory, { mode: 0o700 });
  initializeLocalSlateLedger(directory, plan, 6);
  process.send({ stage: 'initialized', planSha256: plan.planSha256 });
} else {
  const signedGrant = issueNBAOperatorGrant({ date: plan.slateDate, planToken: approvalScope.scopeSha256, gameId: game.gameId, eventId,
    markets, refreshMarkets: markets, regions, maxCredits: 6, maxRequests: 1 }, secret, now);
  const approval = { kind: 'LOCAL_PAID_NBA_SLATE_APPROVAL', scopeSha256: approvalScope.scopeSha256, budgetCredits: 6,
    maximumRequests: 1, expiresAt: approvalScope.expiresAt, operator: 'synthetic-test', signedGrant };
  const wait = stage => { process.send({ stage }); return new Promise(() => {}); };
  const status = { gameId: game.gameId, eventId, home: game.home, away: game.away, scheduledStart: game.scheduledStart,
    observedAt: new Date(now).toISOString(), name: 'STATUS_SCHEDULED', state: 'pre', completed: false };
  const body = JSON.stringify({ id: eventId, sport_key: 'basketball_nba', home_team: game.home, away_team: game.away,
    commence_time: game.providerStart, bookmakers: [{ markets: [{ key: 'player_points' }] }] });
  const mockFetch = async () => {
    if (mode === 'claimed') return wait('claimed');
    const calls = join(root, 'mock-calls.jsonl');
    appendFileSync(calls, `${JSON.stringify({ eventId, directory: directoryName })}\n`);
    const fd = openSync(calls, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    if (mode === 'inflight') return wait('inflight');
    if (mode === 'response') {
      let delivered = false;
      return new Response(new ReadableStream({ pull(controller) {
        if (!delivered) { delivered = true; controller.enqueue(new TextEncoder().encode(body)); }
        else return wait('response');
      } }), { status: 200, headers: { 'x-requests-last': '6' } });
    }
    return new Response(body, { status: 200, headers: { 'x-requests-last': '6' } });
  };
  try {
    const result = await dispatchLocalSlateEvent({ directory, plan: mode === 'mismatch' ? { ...plan, expectedCredits: 12 } : plan,
      eventId, approval, apiKey: mode === 'unsafe-key' ? 'not_a_synthetic_key' : 'synthetic_test_key',
      operatorSecret: secret, now: () => now, timeoutMs: 30000,
      checkStatus: async () => {
        if (mode === 'unsafe-key') appendFileSync(join(root, 'unexpected-status'), 'called');
        return mode === 'before' ? wait('before') : status;
      }, fetch: mockFetch });
    if (mode === 'completed') await wait('completed');
    else process.send({ stage: 'success', result });
  } catch (error) {
    process.send({ stage: 'rejected', message: error.message });
  }
}
process.disconnect();