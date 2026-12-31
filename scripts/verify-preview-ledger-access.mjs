import { pathToFileURL } from 'node:url';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const expectedFingerprint = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';

export async function verifyPreviewLedgerAccess(env, request = fetch) {
  const resolved = resolvePreviewLedgerCredentials(env, expectedFingerprint);
  const diagnostics = { endpointSHA256: resolved.actualFingerprint, endpointValid: resolved.validEndpoint,
    credentialSource: resolved.credentialSource, tokenState: resolved.tokenState };
  if (!resolved.ready) return { status: 'BLOCKED', code: 'PREVIEW_REDIS_AUTHORITY_NOT_CONFIGURED', ...diagnostics };
  return { ...await inspectRedisReadCommands(resolved.url, resolved.token, request), ...diagnostics };
}

export async function inspectRedisReadCommands(url, token, request = fetch) {
  for (const command of [['PING'], ['SCAN', '0', 'MATCH', 'deepside:odds:auto:v2:*', 'COUNT', '1']]) {
    const operation = command[0];
    try {
      const response = await request(url, { method: 'POST', redirect: 'error', headers: {
        authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(command), signal: AbortSignal.timeout(10000) });
      if (!response.ok) return { status: 'BLOCKED', code: operation === 'PING' && response.status === 401
        ? 'REDIS_AUTHENTICATION_REJECTED' : 'REDIS_COMMAND_REJECTED', operation, httpStatus: response.status };
      const body = await response.json();
      if (body.error) return { status: 'BLOCKED', code: 'REDIS_COMMAND_REJECTED', operation };
      const valid = operation === 'PING' ? body.result === 'PONG'
        : Array.isArray(body.result) && body.result.length === 2 && /^\d+$/.test(String(body.result[0]))
          && Array.isArray(body.result[1]) && body.result[1].every(key => typeof key === 'string'
            && key.startsWith('deepside:odds:auto:v2:'));
      if (!valid) return { status: 'BLOCKED', code: 'REDIS_RESPONSE_INVALID', operation };
    } catch {
      return { status: 'BLOCKED', code: 'REDIS_TRANSPORT_OR_RESPONSE_FAILED', operation };
    }
  }
  return { status: 'VERIFIED', code: 'REDIS_AUTHENTICATION_AND_SCAN_VERIFIED' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await verifyPreviewLedgerAccess(process.env);
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'VERIFIED' ? 0 : 1;
}