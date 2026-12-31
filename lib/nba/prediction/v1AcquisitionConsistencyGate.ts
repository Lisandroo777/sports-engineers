import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { resolve } from 'node:path';
import { ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE,
  LEGACY_ACQUISITION_RETIRED_IDENTITY } from '../../storage/acquisitionNamespace';

type AuthorityProof = { eventId: string; identity: string; endpoint: string; expiresAt: number; active: boolean };
let isolatedProof: AuthorityProof | null = null;
const hostedProof = new AsyncLocalStorage<AuthorityProof>();

function coordinatorRuntime(): boolean {
  return Boolean(process.argv[1] && resolve(process.argv[1]) === resolve(process.cwd(), 'scripts/deepside2-acquisition-coordinator.mjs'))
    && !process.env.VERCEL && process.env.VERCEL_ENV === 'preview'
    && process.env.NODE_ENV !== 'production'
    && process.env.DEEPSIDE2_ACQUISITION_LEDGER === 'isolated-v1'
    && process.env.DEEPSIDE_LOCAL_NBA_WORKER === 'true';
}

function hostedCoordinatorRuntime(): boolean {
  return process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'preview'
    && process.env.DEEPSIDE2_COORDINATOR_RUNTIME === 'true'
    && process.env.DEEPSIDE2_HOSTED_COORDINATOR_ENABLED === 'true'
    && process.env.DEEPSIDE2_ACQUISITION_LEDGER === 'isolated-v1'
    && process.env.NBA_V1_HOSTED_SLATE_WORKER_ENABLED === 'true'
    && process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true';
}

async function verifyAuthority(eventId: string): Promise<AuthorityProof> {
  if (!/^[a-f0-9]{32}$/.test(eventId)) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  const { readSharedNBAAcquisitionAuthority, inspectNBALocalScopeClaims } = await import('../../odds/autoRefreshLedger');
  const { kvEval } = await import('../../storage/kv');
  const month = new Date().toISOString().slice(0, 7);
  const [authority, claims, old, migrated] = await Promise.all([
    readSharedNBAAcquisitionAuthority(),
    inspectNBALocalScopeClaims('0'.repeat(64), [eventId]),
    kvEval<unknown>(`if redis.call('TYPE', KEYS[1]).ok ~= 'string' or redis.call('PTTL', KEYS[1]) ~= -1
  or redis.call('TYPE', KEYS[3]).ok ~= 'hash' or redis.call('PTTL', KEYS[3]) ~= -1 then return {'', '', '', ''} end
return {redis.call('GET', KEYS[1]) or '', redis.call('HGET', KEYS[3], 'pending') or '0',
redis.call('HGET', KEYS[2], 'pending') or '0', redis.call('HGET', KEYS[3], 'providerIdentity') or ''}`,
    [`${LEGACY_ACQUISITION_NAMESPACE}account`, `${LEGACY_ACQUISITION_NAMESPACE}month:${month}`,
      `${LEGACY_ACQUISITION_NAMESPACE}account:retired:v1`], []),
    kvEval<unknown>(`return {redis.call('HGET', KEYS[1], 'migrationVersion') or '',
redis.call('HGET', KEYS[1], 'legacyProviderIdentity') or '', redis.call('HGET', KEYS[1], 'legacyMonthSpent') or ''}`,
    [`${ISOLATED_ACQUISITION_NAMESPACE}account`], []),
  ]);
  if (!Array.isArray(old) || old.length !== 4 || old.some(value => typeof value !== 'string')
    || !Array.isArray(migrated) || migrated.length !== 3 || migrated.some(value => typeof value !== 'string')
    || old[1] !== '0' || old[2] !== '0' || migrated[0] !== '1'
    || old[0] !== LEGACY_ACQUISITION_RETIRED_IDENTITY || old[3] !== migrated[1] || claims.monthlyUnknownCredits !== 0
    || claims.claimedEventIds.length !== 0 || !authority.accountingReady
    || !authority.providerCredential.runtimeIdentity || !authority.ledger.identity?.endpointSHA256) {
    throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  }
  return { eventId, identity: authority.providerCredential.runtimeIdentity,
    endpoint: authority.ledger.identity.endpointSHA256, expiresAt: Date.now() + 30 * 60_000, active: true };
}

export async function activateIsolatedV1Coordinator(eventId: string): Promise<void> {
  isolatedProof = null;
  if (!coordinatorRuntime()) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  isolatedProof = await verifyAuthority(eventId);
}

export async function withV1HostedCoordinator<T>(eventId: string, operation: () => Promise<T>): Promise<T> {
  if (!hostedCoordinatorRuntime()) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
  const proof = await verifyAuthority(eventId);
  return hostedProof.run(proof, async () => {
    try { return await operation(); } finally { proof.active = false; }
  });
}

export function assertV1AcquisitionConsistencyProven(eventId?: string): void {
  const key = process.env.THE_ODDS_API_KEY?.trim();
  const identity = key ? createHash('sha256').update(`deepside-odds-provider-credential-v1:${key}`).digest('hex') : '';
  const hosted = hostedProof.getStore();
  const proof = hosted ?? isolatedProof;
  if (!proof || !proof.active || (hosted ? !hostedCoordinatorRuntime() : !coordinatorRuntime()
    || process.env.DEEPSIDE2_COORDINATOR_EVENT_ID !== proof.eventId)
    || eventId !== undefined && eventId !== proof.eventId || Date.now() >= proof.expiresAt
    || process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256 !== proof.endpoint
    || process.env.DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE !== ISOLATED_ACQUISITION_NAMESPACE
    || identity !== proof.identity) throw new Error('V1_ACQUISITION_CONSISTENCY_UNPROVEN');
}
