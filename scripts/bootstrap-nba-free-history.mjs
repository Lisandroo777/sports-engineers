import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT = 'deepsidee';
export const PROJECT_ID = 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX';
export const SEED_SHA256 = '16e429824e64563c1ec7c8c0b806aa5294606da5be46bbbb05167a6de475977d';
const seedURL = new URL(`../reports/nba-v2/nba-v1-watchlist/revision-0001-${SEED_SHA256}.json`, import.meta.url);
const hash = value => createHash('sha256').update(value).digest('hex');

export const HELP = `One-time NBA free-history bootstrap (44 players, minimum 8 games).
Default: local dry-run; no network, environment-file loading, or prompts.

node scripts/bootstrap-nba-free-history.mjs [--dry-run] [--kv-hostname=HOST]
node scripts/bootstrap-nba-free-history.mjs --write \\
  --project=${PROJECT} --project-id=${PROJECT_ID} \\
  --seed-sha256=${SEED_SHA256} --kv-hostname=HOST \\
  --ack-production-write --approval=EXPLICIT_APPROVAL

Write mode requires every guard above and a separately supplied approval.
Use --approval-sha256=HASH instead of --approval to supply its SHA-256.
Dry-run with a hostname reports the exact target-bound approval and hash.
Only inherited KV_REST_API_URL and KV_REST_API_TOKEN are used in write mode.
HOST must exactly match that HTTPS endpoint's hostname (no path or port).
No Vercel lookup is performed: project arguments are operator attestations.
Existing state is never overwritten; lease contention or existing state fails.
Run write mode only with fresh user permission for that production target.
--help must be used alone. Values use --name=value; duplicates are rejected.`;

function parseArgs(args) {
  const boolean = new Set(['dry-run', 'write', 'ack-production-write', 'help']);
  const values = new Set(['project', 'project-id', 'seed-sha256', 'kv-hostname', 'approval', 'approval-sha256']);
  const parsed = {};
  for (const arg of args) {
    const match = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/.exec(arg);
    if (!match) throw new Error('INVALID_ARGUMENT');
    const [, name, value] = match;
    if (Object.hasOwn(parsed, name)) throw new Error('DUPLICATE_ARGUMENT');
    if (boolean.has(name) && value === undefined) parsed[name] = true;
    else if (values.has(name) && value) parsed[name] = value;
    else throw new Error('INVALID_ARGUMENT');
  }
  if (parsed.help && args.length !== 1) throw new Error('HELP_MUST_BE_USED_ALONE');
  if (parsed.write && parsed['dry-run']) throw new Error('CONFLICTING_MODES');
  return parsed;
}

function validateHostname(host) {
  if (typeof host !== 'string' || host.length > 253 || host !== host.toLowerCase()
    || !host.includes('.') || !host.split('.').every(label =>
      /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('INVALID_KV_HOSTNAME');
  }
  return host;
}

export function approvalFor(hostname) {
  return `bootstrap-nba-free-history:production:${PROJECT}:${PROJECT_ID}:${SEED_SHA256}:${validateHostname(hostname)}`;
}

function validateWrite(options, env) {
  if (options.project !== PROJECT || options['project-id'] !== PROJECT_ID) throw new Error('EXPLICIT_PROJECT_REQUIRED');
  if (options['seed-sha256'] !== SEED_SHA256) throw new Error('EXACT_SEED_HASH_REQUIRED');
  const hostname = validateHostname(options['kv-hostname']);
  if (!options['ack-production-write']) throw new Error('PRODUCTION_WRITE_ACK_REQUIRED');
  const approval = approvalFor(hostname);
  if (Boolean(options.approval) === Boolean(options['approval-sha256'])
    || (options.approval ? options.approval !== approval : options['approval-sha256'] !== hash(approval))) {
    throw new Error('EXPLICIT_TARGET_APPROVAL_REQUIRED');
  }
  let endpoint;
  try { endpoint = new URL(env.KV_REST_API_URL); } catch { throw new Error('INVALID_KV_CONFIGURATION'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
    || endpoint.port || !/^\/?$/.test(endpoint.pathname) || endpoint.hostname !== hostname) {
    throw new Error('KV_TARGET_MISMATCH');
  }
  const token = env.KV_REST_API_TOKEN;
  if (typeof token !== 'string' || !token || /[\s"']/.test(token) || /^Bearer/i.test(token) || token === '[SENSITIVE]') {
    throw new Error('INVALID_KV_CONFIGURATION');
  }
}

async function loadSeed() {
  const { readState } = await import('./nba-v1-watchlist-history.mjs');
  return readState(fileURLToPath(seedURL));
}

export async function runBootstrapCLI(args, dependencies = {}) {
  const options = parseArgs(args);
  if (options.help) return { help: HELP };
  if (options['kv-hostname']) validateHostname(options['kv-hostname']);
  if (options.write) validateWrite(options, dependencies.env ?? process.env);
  else if (options['ack-production-write'] || options.approval || options['approval-sha256']) {
    throw new Error('WRITE_APPROVAL_REQUIRES_WRITE_MODE');
  }
  if (options.project && options.project !== PROJECT) throw new Error('EXPLICIT_PROJECT_REQUIRED');
  if (options['project-id'] && options['project-id'] !== PROJECT_ID) throw new Error('EXPLICIT_PROJECT_REQUIRED');
  if (options['seed-sha256'] && options['seed-sha256'] !== SEED_SHA256) throw new Error('EXACT_SEED_HASH_REQUIRED');
  const seed = await (dependencies.loadSeed ?? loadSeed)();
  const { prepareFreeHistoryBootstrap, bootstrapFreeHistoryState } = await import('../lib/nba/historyUpdateBootstrap.ts');
  const prepared = prepareFreeHistoryBootstrap(seed);
  const summary = { project: PROJECT, projectId: PROJECT_ID, originalStateSHA256: prepared.originalStateSHA256,
    watchPlayers: prepared.watchPlayers, minimumGames: prepared.minimumGames, nextDate: prepared.nextDate,
    paidRequests: 0 };
  if (!options.write) {
    const approvalRequired = options['kv-hostname'] ? approvalFor(options['kv-hostname']) : null;
    return { status: 'DRY_RUN_LOCAL_ONLY', ...summary, productionWrites: 0, networkRequests: 0,
      approvalRequired, approvalSHA256: approvalRequired ? hash(approvalRequired) : null };
  }
  validateWrite(options, dependencies.createStore ? dependencies.env ?? process.env : process.env);
  const createStore = dependencies.createStore ?? (await import('../lib/nba/historyUpdateStore.ts')).createHistoryUpdateStore;
  const result = await bootstrapFreeHistoryState(createStore(), seed);
  return { status: 'BOOTSTRAPPED', ...summary, kvHostname: options['kv-hostname'], head: result.head };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  register('./nba-v1-forward-loader.mjs', import.meta.url);
  try {
    const result = await runBootstrapCLI(process.argv.slice(2));
    console.log(result.help ?? JSON.stringify(result, null, 2));
  } catch {
    console.error('Bootstrap refused or failed. Check guards and local seed; no credentials or remote error details are printed.');
    process.exitCode = 1;
  }
}