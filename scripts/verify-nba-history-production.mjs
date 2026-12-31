import { execFileSync } from 'node:child_process';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const projectId = 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX';
const teamId = 'team_Gf1pBKdYCU3m7ej4ZZYJJQTj';
const cli = '/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel';
const prefix = 'nba:free-history:v1:';
const api = endpoint => JSON.parse(execFileSync(cli, ['api', `${endpoint}${endpoint.includes('?') ? '&' : '?'}teamId=${teamId}`,
  '--method', 'GET'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 }));

async function main() {
  register('./nba-v1-forward-loader.mjs', import.meta.url);
  const { readState } = await import('./nba-v1-watchlist-history.mjs');
  const { prepareFreeHistoryBootstrap } = await import('../lib/nba/historyUpdateBootstrap.ts');
  const { approvalFor, SEED_SHA256 } = await import('./bootstrap-nba-free-history.mjs');
  const saved = await readState(fileURLToPath(new URL(`../reports/nba-v2/nba-v1-watchlist/revision-0001-${SEED_SHA256}.json`, import.meta.url)));
  const seed = prepareFreeHistoryBootstrap(saved);
  const project = api(`/v9/projects/${projectId}`);
  if (project.id !== projectId || project.name !== 'deepsidee' || project.accountId !== teamId)
    throw new Error('PROJECT_IDENTITY_MISMATCH');
  const environment = api(`/v10/projects/${projectId}/env?decrypt=true`);
  const production = (environment.envs ?? []).filter(entry => Array.isArray(entry.target) && entry.target.includes('production'));
  const get = name => {
    const matches = production.filter(entry => entry.key === name);
    if (matches.length > 1) throw new Error('AMBIGUOUS_PRODUCTION_ENVIRONMENT');
    const entry = matches[0];
    if (entry && ['KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'].includes(name)
      && !entry.value && entry.id) {
      const individual = api(`/v1/projects/${projectId}/env/${entry.id}?decrypt=true`);
      return individual.value;
    }
    return entry?.value;
  };
  const available = value => typeof value === 'string' && value.length > 0 && value !== '[SENSITIVE]' && value !== '[REDACTED]';
  const family = production.some(entry => ['KV_REST_API_URL', 'KV_REST_API_TOKEN'].includes(entry.key))
    ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
  const url = get(`${family}_URL`), token = get(`${family}_TOKEN`);
  const flags = Object.fromEntries(['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH',
    'NBA_FULL_SLATE_PAID_RESEARCH', 'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'NBA_FREE_HISTORY_UPDATES_ENABLED']
    .map(name => [name, get(name) === 'true' ? 'ENABLED' : get(name) == null ? 'UNSET' : 'DISABLED']));
  const report = { checkedAt: new Date().toISOString(), project: project.name, projectId, teamId,
    seed: { sha256: seed.originalStateSHA256, players: seed.watchPlayers, observations: seed.payload.observations.length,
      sourceReceipts: seed.payload.sources.length, pendingGames: seed.payload.pendingGames.length },
    flags, cronSecretUsable: available(get('CRON_SECRET')) && get('CRON_SECRET').length >= 32,
    connection: 'UNVERIFIED_REDACTED_OR_MISSING', kvFamily: family, kvHostname: null,
    historyHeadExists: null, historyKeyCount: null, historyKeyScanComplete: false, initializationReady: false,
    approvalSHA256: null, productionWrites: 0 };
  if (available(url) && available(token)) {
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || endpoint.port || !/^\/?$/.test(endpoint.pathname) || /\s/.test(token)) throw new Error('INVALID_KV_CONFIGURATION');
    report.kvHostname = endpoint.hostname;
    const command = async args => {
      if (!['PING', 'GET', 'SCAN'].includes(args[0])) throw new Error('READ_ONLY_COMMAND_REQUIRED');
      const response = await fetch(endpoint.origin, { method: 'POST', headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(args),
        signal: AbortSignal.timeout(10000), redirect: 'error' });
      if (!response.ok) throw new Error('KV_READ_PROBE_FAILED');
      const data = await response.json();
      if (data.error) throw new Error('KV_READ_COMMAND_FAILED');
      return data.result;
    };
    if (await command(['PING']) !== 'PONG') throw new Error('KV_PING_FAILED');
    report.connection = 'PING_VERIFIED';
    report.historyHeadExists = (await command(['GET', `${prefix}head`])) !== null;
    let cursor = '0';
    const keys = new Set();
    for (let page = 0; page < 100; page++) {
      const result = await command(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 100]);
      cursor = String(result[0]);
      result[1].forEach(key => keys.add(key));
      if (cursor === '0') { report.historyKeyScanComplete = true; break; }
    }
    report.historyKeyCount = keys.size;
    report.initializationReady = !report.historyHeadExists && keys.size === 0 && report.historyKeyScanComplete;
    report.approvalSHA256 = createHash('sha256').update(approvalFor(endpoint.hostname)).digest('hex');
  }
  console.log(JSON.stringify(report, null, 2));
}
main().catch(() => { console.error('Read-only production verification failed; credentials and raw API errors suppressed.'); process.exitCode = 1; });