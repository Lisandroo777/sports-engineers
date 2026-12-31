import {
  activateNBAOperatorSession, clearNBAOperatorSessionCookies, createNBAOperatorChallenge,
  NBAOperatorSessionError, inspectNBAOperatorSession, revokeNBAOperatorSession,
} from '../../../../lib/nba/operatorSession';

export const runtime = 'nodejs';

function json(body: unknown, status = 200, cookies: string[] = []) {
  const response = Response.json(body, { status, headers: { 'Cache-Control': 'no-store', Vary: 'Cookie, Origin' } });
  for (const cookie of cookies) response.headers.append('Set-Cookie', cookie);
  return response;
}

function failure(error: unknown) {
  return json({ authorized: false, error: 'Operator session unavailable or request rejected.' },
    error instanceof NBAOperatorSessionError ? error.status : 503);
}

export async function GET(request: Request) {
  try {
    const session = await inspectNBAOperatorSession(request);
    return session ? json({ authorized: true, session }) : json({ authorized: false }, 401);
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    let body: unknown;
    try { body = await request.json(); } catch { return json({ authorized: false }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ authorized: false }, 400);
    const input = body as Record<string, unknown>;
    if (input.action === 'challenge' && Object.keys(input).length === 1) {
      const result = await createNBAOperatorChallenge(request);
      return json(result.body, 200, [result.cookie]);
    }
    if (input.action === 'activate' && Object.keys(input).sort().join(',') === 'action,grant') {
      const result = await activateNBAOperatorSession(request, input.grant);
      return json({ authorized: true, session: result.session }, 200,
        [result.cookie, clearNBAOperatorSessionCookies()[1]]);
    }
    return json({ authorized: false }, 400);
  } catch (error) { return failure(error); }
}

export async function DELETE(request: Request) {
  try {
    await revokeNBAOperatorSession(request);
    return json({ authorized: false }, 200, clearNBAOperatorSessionCookies());
  } catch (error) {
    return failure(error);
  }
}