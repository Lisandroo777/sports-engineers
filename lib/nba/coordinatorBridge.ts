import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { kvEval } from '../storage/kv';

const bridgePath = '/api/nba/research/coordinator-bridge';
const preparationPath = '/api/nba/research/preparation';
const acquisitionPath = '/api/nba/research/hosted-acquisition';
const requestLifetime = 60_000;
const maxEnvelopeBytes = 40_000;
const maxResponseBytes = 2_000_000;
const cookieNames = new Set(['__Host-deepside_operator', '__Host-deepside_nba_test_authorization']);
const bridgeContext = new AsyncLocalStorage<{ active: boolean }>();
const nonceScript = `-- nba-coordinator-bridge:claim
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local issued = tonumber(ARGV[1])
if not issued or issued > now or now - issued >= 60000 then return 'EXPIRED' end
return redis.call('SET', KEYS[1], 'used', 'NX', 'PX', 60000) or 'REPLAY'`;

type BridgeRequest = {
  version: 1;
  issuedAt: number;
  nonce: string;
  method: 'GET' | 'POST';
  path: string;
  cookie: string;
  grant: string;
  body: string;
};

function bridgeSecret() {
  const secret = process.env.DEEPSIDE2_COORDINATOR_BRIDGE_SECRET;
  if (!secret || secret.length < 32 || /\s|\[(?:SENSITIVE|REDACTED)\]/i.test(secret)) {
    throw new Error('COORDINATOR_BRIDGE_SIGNING_SECRET_INVALID');
  }
  return secret;
}

function websiteOrigin() {
  const value = process.env.DEEPSIDE2_COORDINATOR_WEBSITE_ORIGIN;
  let url: URL;
  try { url = new URL(value ?? ''); } catch { throw new Error('COORDINATOR_BRIDGE_WEBSITE_ORIGIN_INVALID'); }
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.vercel.app') || url.username || url.password
    || url.port || url.search || url.hash || url.pathname !== '/' || url.origin !== value) {
    throw new Error('COORDINATOR_BRIDGE_WEBSITE_ORIGIN_INVALID');
  }
  return url.origin;
}

function signature(payload: string) {
  return createHmac('sha256', bridgeSecret()).update(`nba-coordinator-bridge-v1:${payload}`).digest('hex');
}

function selectedCookies(header: string | null) {
  const found = new Map<string, string>();
  for (const part of (header ?? '').split(';')) {
    const cookie = part.trim();
    const separator = cookie.indexOf('=');
    if (separator < 0) continue;
    const name = cookie.slice(0, separator);
    if (!cookieNames.has(name)) continue;
    if (found.has(name) || /[\r\n]/.test(cookie)) throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
    found.set(name, cookie);
  }
  const result = [...found.values()].join('; ');
  if (result.length > 10_000) throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  return result;
}

function validPath(method: string, value: string) {
  if (method === 'POST') return value === preparationPath || value === acquisitionPath;
  if (method !== 'GET') return false;
  return /^\/api\/nba\/research\/hosted-acquisition\?executionId=[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
}

function coordinatorUrl() {
  let url: URL;
  try { url = new URL(process.env.DEEPSIDE2_COORDINATOR_BRIDGE_URL ?? ''); }
  catch { throw new Error('COORDINATOR_BRIDGE_TARGET_INVALID'); }
  const expected = process.env.DEEPSIDE2_COORDINATOR_BRIDGE_ORIGIN_SHA256;
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.vercel.app') || url.username || url.password
    || url.port || url.search || url.hash || url.pathname !== bridgePath
    || !/^[a-f0-9]{64}$/.test(expected ?? '')
    || createHash('sha256').update(url.origin).digest('hex') !== expected || url.origin === websiteOrigin()) {
    throw new Error('COORDINATOR_BRIDGE_TARGET_INVALID');
  }
  return url;
}

async function readBounded(stream: ReadableStream<Uint8Array> | null, limit: number) {
  if (!stream) return Buffer.alloc(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error('COORDINATOR_BRIDGE_BODY_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks);
}

export function coordinatorBridgeEnabled() {
  return process.env.DEEPSIDE2_COORDINATOR_BRIDGE_ENABLED === 'true';
}

export function coordinatorRequiresBridge() {
  return process.env.DEEPSIDE2_COORDINATOR_RUNTIME === 'true' && bridgeContext.getStore()?.active !== true;
}

const safeBridgeFailureCodePattern =
  /^COORDINATOR_BRIDGE_(?:CONFIG_INVALID|WEBSITE_ROLE_INVALID|COORDINATOR_ROLE_INVALID|PROVIDER_KEY_PRESENT|PROTECTION_BYPASS_INVALID|SIGNING_SECRET_INVALID|WEBSITE_ORIGIN_INVALID|TARGET_INVALID|REQUEST_INVALID|BODY_TOO_LARGE|RESPONSE_INVALID|REPLAY|UNAVAILABLE)$/;

export function safeNBACoordinatorBridgeFailureCode(error: unknown) {
  if (!(error instanceof Error) || !safeBridgeFailureCodePattern.test(error.message)) {
    return 'COORDINATOR_BRIDGE_UNAVAILABLE';
  }
  return error.message;
}

function rejectDiagnosticRequest(stage: string): never {
  console.error('[nba-bridge-diagnostic]', { stage });
  throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
}

export async function forwardToNBACoordinator(request: Request, transport: typeof fetch = fetch) {
  if (!coordinatorBridgeEnabled() || process.env.DEEPSIDE2_COORDINATOR_RUNTIME === 'true'
    || process.env.VERCEL_ENV !== 'preview') throw new Error('COORDINATOR_BRIDGE_WEBSITE_ROLE_INVALID');
  if (process.env.THE_ODDS_API_KEY?.trim() || process.env.ODDS_API_KEY?.trim()) {
    throw new Error('COORDINATOR_BRIDGE_PROVIDER_KEY_PRESENT');
  }
  const url = new URL(request.url);
  const path = `${url.pathname}${url.search}`;
  if (url.origin !== websiteOrigin() || !validPath(request.method, path)
    || request.headers.has('authorization')
    || (request.method === 'POST' && request.headers.get('origin') !== url.origin)) {
    throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  }
  const body = request.method === 'POST' ? (await readBounded(request.body, 10_000)).toString('utf8') : '';
  const grant = request.headers.get('x-deepside-nba-operator-grant') ?? '';
  if (Buffer.byteLength(body) > 10_000 || grant.length > 16_384 || /[\r\n]/.test(grant)
    || path === preparationPath && grant) throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  const envelope: BridgeRequest = { version: 1, issuedAt: Date.now(), nonce: randomBytes(32).toString('hex'),
    method: request.method as 'GET' | 'POST', path, cookie: selectedCookies(request.headers.get('cookie')), grant, body };
  const payload = JSON.stringify(envelope);
  if (Buffer.byteLength(payload) > maxEnvelopeBytes) throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  const bypass = process.env.DEEPSIDE2_COORDINATOR_PROTECTION_BYPASS;
  if (!bypass || bypass.length < 16 || /\s/.test(bypass)) {
    throw new Error('COORDINATOR_BRIDGE_PROTECTION_BYPASS_INVALID');
  }
  const response = await transport(coordinatorUrl(), { method: 'POST', redirect: 'error', cache: 'no-store',
    headers: { 'content-type': 'application/json', 'x-deepside-coordinator-signature': signature(payload),
      'x-deepside-diagnostic-payload-sha256': createHash('sha256').update(payload).digest('hex'),
      'x-vercel-protection-bypass': bypass },
    body: payload, signal: AbortSignal.timeout(320_000) });
  if (response.redirected || !response.body) throw new Error('COORDINATOR_BRIDGE_RESPONSE_INVALID');
  const bodyBytes = await readBounded(response.body, maxResponseBytes);
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json' });
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter && /^\d{1,3}$/.test(retryAfter)) headers.set('Retry-After', retryAfter);
  return new Response(bodyBytes, { status: response.status, headers });
}

export async function receiveNBACoordinatorRequest(request: Request,
  handlers: { preparation: (request: Request) => Promise<Response>;
    acquisition: (request: Request) => Promise<Response>;
    status: (request: Request) => Promise<Response> }) {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.DEEPSIDE2_COORDINATOR_RUNTIME !== 'true'
    || coordinatorBridgeEnabled()) throw new Error('COORDINATOR_BRIDGE_COORDINATOR_ROLE_INVALID');
  const requestUrl = new URL(request.url);
  if (request.method !== 'POST' || requestUrl.pathname !== bridgePath || requestUrl.search) {
    throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  }
  const payload = (await readBounded(request.body, maxEnvelopeBytes)).toString('utf8');
  const supplied = request.headers.get('x-deepside-coordinator-signature') ?? '';
  const expected = signature(payload);
  if (Buffer.byteLength(payload) > maxEnvelopeBytes) rejectDiagnosticRequest('payload_size');
  if (!/^[a-f0-9]{64}$/.test(supplied)) rejectDiagnosticRequest('signature_format');
  if (!timingSafeEqual(Buffer.from(supplied, 'hex'), Buffer.from(expected, 'hex'))) {
    const declaredPayload = request.headers.get('x-deepside-diagnostic-payload-sha256') ?? '';
    const payloadMatches = /^[a-f0-9]{64}$/.test(declaredPayload)
      ? timingSafeEqual(Buffer.from(declaredPayload, 'hex'), createHash('sha256').update(payload).digest()) : null;
    console.error('[nba-bridge-comparison]', { payloadMatches });
    throw new Error('COORDINATOR_BRIDGE_REQUEST_INVALID');
  }
  let value: unknown;
  try { value = JSON.parse(payload); }
  catch { rejectDiagnosticRequest('payload_json'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'body,cookie,grant,issuedAt,method,nonce,path,version') {
    rejectDiagnosticRequest('envelope_shape');
  }
  const input = value as BridgeRequest;
  if (input.version !== 1) rejectDiagnosticRequest('envelope_version');
  if (!Number.isSafeInteger(input.issuedAt)) rejectDiagnosticRequest('timestamp_format');
  if (input.issuedAt > Date.now()) rejectDiagnosticRequest('timestamp_future');
  if (Date.now() - input.issuedAt >= requestLifetime) rejectDiagnosticRequest('timestamp_expired');
  if (typeof input.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(input.nonce)) rejectDiagnosticRequest('nonce_format');
  if (typeof input.path !== 'string' || !validPath(input.method, input.path)) rejectDiagnosticRequest('method_or_path');
  if (typeof input.cookie !== 'string') rejectDiagnosticRequest('cookie_format');
  let selected: string;
  try { selected = selectedCookies(input.cookie); }
  catch { rejectDiagnosticRequest('cookie_format'); }
  if (selected !== input.cookie) rejectDiagnosticRequest('cookie_format');
  if (typeof input.grant !== 'string' || input.grant.length > 16_384 || /[\r\n]/.test(input.grant)) {
    rejectDiagnosticRequest('grant_format');
  }
  if (typeof input.body !== 'string' || Buffer.byteLength(input.body) > 10_000
    || input.method === 'GET' && (input.body || input.grant)
    || input.path === preparationPath && input.grant) rejectDiagnosticRequest('body_or_grant');
  const claimed = await kvEval(nonceScript, [`nba:prediction:v1:coordinator-bridge:${input.nonce}`], [input.issuedAt]);
  if (claimed !== 'OK') throw new Error('COORDINATOR_BRIDGE_REPLAY');
  const origin = websiteOrigin();
  const headers = new Headers({ cookie: input.cookie });
  if (input.method === 'POST') {
    headers.set('origin', origin);
    headers.set('content-type', 'application/json');
  }
  if (input.grant) headers.set('x-deepside-nba-operator-grant', input.grant);
  const forwarded = new Request(`${origin}${input.path}`, { method: input.method, headers,
    ...(input.method === 'POST' ? { body: input.body } : {}) });
  const context = { active: true };
  return bridgeContext.run(context, async () => {
    try {
      if (input.path === preparationPath) return await handlers.preparation(forwarded);
      return await (input.method === 'POST' ? handlers.acquisition(forwarded) : handlers.status(forwarded));
    } finally { context.active = false; }
  });
}
