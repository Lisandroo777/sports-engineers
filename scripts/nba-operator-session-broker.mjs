import { createServer } from 'node:http';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { isAbsolute } from 'node:path';
import { promptOperatorSecret } from './local-operator-secret.mjs';
import { readPreviewOperatorSecret } from './preview-operator-keychain.mjs';

const execute = promisify(execFile);

function popupPage(origin) {
  const nonce = randomBytes(16).toString('base64');
  const script = `
    const expectedOrigin = ${JSON.stringify(origin)};
    const openerWindow = window.opener;
    let started = false;
    window.addEventListener('message', async event => {
      if (started || !openerWindow || event.source !== openerWindow || event.origin !== expectedOrigin
        || !event.data || event.data.type !== 'deepside-operator-challenge') return;
      started = true;
      try {
        const response = await fetch('/popup/activate', { method: 'POST',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(event.data.challenge) });
        if (!response.ok) throw new Error('Rejected');
        const grant = await response.json();
        openerWindow.postMessage({ type: 'deepside-operator-grant', grant }, expectedOrigin);
      } catch {
        openerWindow.postMessage({ type: 'deepside-operator-error' }, expectedOrigin);
      }
    });
    if (openerWindow) openerWindow.postMessage({ type: 'deepside-operator-ready' }, expectedOrigin);
  `;
  return {
    body: `<!doctype html><meta charset="utf-8"><title>Local operator verification</title><p>Verifying the operator session. Return to the Preview tab.</p><script nonce="${nonce}">${script}</script>`,
    csp: `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

export async function startOperatorSessionBroker({ origin, secret, identity, port = 43128 }) {
  if (!/^https:\/\/deepsidee-[a-z0-9]+-deepside\.vercel\.app$/.test(origin)
    || identity.id !== 'F8cWoMql0tqKB80Bpx4ua5Aa' || identity.username !== 'lisandroo777'
    || typeof secret !== 'string' || secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) {
    throw new Error('OPERATOR_IDENTITY_OR_CONFIGURATION_REJECTED');
  }
  let used = false;
  let boundPort = port;
  const server = createServer(async (request, response) => {
    const remote = request.socket.remoteAddress;
    const loopbackOrigin = `http://127.0.0.1:${boundPort}`;
    const headers = { 'content-type': 'application/json', 'cache-control': 'no-store',
      'access-control-allow-origin': origin, 'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'content-type', 'access-control-allow-private-network': 'true', vary: 'Origin' };
    const send = (status, body) => { response.writeHead(status, headers); response.end(JSON.stringify(body)); };
    if (remote === '127.0.0.1' && request.headers.host === `127.0.0.1:${boundPort}`
      && request.url === '/popup' && request.method === 'GET') {
      const page = popupPage(origin);
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
        'content-security-policy': page.csp, 'x-frame-options': 'DENY',
        'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      return response.end(page.body);
    }
    const popupRequest = request.url === '/popup/activate';
    const directRequest = ['/activate', '/verify-bootstrap'].includes(request.url);
    if (remote !== '127.0.0.1' || request.headers.host !== `127.0.0.1:${boundPort}`
      || !(directRequest && request.headers.origin === origin
        || popupRequest && request.headers.origin === loopbackOrigin)) {
      console.error('OPERATOR_BROKER_ORIGIN_REJECTED', JSON.stringify({ remote, origin: request.headers.origin,
        host: request.headers.host, method: request.method, path: request.url }));
      return send(403, { error: 'Rejected' });
    }
    if (request.method === 'OPTIONS' && directRequest) return send(204, null);
    if (request.method !== 'POST' || used || !request.headers['content-type']?.startsWith('application/json')) return send(403, { error: 'Rejected' });
    try {
      let text = '';
      for await (const chunk of request) {
        text += chunk;
        if (Buffer.byteLength(text) > 2048) throw new Error('LIMIT');
      }
      const input = JSON.parse(text), now = Date.now();
      if (request.url === '/verify-bootstrap') {
        if (typeof input.cookie !== 'string' || input.cookie.length > 1024 || typeof input.challenge !== 'string') throw new Error('INVALID');
        const [nonce, issued, signature] = input.cookie.split('.');
        const validShape = /^[a-f0-9]{64}$/.test(nonce ?? '') && /^\d+$/.test(issued ?? '') && /^[a-f0-9]{64}$/.test(signature ?? '')
          && input.cookie.split('.').length === 3;
        const expected = createHmac('sha256', secret).update(`deepside-nba-operator-bootstrap-v1:${origin}:${nonce}:${issued}`).digest('hex');
        const localCredentialMatchesServerSignature = validShape && timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'));
        return send(200, { validShape, localCredentialMatchesServerSignature,
          browserChallengeMatches: validShape && createHash('sha256').update(nonce).digest('hex') === input.challenge,
          bootstrapIssuedAtMs: Number(issued), notExpired: validShape && now < Number(issued) + 120_000 });
      }
      if (Object.keys(input).sort().join(',') !== 'challenge,expiresAtMs,origin'
        || input.origin !== origin || !/^[a-f0-9]{64}$/.test(input.challenge)
        || !Number.isSafeInteger(input.expiresAtMs) || input.expiresAtMs <= now || input.expiresAtMs > now + 122_000) throw new Error('INVALID');
      if (used) throw new Error('USED');
      used = true;
      const issuedAtMs = input.expiresAtMs - 120_000;
      const payload = JSON.stringify({ version: 1, subject: identity.id, username: identity.username,
        origin, challenge: input.challenge, issuedAtMs, expiresAtMs: input.expiresAtMs,
        nonce: randomBytes(32).toString('hex'), purpose: 'nba-research-operator' });
      const signature = createHmac('sha256', secret).update(`deepside-nba-operator-activation-v1:${payload}`).digest('hex');
      send(200, { payload, signature });
      console.log('Operator session broker issued its one-use grant.');
      server.close();
    } catch { console.error('OPERATOR_BROKER_CHALLENGE_REJECTED'); send(403, { error: 'Rejected' }); }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  boundPort = server.address().port;
  const timer = setTimeout(() => {
    console.log('Operator session broker expired without issuing a grant.');
    server.close();
  }, 10 * 60_000);
  timer.unref();
  server.once('close', () => clearTimeout(timer));
  return server;
}

async function main() {
  const args = process.argv.slice(2);
  const originArg = args.find(argument => argument.startsWith('--origin='));
  const cliArg = args.find(argument => argument.startsWith('--vercel-cli='));
  const prompt = args.includes('--prompt-operator');
  if (!originArg || args.length !== 1 + Number(Boolean(cliArg)) + Number(prompt)
    || args.some(argument => argument !== originArg && argument !== cliArg && argument !== '--prompt-operator')
    || cliArg && !isAbsolute(cliArg.slice('--vercel-cli='.length))) throw new Error('ORIGIN_OR_CLI_ARGUMENT_INVALID');
  const { stdout } = cliArg
    ? await execute(process.execPath, [cliArg.slice('--vercel-cli='.length), 'api', '/v2/user'], { timeout: 30_000 })
    : await execute('npx', ['--yes', 'vercel', 'api', '/v2/user'], { timeout: 30_000 });
  const identity = JSON.parse(stdout).user;
  if (identity.id !== 'F8cWoMql0tqKB80Bpx4ua5Aa' || identity.username !== 'lisandroo777') throw new Error('OPERATOR_IDENTITY_REJECTED');
  const secret = prompt ? await promptOperatorSecret() : readPreviewOperatorSecret();
  await startOperatorSessionBroker({ origin: originArg.slice(9), secret, identity });
  console.log('Operator identity verified; one-shot session broker ready on 127.0.0.1:43128. No paid authority granted.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('OPERATOR_SESSION_BROKER_REJECTED'); process.exitCode = 1; });
}