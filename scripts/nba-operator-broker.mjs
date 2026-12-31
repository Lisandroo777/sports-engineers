import { createServer } from 'node:http';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { pathToFileURL } from 'node:url';
import { issueNBAOperatorGrant, issueNBASlateBatchGrant } from '../lib/nba/operatorGrant.ts';
import { validateNBAOperatorBrokerRequest as validateRequest } from '../lib/nba/operatorBrokerScope.mjs';
import { promptOperatorSecret, validateOperatorSecret } from './local-operator-secret.mjs';
import { readPreviewOperatorSecret } from './preview-operator-keychain.mjs';

/** @typedef {import('../lib/nba/operatorGrant.ts').NBAOperatorGrantScope} NBAOperatorGrantScope */
/** @typedef {{ origin: string, secret: string, port?: number, confirm?: (scope: NBAOperatorGrantScope, matchup: string, commenceTime: string, tokenPrefix: string, signal?: AbortSignal) => Promise<boolean>, now?: () => number }} NBAOperatorBrokerOptions */

const HOST = '127.0.0.1';
const PORT = 43127;
const MAX_BODY_BYTES = 16_384;
const IDLE_LIFETIME_MS = 10 * 60_000;
const APPROVAL_LIFETIME_MS = 5 * 60_000;
const FAILURE_GRACE_MS = 60_000;
const fail = (response, status = 400, origin) => send(response, status, { error: 'Operator request rejected.' }, origin);

function send(response, status, body, origin) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...(origin ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true', vary: 'Origin' } : {}) });
  response.end(status === 204 ? undefined : JSON.stringify(body));
}

async function readJson(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) throw new Error('BODY_LIMIT');
  }
  return JSON.parse(body);
}

export async function confirmInTerminal(scope, matchup, commenceTime, tokenPrefix, input = stdin, output = stdout, signal, authorizationExpiresAt) {
  if (!input.isTTY || !output.isTTY) throw new Error('CONFIRMATION_READER_FAILED');
  const authorizationType = authorizationExpiresAt == null ? 'one-run' : 'multi-window slate batch';
  output.write(`\nNBA ${authorizationType} authorization requested\nGame: ${matchup} (${scope.gameId})\nEvent: ${scope.eventId}\n`);
  output.write(`Tipoff: ${commenceTime}\nDate: ${scope.date}\nMarkets: ${scope.markets.join(', ')}\n`);
  output.write(`Regions: ${scope.regions.join(', ')}\nMaximum: ${scope.maxCredits} credits, ${scope.maxRequests} request(s), no retries\nPlan: ${scope.planToken}\n`);
  if (scope.testAuthorization) output.write(`One-off cumulative test authorization: ${scope.testAuthorization.id}; cap ${scope.testAuthorization.maxCredits} credits / ${scope.testAuthorization.maxRequests} requests; expires ${new Date(scope.testAuthorization.expiresAt).toISOString()}. Recovery and replanning reuse this identity; this grant cannot reset or enlarge it.\n`);
  output.write('Requested markets can include previously purchased quotes; this approval permits new paid requests within the exact plan.\n');
  if (authorizationExpiresAt != null) output.write(`Multi-window authorization expires: ${new Date(authorizationExpiresAt).toISOString()}\n`);
  const prompt = createInterface({ input, output, terminal: false });
  const controller = new AbortController();
  const readerClosed = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener('abort', readerClosed, { once: true });
  prompt.once('close', readerClosed);
  input.once('error', readerClosed);
  try {
    while (true) {
      const answer = await prompt.question(`Type APPROVE ${tokenPrefix} to sign this ${authorizationType} grant, or CANCEL: `,
        { signal: controller.signal });
      if (answer === `APPROVE ${tokenPrefix}`) return true;
      if (answer === 'CANCEL') return false;
      output.write('CONFIRMATION_MISMATCH: enter the exact confirmation or CANCEL.\n');
    }
  } catch {
    throw new Error('CONFIRMATION_READER_FAILED');
  } finally {
    input.removeListener('error', readerClosed);
    signal?.removeEventListener('abort', readerClosed);
    prompt.removeListener('close', readerClosed);
    prompt.close();
  }
}

/** @param {NBAOperatorBrokerOptions} options */
export async function startNBAOperatorBroker(options) {
  const { origin, secret, port = PORT, confirm = confirmInTerminal, now = Date.now } = options;
  const allowedOrigin = new URL(origin).origin;
  if (!/^https:\/\/[a-z0-9.-]+\.vercel\.app$/i.test(allowedOrigin) || !Number.isInteger(port) || port !== 0 && (port < 1024 || port > 65535)) {
    throw new Error('CANDIDATE_ORIGIN_OR_PORT_INVALID');
  }
  const operatorSecret = validateOperatorSecret(secret);
  let state = 'idle';
  let failure = 'CONFIRMATION_READER_FAILED';
  let approvedRequest;
  let deadline = 0;
  let timer;
  const controller = new AbortController();
  let boundPort = port;
  const close = () => {
    clearTimeout(timer);
    state = 'closed';
    controller.abort();
    approvedRequest = undefined;
    server.close();
  };
  const failSession = reason => {
    clearTimeout(timer);
    state = 'failed';
    failure = reason;
    approvedRequest = undefined;
    controller.abort();
    timer = setTimeout(close, FAILURE_GRACE_MS);
    timer.unref();
  };
  const expire = () => {
    if (state === 'pending' || state === 'approved') {
      failSession('CONFIRMATION_EXPIRED');
    }
  };
  const server = createServer(async (request, response) => {
    const requestOrigin = request.headers.origin;
    const hostAllowed = request.headers.host === `${HOST}:${boundPort}` || request.headers.host === `localhost:${boundPort}`;
    const remote = request.socket.remoteAddress ?? '';
    const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
    if (!hostAllowed || !loopback || requestOrigin !== allowedOrigin) return fail(response, 403, requestOrigin === allowedOrigin ? allowedOrigin : undefined);
    if (request.method === 'OPTIONS' && (request.url === '/authorize' || request.url === '/result')) return send(response, 204, {}, allowedOrigin);
    if (request.method === 'GET' && request.url === '/result') {
      const issuanceTime = now();
      if ((state === 'pending' || state === 'approved') && issuanceTime >= deadline) expire();
      if (state === 'idle') return fail(response, 409, allowedOrigin);
      if (state === 'pending') return send(response, 202, { status: 'pending' }, allowedOrigin);
      if (state === 'failed') return send(response, 403, { error: failure }, allowedOrigin);
      if (state !== 'approved') return fail(response, 409, allowedOrigin);
      const valid = validateRequest(approvedRequest, issuanceTime, operatorSecret);
      if (!valid) {
        failSession('AUTHORIZATION_EXPIRED');
        return send(response, 403, { error: failure }, allowedOrigin);
      }
      state = 'delivered';
      approvedRequest = undefined;
      try {
        const grant = valid.authorizationExpiresAt == null
          ? issueNBAOperatorGrant(valid.scope, operatorSecret, issuanceTime)
          : issueNBASlateBatchGrant(valid.scope, valid.authorizationExpiresAt, operatorSecret, issuanceTime);
        send(response, 200, { grant, expiresInMs: valid.authorizationExpiresAt == null ? 60_000 : valid.authorizationExpiresAt - issuanceTime }, allowedOrigin);
      } catch {
        failSession('GRANT_ISSUANCE_FAILED');
        return send(response, 403, { error: failure }, allowedOrigin);
      }
      return close();
    }
    if (request.method !== 'POST' || request.url !== '/authorize'
      || !(request.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return fail(response, 404, allowedOrigin);
    let body;
    try { body = await readJson(request); } catch { return fail(response, 400, allowedOrigin); }
    const valid = validateRequest(body, now(), operatorSecret);
    if (!valid) return fail(response, 422, allowedOrigin);
    if (state !== 'idle') return fail(response, 409, allowedOrigin);
    const prefix = valid.scope.planToken.slice(0, 10);
    state = 'pending';
    approvedRequest = body;
    deadline = now() + APPROVAL_LIFETIME_MS;
    clearTimeout(timer);
    timer = setTimeout(expire, APPROVAL_LIFETIME_MS);
    timer.unref();
    send(response, 202, { status: 'pending' }, allowedOrigin);
    Promise.resolve().then(() => confirm === confirmInTerminal
      ? confirm(valid.scope, valid.matchup, valid.commenceTime, prefix, stdin, stdout, controller.signal, valid.authorizationExpiresAt)
      : confirm(structuredClone(valid.scope), valid.matchup, valid.commenceTime, prefix, controller.signal, valid.authorizationExpiresAt))
      .then(confirmed => {
        if (state !== 'pending') return;
        if (now() >= deadline) return expire();
        if (confirmed === true) state = 'approved';
        else failSession('CONFIRMATION_CANCELLED');
      }, () => {
        if (state !== 'pending') return;
        failSession('CONFIRMATION_READER_FAILED');
      });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address();
  const listeningPort = address && typeof address === 'object' ? address.port : port;
  boundPort = listeningPort;
  timer = setTimeout(close, IDLE_LIFETIME_MS);
  timer.unref();
  stdout.write(`NBA operator broker listening at http://${HOST}:${listeningPort}; allowed candidate origin ${allowedOrigin}.\n`);
  return { server, port: listeningPort, close };
}

async function main(args) {
  const originArg = args.find(arg => arg.startsWith('--origin='));
  const prompt = args.includes('--prompt-operator');
  if (!originArg || args.length !== 1 + Number(prompt)) throw new Error('USAGE: node scripts/nba-operator-broker.mjs --origin=https://candidate.vercel.app [--prompt-operator]');
  const secret = prompt ? await promptOperatorSecret() : readPreviewOperatorSecret();
  try { await startNBAOperatorBroker({ origin: originArg.slice('--origin='.length), secret }); }
  catch { throw new Error('OPERATOR_BROKER_START_FAILED'); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
