import { AsyncLocalStorage } from 'node:async_hooks';
import { kvEval } from '../../storage/kv';
import { issueV1DiscoveryAuthorization, produceV1DiscoveryEvidence } from './v1DiscoveryProducer';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';
import { createV1ReceiptBlobAdapter } from './v1ReceiptBlobAdapter';

type NoPaidScope = { active: boolean; dispatched: boolean };
const noPaidDiscovery = new AsyncLocalStorage<NoPaidScope>();

/**
 * Restricts this async operation's discovery transport without affecting other requests.
 * The provider events endpoint is documented as free; the producer independently checks
 * the reported cost after response. This is not a blanket interceptor for unrelated fetches.
 */
export async function withV1NoPaidDiscoveryTransport<T>(operation: () => Promise<T>): Promise<T> {
  const existing = noPaidDiscovery.getStore();
  if (existing) {
    if (!existing.active) throw new Error('V1_DISCOVERY_TRANSPORT_CLOSED');
    return operation();
  }
  const scope: NoPaidScope = { active: true, dispatched: false };
  return noPaidDiscovery.run(scope, async () => {
    try { return await operation(); } finally { scope.active = false; }
  });
}

export async function dispatchV1ServerDiscovery(request: Request): Promise<Response> {
  const scope = noPaidDiscovery.getStore();
  if (scope) {
    const apiKey = process.env.THE_ODDS_API_KEY ?? '';
    const allowed = new URL('https://api.the-odds-api.com/v4/sports/basketball_nba/events');
    allowed.searchParams.set('apiKey', apiKey);
    if (!scope.active || scope.dispatched || !/^[a-zA-Z0-9_-]{16,256}$/.test(apiKey)
      || !(request instanceof Request) || request.url !== allowed.href || request.method !== 'GET'
      || request.redirect !== 'error' || request.body !== null
      || request.headers.get('accept') !== 'application/json'
      || [...request.headers.keys()].some(name => name !== 'accept')) {
      throw new Error('V1_DISCOVERY_TRANSPORT_BLOCKED');
    }
    // Reserve before dispatch: transport failures or nested scopes must not permit retries.
    scope.dispatched = true;
  }
  return fetch(request);
}

function secrets() {
  if (typeof window !== 'undefined') throw new Error('V1_DISCOVERY_SERVER_ONLY');
  return {
    operatorSecret: process.env.V1_DISCOVERY_OPERATOR_SECRET ?? '',
    evidenceSecret: process.env.V1_DISCOVERY_EVIDENCE_SECRET ?? '',
    apiKey: process.env.THE_ODDS_API_KEY ?? '',
  };
}

export function authorizeV1DiscoveryForServerOperator() {
  return issueV1DiscoveryAuthorization(secrets().operatorSecret);
}

export async function runV1DiscoveryForServerOperator(authorization: ReturnType<typeof authorizeV1DiscoveryForServerOperator>) {
  return produceV1DiscoveryEvidence(authorization, {
    ...secrets(),
    redis: { execute: (script, keys, args) => kvEval(script, keys, args) },
    archive: createV1ReceiptBlobAdapter(createNBAV1PrivateBlob()),
    dispatch: dispatchV1ServerDiscovery,
  });
}