import { authenticateNBAOperator, authorizeNBAOneOffTestBudget,
  readNBAOneOffTestAuthorization } from './operatorPasskeyClient';

export async function requestNBAOneOffTestAuthorization(input: { maxCredits: number; maxRequests: number },
  transport: typeof fetch = fetch, signal?: AbortSignal) {
  return authorizeNBAOneOffTestBudget(input, transport, signal);
}

export async function requestNBAOneOffTestAuthorizationStatus(transport: typeof fetch = fetch,
  signal?: AbortSignal) {
  return readNBAOneOffTestAuthorization(transport, signal);
}

export async function requestNBAOperatorGrant(body: unknown, transport: typeof fetch = fetch,
  signal?: AbortSignal): Promise<string> {
  const grant = await authenticateNBAOperator(body, transport, signal);
  if (!grant) throw new Error('Passkey authorization was not confirmed. No paid request was made.');
  return grant;
}

export async function requestNBALocalOperatorGrant(body: unknown, transport: typeof fetch = fetch,
  wait: (milliseconds: number) => Promise<void> = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const started = await transport('http://127.0.0.1:43127/authorize', { method: 'POST', mode: 'cors',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', signal });
  if (started.status !== 202) throw new Error('Local operator broker did not accept the plan. No quote request was made.');
  for (let attempt = 0; attempt < 300; attempt += 1) {
    signal?.throwIfAborted();
    const response = await transport('http://127.0.0.1:43127/result', { method: 'GET', mode: 'cors', cache: 'no-store', signal });
    if (response.status === 202) { await wait(1000); continue; }
    const payload = await response.json() as { grant?: string; error?: string; expiresInMs?: number };
    if (!response.ok || typeof payload.grant !== 'string' || payload.grant.length > 16384
      || !Number.isSafeInteger(payload.expiresInMs) || payload.expiresInMs! < 1) {
      throw new Error(payload.error ?? 'Local operator confirmation failed. No quote request was made.');
    }
    signal?.throwIfAborted();
    return payload.grant;
  }
  throw new Error('Local operator confirmation timed out. No quote request was made.');
}
