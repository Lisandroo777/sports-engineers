import {
  beginNBAOperatorPasskeyAuthentication, beginNBAOperatorPasskeyEnrollment,
  beginNBAOperatorPasskeyTestAuthorization,
  finishNBAOperatorPasskeyAuthentication, finishNBAOperatorPasskeyEnrollment,
  readNBAOperatorPasskeyTestAuthorization,
} from '../../../../lib/nba/operatorPasskey';
import { NBAOperatorSessionError, requireNBAOperatorOrigin } from '../../../../lib/nba/operatorSession';

export const runtime = 'nodejs';

const diagnosticActions = new Set(['enroll-begin', 'enroll-finish', 'authenticate-begin', 'authenticate-finish',
  'test-authorization-begin', 'test-authorization-finish', 'test-authorization-status']);
const diagnosticCodes = new Set(['PASSKEY_REQUEST_INVALID', 'PASSKEY_REQUEST_TOO_LARGE', 'PASSKEY_SESSION_REQUIRED',
  'PASSKEY_PLAN_INVALID', 'PASSKEY_CREDENTIAL_INVALID', 'PASSKEY_STATE_UNAVAILABLE', 'PASSKEY_ASSERTION_INVALID',
  'PASSKEY_TEST_AUTHORIZATION_CHANGED', 'PASSKEY_AUTHORITY_UNAVAILABLE', 'PASSKEY_ALREADY_ENROLLED',
  'PASSKEY_ENROLLMENT_INVALID', 'PASSKEY_ENROLLMENT_NOT_APPROVED', 'TEST_AUTHORIZATION_SCOPE_INVALID',
  'TEST_AUTHORIZATION_BUDGET_EXHAUSTED']);

async function readBody(request: Request) {
  if (!request.body || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    throw new Error('PASSKEY_REQUEST_INVALID');
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 64_000) {
      await reader.cancel();
      throw new Error('PASSKEY_REQUEST_TOO_LARGE');
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const body: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('PASSKEY_REQUEST_INVALID');
  return body as Record<string, unknown>;
}

function json(body: unknown, cookie?: string) {
  return Response.json(body, { headers: { 'cache-control': 'private, no-store', vary: 'Cookie, Origin',
    ...(cookie ? { 'set-cookie': cookie } : {}) } });
}

export async function POST(request: Request) {
  let action = 'unclassified';
  try {
    requireNBAOperatorOrigin(request);
    const body = await readBody(request);
    if (typeof body.action === 'string' && diagnosticActions.has(body.action)) action = body.action;
    if (body.action === 'enroll-begin' && Object.keys(body).length === 1) {
      const result = await beginNBAOperatorPasskeyEnrollment(request);
      return json(result.body, result.cookie);
    }
    if (body.action === 'enroll-finish' && Object.keys(body).sort().join(',') === 'action,code,response') {
      const result = await finishNBAOperatorPasskeyEnrollment(request, body.code, body.response);
      return json({ enrolled: true }, result.cookie);
    }
    if (body.action === 'authenticate-begin' && Object.keys(body).sort().join(',') === 'action,plan') {
      return json(await beginNBAOperatorPasskeyAuthentication(request, body.plan));
    }
    if (body.action === 'test-authorization-begin'
      && Object.keys(body).sort().join(',') === 'action,maxCredits,maxRequests') {
      return json(await beginNBAOperatorPasskeyTestAuthorization(request,
        { maxCredits: body.maxCredits, maxRequests: body.maxRequests }));
    }
    if (body.action === 'test-authorization-status' && Object.keys(body).length === 1) {
      return json(await readNBAOperatorPasskeyTestAuthorization(request));
    }
    if (body.action === 'authenticate-finish' && Object.keys(body).sort().join(',') === 'action,requestId,response') {
      const result = await finishNBAOperatorPasskeyAuthentication(request, body.requestId, body.response);
      return 'login' in result && result.login
        ? json({ authorized: true, session: result.login.session }, result.login.cookie)
        : 'grant' in result ? json({ grant: result.grant })
          : Response.json({ error: 'Passkey request rejected.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
    }
    if (body.action === 'test-authorization-finish'
      && Object.keys(body).sort().join(',') === 'action,requestId,response') {
      const result = await finishNBAOperatorPasskeyAuthentication(request, body.requestId, body.response);
      if (!('testAuthorizationCookie' in result)) throw new Error('PASSKEY_ASSERTION_INVALID');
      return json({ authorization: result.authorization }, result.testAuthorizationCookie);
    }
    return Response.json({ error: 'Passkey request rejected.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const code = error instanceof NBAOperatorSessionError ? 'OPERATOR_ORIGIN_OR_SESSION_UNAVAILABLE'
      : error instanceof Error && diagnosticCodes.has(error.message) ? error.message : 'UNCLASSIFIED';
    console.error('NBA passkey request rejected', { action, code });
    return Response.json({ error: 'Passkey verification failed. No paid request was made.' },
      { status: error instanceof NBAOperatorSessionError ? error.status : 403, headers: { 'cache-control': 'no-store' } });
  }
}
