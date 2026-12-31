import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readV1DiscoveryEvidence } from './v1DiscoveryEvidence';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const endpoint = 'https://api.the-odds-api.com/v4/sports/basketball_nba/events';
const maxLifetime = 120_000;
const timeoutMs = 15_000;
const bodyLimit = 2_000_000;
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const validSecret = (value: string) => typeof value === 'string' && value.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(value);
const claimScript = `-- nba-v1-discovery-dispatch-claim
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
if now < tonumber(ARGV[1]) or now >= tonumber(ARGV[2]) then return 'EXPIRED' end
if not redis.call('SET', KEYS[1], 'claimed', 'NX') then return 'ALREADY_CLAIMED' end
return 'CLAIMED'`;

type Authorization = Readonly<{ payload: string; signature: string }>;
type Dependencies = Readonly<{
  operatorSecret: string;
  evidenceSecret: string;
  apiKey: string;
  redis: { execute(script: string, keys: string[], args: string[]): Promise<unknown> };
  archive: V1ReceiptArchive;
  dispatch: (request: Request) => Promise<Response>;
}>;

function serverOnly() {
  if (typeof window !== 'undefined') throw new Error('V1_DISCOVERY_SERVER_ONLY');
}

function sign(secret: string, payload: string) {
  return createHmac('sha256', secret).update(`deepside-v1-discovery-authorization-v1:${payload}`).digest('hex');
}

export function issueV1DiscoveryAuthorization(operatorSecret: string): Authorization {
  serverOnly();
  if (!validSecret(operatorSecret)) throw new Error('V1_DISCOVERY_AUTH_INVALID');
  // Keep the signed lifetime bounded while allowing modest Redis clock lag.
  const authorizedAtMs = Date.now() - 5_000;
  const payload = JSON.stringify({ version: 1, purpose: 'nba-events-zero-credit', nonce: randomBytes(32).toString('hex'),
    authorizedAtMs, expiresAtMs: authorizedAtMs + maxLifetime });
  return Object.freeze({ payload, signature: sign(operatorSecret, payload) });
}

function verifyAuthorization(authorization: Authorization, secret: string) {
  if (!validSecret(secret) || !authorization || typeof authorization.payload !== 'string' || authorization.payload.length > 1024
    || typeof authorization.signature !== 'string' || !/^[a-f0-9]{64}$/.test(authorization.signature)
    || !timingSafeEqual(Buffer.from(sign(secret, authorization.payload), 'hex'), Buffer.from(authorization.signature, 'hex'))) {
    throw new Error('AUTH');
  }
  const value = JSON.parse(authorization.payload);
  const now = Date.now();
  if (!value || value.version !== 1 || value.purpose !== 'nba-events-zero-credit' || !/^[a-f0-9]{64}$/.test(value.nonce)
    || !Number.isSafeInteger(value.authorizedAtMs) || !Number.isSafeInteger(value.expiresAtMs)
    || value.authorizedAtMs > now || now >= value.expiresAtMs || value.expiresAtMs - value.authorizedAtMs > maxLifetime
    || value.expiresAtMs <= value.authorizedAtMs) throw new Error('AUTH');
  return value as { nonce: string; authorizedAtMs: number; expiresAtMs: number };
}

function containsSecret(value: unknown, secrets: string[]): boolean {
  if (typeof value === 'string') {
    let decoded = value;
    try { decoded = decodeURIComponent(value); } catch { }
    return secrets.some(secret => value.includes(secret) || decoded.includes(secret)
      || value.includes(Buffer.from(secret).toString('base64')) || decoded.includes(Buffer.from(secret).toString('base64')));
  }
  if (Array.isArray(value)) return value.some(item => containsSecret(item, secrets));
  if (value && typeof value === 'object') return Object.entries(value).some(([key, item]) =>
    /^(api[_-]?key|authorization|access[_-]?token|password|secret)$/i.test(key)
    || containsSecret(key, secrets) || containsSecret(item, secrets));
  return false;
}

async function boundedBody(response: Response): Promise<Buffer> {
  if (!response.body) throw new Error('BODY');
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > bodyLimit) { void reader.cancel().catch(() => {}); throw new Error('BODY'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  if (!length) throw new Error('BODY');
  return Buffer.concat(chunks, length);
}

export async function produceV1DiscoveryEvidence(authorization: Authorization, dependencies: Dependencies): Promise<Readonly<{ key: string; noRetry: true; providerRemaining?: string }>> {
  serverOnly();
  let stage = 'AUTH';
  try {
    const { operatorSecret, evidenceSecret, apiKey, redis, archive, dispatch } = dependencies;
    const verified = verifyAuthorization(authorization, operatorSecret);
    if (!validSecret(evidenceSecret) || typeof apiKey !== 'string' || !/^[a-zA-Z0-9_-]{16,256}$/.test(apiKey)
      || typeof redis?.execute !== 'function' || typeof archive?.save !== 'function' || typeof archive?.read !== 'function'
      || typeof dispatch !== 'function') throw new Error('CONFIG');
    const url = new URL(endpoint);
    url.searchParams.set('apiKey', apiKey);
    const controller = new AbortController();
    const request = new Request(url, { method: 'GET', redirect: 'error', headers: { accept: 'application/json' }, signal: controller.signal });
    stage = 'CLAIM';
    const claimed = await redis.execute(claimScript, [`nba:prediction:v1:discovery-dispatch:${hash(verified.nonce)}`],
      [String(verified.authorizedAtMs), String(verified.expiresAtMs)]);
    if (claimed !== 'CLAIMED') throw new Error('CLAIM');
    stage = 'DISPATCH';
    const started = Date.now();
    if (started < verified.authorizedAtMs || started >= verified.expiresAtMs) throw new Error('EXPIRED');
    const deadline = Math.min(timeoutMs, verified.expiresAtMs - started);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('TIMEOUT')); }, deadline); });
    let body: Buffer;
    let completed: number;
    let providerRemaining: string | undefined;
    try {
      const response = await Promise.race([dispatch(request), timeout]);
      stage = 'RESPONSE';
      if (response.status !== 200 || response.redirected || response.url !== request.url
        || response.headers.get('x-requests-last') !== '0'
        || ['set-cookie', 'authorization', 'proxy-authorization', 'x-api-key'].some(name => response.headers.has(name))
        || containsSecret([...response.headers.entries()], [apiKey, operatorSecret, evidenceSecret])) throw new Error('RESPONSE');
      const remaining = response.headers.get('x-requests-remaining');
      if (remaining !== null) {
        if (!/^(0|[1-9]\d*)$/.test(remaining) || !Number.isSafeInteger(Number(remaining))) throw new Error('RESPONSE');
        providerRemaining = remaining;
      }
      stage = 'BODY';
      body = await Promise.race([boundedBody(response), timeout]);
      completed = Date.now();
    } finally { if (timer) clearTimeout(timer); controller.abort(); }
    if (completed < started || completed >= verified.expiresAtMs) throw new Error('CLOCK');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body);
    const events: unknown = JSON.parse(text);
    const secrets = [apiKey, operatorSecret, evidenceSecret];
    if (!Array.isArray(events) || containsSecret(text, secrets) || containsSecret(events, secrets)) throw new Error('BODY');
    const payload = JSON.stringify({ version: 1, url: endpoint, status: 200, redirected: false, actualCredits: 0,
      requestCostHeader: '0', authorizedAt: new Date(verified.authorizedAtMs).toISOString(),
      authorizationExpiresAt: new Date(verified.expiresAtMs).toISOString(), startedAt: new Date(started).toISOString(),
      completedAt: new Date(completed).toISOString(), bodyBase64: body.toString('base64'), bodySha256: hash(body) });
    const signature = createHmac('sha256', evidenceSecret).update(`deepside-v1-discovery-evidence-v1:${payload}`).digest('hex');
    const envelope = Buffer.from(JSON.stringify({ payload, signature }));
    if (containsSecret(envelope.toString('utf8'), secrets)) throw new Error('LEAK');
    const key = hash(envelope);
    if (secrets.some(secret => key.includes(secret))) throw new Error('LEAK');
    stage = 'ARCHIVE';
    if (await archive.save(key, envelope) !== true) throw new Error('SAVE');
    const stored = await archive.read(key);
    if (!(stored instanceof Uint8Array) || !Buffer.from(stored).equals(envelope)) throw new Error('READBACK');
    await readV1DiscoveryEvidence(archive, key, evidenceSecret);
    return Object.freeze({ key, noRetry: true, ...(providerRemaining !== undefined ? { providerRemaining } : {}) });
  } catch {
    throw Object.assign(new Error(`V1_DISCOVERY_PRODUCER_FAILED:${stage}`), { noRetry: true });
  }
}