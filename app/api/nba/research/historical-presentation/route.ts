import { kvEval, kvGetJson } from '../../../../../lib/storage/kv';
import { previewStoragePrefix } from '../../../../../lib/storage/previewNamespace';
import { savedResearchReadAuthorized, savedResearchReadCookie, savedResearchSigningConfigured } from '../../../../../lib/nba/savedResearchAccess';
import { HISTORICAL_BOOTSTRAP_DATE, HISTORICAL_BOOTSTRAP_ID, historicalBytesHash, historicalDisplay,
  verifyHistoricalPresentationPayload } from '../../../../../lib/nba/historicalPresentationBootstrap';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const key = `nba-historical-presentation:v1:${HISTORICAL_BOOTSTRAP_ID}`;
const allowed = () => process.env.VERCEL_ENV === 'preview'
  && previewStoragePrefix() === 'preview:deepside-nba-research-v1:' && savedResearchSigningConfigured();

export async function POST(request: Request) {
  try {
    if (!allowed()) return Response.json({ error: 'Unavailable.' }, { status: 404, headers });
    const capabilityHash = process.env.NBA_HISTORICAL_BOOTSTRAP_CAPABILITY_SHA256;
    const expiry = Date.parse(process.env.NBA_HISTORICAL_BOOTSTRAP_EXPIRES_AT ?? '');
    const capability = request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (!capabilityHash || !/^[a-f0-9]{64}$/.test(capabilityHash) || !Number.isFinite(expiry) || Date.now() >= expiry
      || !capability || historicalBytesHash(capability) !== capabilityHash
      || request.headers.get('origin') !== new URL(request.url).origin) {
      return Response.json({ error: 'Bootstrap access denied.' }, { status: 403, headers });
    }
    if (Number(request.headers.get('content-length') ?? 0) > 1000000) return Response.json({ error: 'Payload rejected.' }, { status: 413, headers });
    const text = await request.text();
    if (Buffer.byteLength(text) > 1000000) return Response.json({ error: 'Payload rejected.' }, { status: 413, headers });
    let payload;
    try { payload = verifyHistoricalPresentationPayload(JSON.parse(text)); }
    catch { return Response.json({ error: 'Payload rejected.' }, { status: 400, headers }); }
    const cookie = savedResearchReadCookie(HISTORICAL_BOOTSTRAP_ID, HISTORICAL_BOOTSTRAP_DATE);
    const reserved = await kvEval<string>("return redis.call('SET', KEYS[1], ARGV[1], 'NX') or ''", [`${key}:reservation`], ['CLAIMED_NO_RETRY']);
    if (reserved !== 'OK') return Response.json({ error: 'Bootstrap already consumed. No retry.' }, { status: 409, headers });
    const written = await kvEval<string>("return redis.call('SET', KEYS[1], ARGV[1], 'NX') or ''", [key], [JSON.stringify(payload)]);
    if (written !== 'OK') throw new Error('Bootstrap state uncertain.');
    const read = await kvGetJson<{ presentation: string; receipt: string }>(key);
    if (!read || read.presentation !== payload.presentation || read.receipt !== payload.receipt) throw new Error('Bootstrap state uncertain.');
    return Response.json({ imported: true, count: 17, historicalOnly: true, fullSessionImported: false },
      { headers: { ...headers, 'Set-Cookie': cookie } });
  } catch {
    return Response.json({ error: 'Bootstrap failed or uncertain; do not retry.' }, { status: 503, headers });
  }
}

export async function GET(request: Request) {
  try {
    if (!allowed()) return Response.json({ error: 'Unavailable.' }, { status: 404, headers });
    if (!savedResearchReadAuthorized(request, HISTORICAL_BOOTSTRAP_ID, HISTORICAL_BOOTSTRAP_DATE)) {
      return Response.json({ error: 'Historical presentation access denied.' }, { status: 403, headers });
    }
    const payload = await kvGetJson<{ presentation: string; receipt: string }>(key);
    if (!payload) return Response.json({ error: 'Historical presentation not imported.' }, { status: 404, headers });
    return Response.json(historicalDisplay(payload), { headers });
  } catch { return Response.json({ error: 'Historical presentation unavailable.' }, { status: 503, headers }); }
}