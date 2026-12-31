import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const projectId = 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX';
const cli = '/private/tmp/deepside-vercel-cli/node_modules/.bin/vercel';
const redact = value => !value || /\[(?:SENSITIVE|REDACTED)\]|encrypted|\*{4}/i.test(value);

export function sanitizeConfiguration(envs) {
  const production = envs.filter(entry => Array.isArray(entry.target) && entry.target.includes('production'));
  const byName = new Map(production.map(entry => [entry.key, entry]));
  const readable = name => {
    const entry = byName.get(name);
    return entry && typeof entry.value === 'string' && !redact(entry.value) ? entry.value : null;
  };
  const flags = {};
  for (const name of ['ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_ODDS_AUTO_REFRESH',
    'NBA_FULL_SLATE_PAID_RESEARCH', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT', 'NBA_PROSPECTIVE_COLLECTION_ENABLED']) {
    const value = readable(name)?.trim();
    flags[name] = value == null ? byName.has(name) ? 'UNREADABLE' : 'ABSENT' : ['true', 'false'].includes(value) ? value : 'NON_BOOLEAN';
  }
  const allowed = readable('PAID_RESEARCH_AUTHORIZED_HOSTS');
  const authorizedHosts = allowed == null ? [] : allowed.split(',').map(host => host.trim()).filter(host => /^[a-z0-9.-]+(?::\d+)?$/i.test(host));
  const secretPresence = Object.fromEntries(['THE_ODDS_API_KEY', 'PAID_RESEARCH_OPERATOR_SECRET',
    'VERCEL_AUTOMATION_BYPASS_SECRET', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL',
    'UPSTASH_REDIS_REST_TOKEN', 'CRON_SECRET', 'NBA_COLLECTION_WORKER_SECRET'].map(name => [name, byName.has(name)]));
  return { flags, authorizedHosts, secretPresence, readable };
}

export async function inspectFreeProvider(key, fetcher = fetch) {
  if (typeof key !== 'string' || redact(key)) return { status: 'CREDENTIAL_UNAVAILABLE_OR_REDACTED', requests: 0 };
  const url = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
  url.searchParams.set('apiKey', key);
  let response;
  try { response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(15000), headers: { accept: 'application/json' } }); }
  catch { return { status: 'FREE_ENDPOINT_TRANSPORT_FAILED', requests: 1, retries: 0 }; }
  const lastCost = response.headers.get('x-requests-last');
  const remaining = response.headers.get('x-requests-remaining');
  const used = response.headers.get('x-requests-used');
  if (!response.ok || lastCost !== '0' || remaining == null || !/^\d+$/.test(remaining)
    || !Number.isSafeInteger(Number(remaining))) {
    await response.body?.cancel();
    return { status: 'FREE_BALANCE_NOT_VERIFIED', httpStatus: response.status, requests: 1, retries: 0,
      confirmedZeroCredits: lastCost === '0' };
  }
  let events;
  try { events = await response.json(); } catch { return { status: 'FREE_EVENTS_INVALID_JSON', requests: 1, retries: 0 }; }
  if (!Array.isArray(events)) return { status: 'FREE_EVENTS_INVALID_SHAPE', requests: 1, retries: 0 };
  return { status: 'VERIFIED_ZERO_CREDIT_RESPONSE', observedAt: new Date().toISOString(), requests: 1, retries: 0,
    lastCost: 0, remaining: Number(remaining), used: used != null && /^\d+$/.test(used) ? Number(used) : null,
    events: events.filter(event => /^[a-f0-9]{32}$/.test(event.id) && typeof event.home_team === 'string'
      && typeof event.away_team === 'string' && Number.isFinite(Date.parse(event.commence_time)))
      .map(event => ({ id: event.id, homeTeam: event.home_team, awayTeam: event.away_team, commenceTime: event.commence_time })) };
}

export async function inspectDurableAllowance(env, fetcher = fetch) {
  const prefix = env.KV_REST_API_URL?.trim() || env.KV_REST_API_TOKEN?.trim() ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
  const endpoint = env[`${prefix}_URL`]?.trim();
  const token = env[`${prefix}_TOKEN`]?.trim();
  if (!endpoint || !token || redact(endpoint) || redact(token)) return { status: 'DURABLE_CREDENTIALS_UNAVAILABLE' };
  let url;
  try { url = new URL(endpoint); } catch { return { status: 'DURABLE_CONFIGURATION_INVALID' }; }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !['', '/'].includes(url.pathname) || /[\s"']/.test(token) || /^Bearer\s/i.test(token)) return { status: 'DURABLE_CONFIGURATION_INVALID' };
  const date = new Date().toISOString().slice(0, 10);
  const keys = ['deepside:odds:auto:v2:account', `deepside:odds:auto:v2:day:${date}`];
  const values = [];
  try {
    for (const key of keys) {
      const response = await fetcher(url.origin, { method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(['HGETALL', key]) });
      if (!response.ok) return { status: 'DURABLE_READ_FAILED', httpStatus: response.status };
      const body = await response.json();
      if (body.error || !Array.isArray(body.result) || body.result.length % 2 !== 0) return { status: 'DURABLE_INVALID_RESPONSE' };
      values.push(Object.fromEntries(Array.from({ length: body.result.length / 2 }, (_, index) => [body.result[index * 2], body.result[index * 2 + 1]])));
    }
    const numeric = (value, fallback = null) => value == null ? fallback : /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
    const [account, day] = values;
    const spent = numeric(day.spent, 0), pending = numeric(account.pending, 0);
    const limit = numeric(env.ODDS_REFRESH_MAX_DAILY_CREDITS?.trim(), 300);
    return { status: 'READ_ONLY_DURABLE_OBSERVATION', observedAt: new Date().toISOString(), date,
      dailyLimit: limit, dailySpent: spent, pendingCredits: pending,
      dailyAvailable: limit != null && spent != null && pending != null ? Math.max(0, limit - spent - pending) : null,
      ledgerRemaining: numeric(account.remaining), ledgerBalanceObservedAt: numeric(account.observed),
      minimumProviderReserve: numeric(env.ODDS_REFRESH_MIN_REMAINING?.trim(), 2000), writes: 0 };
  } catch { return { status: 'DURABLE_READ_UNAVAILABLE', writes: 0 }; }
}

export async function main() {
  const report = { checkedAt: new Date().toISOString(), projectId, mode: 'READ_ONLY_NO_PAID_ODDS_NO_DEPLOYMENT',
    productionWrites: 0, paidEndpointRequests: 0 };
  if (process.argv.includes('--runtime')) {
    const configuration = sanitizeConfiguration(Object.entries(process.env).map(([key, value]) => ({ key, value, target: ['production'] })));
    console.log(JSON.stringify({ ...report, configuration: { flags: configuration.flags, authorizedHosts: configuration.authorizedHosts,
      secretPresence: configuration.secretPresence }, provider: await inspectFreeProvider(configuration.readable('THE_ODDS_API_KEY')),
      durableAllowance: await inspectDurableAllowance(process.env) }, null, 2));
    return;
  }
  if (process.argv.includes('--vercel-runtime')) {
    try {
      const output = execFileSync(cli, ['env', 'run', '--environment', 'production', '--project', projectId,
        '--scope', 'deepside', '--', process.execPath, fileURLToPath(import.meta.url), '--runtime'], {
        encoding: 'utf8', timeout: 35000, maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' },
      });
      const start = output.indexOf('{');
      const sanitized = JSON.parse(output.slice(start));
      if (sanitized.mode !== report.mode || sanitized.paidEndpointRequests !== 0) throw new Error('shape');
      console.log(JSON.stringify(sanitized, null, 2));
    } catch { console.log(JSON.stringify({ ...report, status: 'BOUNDED_RUNTIME_CHECK_UNAVAILABLE',
      provider: { requests: 0, status: 'NOT_VERIFIED' } }, null, 2)); }
    return;
  }
  try {
    const result = execFileSync(cli, ['api', `/v9/projects/${projectId}/env?decrypt=true`, '--scope', 'deepside'], {
      encoding: 'utf8', timeout: 25000, maxBuffer: 4 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, VERCEL_TELEMETRY_DISABLED: '1' },
    });
    const payload = JSON.parse(result);
    if (!Array.isArray(payload.envs)) throw new Error('shape');
    const configuration = sanitizeConfiguration(payload.envs);
    Object.assign(report, { configuration: { flags: configuration.flags, authorizedHosts: configuration.authorizedHosts,
      secretPresence: configuration.secretPresence }, provider: await inspectFreeProvider(configuration.readable('THE_ODDS_API_KEY')) });
  } catch { Object.assign(report, { status: 'PRODUCTION_CONFIGURATION_READ_UNAVAILABLE', provider: { requests: 0, status: 'NOT_ATTEMPTED' } }); }
  console.log(JSON.stringify(report, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();