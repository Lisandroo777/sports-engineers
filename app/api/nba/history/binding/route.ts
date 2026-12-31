import { createHash, timingSafeEqual } from 'node:crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const expectedHostname = 'safe-chigger-197171.upstash.io';
const prefix = 'nba:free-history:v1:';
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Authorization' };

export async function GET(request: Request) {
  const expectedDigest = process.env.NBA_BINDING_DIAGNOSTIC_TOKEN_SHA256;
  const expiresAt = Date.parse(process.env.NBA_BINDING_DIAGNOSTIC_EXPIRES_AT ?? '');
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1];
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const remaining = expiresAt - Date.now();
  if (!expectedDigest || !/^[a-f0-9]{64}$/.test(expectedDigest)
    || !Number.isFinite(remaining) || remaining <= 0 || remaining > 15 * 60000
    || !bearer || !/^[A-Za-z0-9_-]{43,128}$/.test(bearer)
    || !timingSafeEqual(Buffer.from(expectedDigest, 'hex'), digest(bearer)))
    return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  if (new URL(request.url).search)
    return Response.json({ error: 'Query parameters are not supported.' }, { status: 400, headers });
  try {
    if (process.env.VERCEL_PROJECT_ID !== 'prj_2CRnpPDWhD11h4qCPxVZKECqkoZX'
      || process.env.VERCEL_ENV !== 'production')
      return Response.json({ status: 'WRONG_RUNTIME', hostnameMatch: null }, { status: 409, headers });
    const family = process.env.KV_REST_API_URL?.trim() || process.env.KV_REST_API_TOKEN?.trim()
      ? 'KV_REST_API' : 'UPSTASH_REDIS_REST';
    const endpoint = new URL(process.env[`${family}_URL`]?.trim() ?? '');
    const token = process.env[`${family}_TOKEN`]?.trim();
    if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port
      || endpoint.search || endpoint.hash || !/^\/?$/.test(endpoint.pathname)
      || !token || /[\s"']/.test(token) || token === '[SENSITIVE]') throw new Error();
    if (endpoint.hostname !== expectedHostname)
      return Response.json({ status: 'HOSTNAME_MISMATCH', hostnameMatch: false }, { status: 409, headers });
    const deadline = Date.now() + 20000;
    const read = async (command: Array<string | number>) => {
      if (!['PING', 'EXISTS', 'SCAN'].includes(String(command[0]))) throw new Error();
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error();
      const response = await fetch(endpoint.origin, { method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(command), signal: AbortSignal.timeout(Math.min(remaining, 4000)) });
      if (!response.ok) throw new Error();
      const body = await response.text();
      if (body.length > 1000000) throw new Error();
      const data = JSON.parse(body);
      if (data.error) throw new Error();
      return data.result;
    };
    if (await read(['PING']) !== 'PONG') throw new Error();
    const head = await read(['EXISTS', `${prefix}head`]);
    if (head !== 0 && head !== 1) throw new Error();
    let cursor = '0';
    for (let page = 0; page < 100; page++) {
      const result = await read(['SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 100]);
      if (!Array.isArray(result) || result.length !== 2 || !/^\d+$/.test(String(result[0]))
        || !Array.isArray(result[1]) || result[1].some((key: unknown) => typeof key !== 'string' || !key.startsWith(prefix))) throw new Error();
      cursor = String(result[0]);
      if (result[1].length)
        return Response.json({ status: 'VERIFIED', hostnameMatch: true, connection: 'READABLE',
          historyHeadExists: head === 1, historyKeyspace: 'NONEMPTY' }, { headers });
      if (cursor === '0')
        return Response.json({ status: 'VERIFIED', hostnameMatch: true, connection: 'READABLE',
          historyHeadExists: head === 1, historyKeyspace: head === 1 ? 'NONEMPTY' : 'EMPTY_AT_CHECK' }, { headers });
    }
    return Response.json({ status: 'INCOMPLETE', hostnameMatch: true, connection: 'READABLE',
      historyHeadExists: head === 1, historyKeyspace: 'UNKNOWN' }, { status: 503, headers });
  } catch {
    return Response.json({ status: 'UNVERIFIED', hostnameMatch: null, historyKeyspace: 'UNKNOWN' }, { status: 503, headers });
  }
}