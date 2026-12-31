import { createHash } from 'node:crypto';
import {
  DEEPSIDE2_DISCOVERY_MAX_BATCH,
  type Deepside2AcquiredWork,
  type Deepside2ExecutionRecord,
  type Deepside2ExecutionSnapshot,
  type Deepside2Ownership,
  type Deepside2Phase,
  type Deepside2ExecutionStateStore,
} from './executionStateCore.ts';

const HASH = /^[a-f0-9]{64}$/;
/** One claim per worker pass until process-wide memory and parallelism are measured. */
export const DEEPSIDE2_MAX_WORKER_CLAIMS_PER_PASS = 1;
/** Limits how long a stuck asynchronous dependency can retain a lease. */
export const DEEPSIDE2_MAX_HEARTBEATS_PER_CLAIM = 120;
/** Limits are per artifact and per claim, not a process-wide memory quota. */
export const DEEPSIDE2_MAX_ARTIFACT_BYTES = 8 * 1024 * 1024;
export const DEEPSIDE2_MAX_CLAIM_ARTIFACT_BYTES = 16 * 1024 * 1024;
export const DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES = 128 * 1024 * 1024;
const typedArrayByteLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype), 'byteLength',
)!.get!;

const STEPS = [
  { artifact: 'inputsVerified', phase: 'INPUTS_VERIFIED' },
  { artifact: 'computed', phase: 'COMPUTED' },
  { artifact: 'reconciled', phase: 'RECONCILED' },
] as const;

export type Deepside2PhaseArtifact = typeof STEPS[number]['artifact'];
export type Deepside2PhaseArtifacts = Readonly<{
  source: Uint8Array;
  inputsVerified?: Uint8Array;
  computed?: Uint8Array;
  reconciled?: Uint8Array;
}>;

export interface Deepside2ContentAddressedArtifacts {
  /**
   * Return null only when absent. The adapter must independently cap reads
   * before allocation; worker limits apply after read() returns.
   */
  read(hash: string, signal: AbortSignal): Promise<Uint8Array | null>;
  /** Persist bytes under their SHA-256 hash and return that hash. Must be idempotent. */
  put(bytes: Uint8Array, signal: AbortSignal): Promise<string>;
}

export type Deepside2PhaseOperationContext = Readonly<{
  job: Deepside2ExecutionRecord;
  artifacts: Deepside2PhaseArtifacts;
  signal: AbortSignal;
  persistEvidence(bytes: Uint8Array): Promise<string>;
  readEvidence(hash: string): Promise<Uint8Array>;
}>;

export type Deepside2HistoricalPhaseOperations = Readonly<Record<
  Deepside2PhaseArtifact,
  (context: Deepside2PhaseOperationContext) => Uint8Array | Promise<Uint8Array>
>>;

/**
 * Kept narrow so the worker can only discover, renew, checkpoint, complete,
 * or safely interrupt existing historical work. It cannot initialize queues.
 */
export type Deepside2HistoricalWorkerState = Pick<
  Deepside2ExecutionStateStore,
  'discover' | 'renew' | 'advance' | 'complete' | 'interrupt'
>;

export type Deepside2HistoricalWorkerDependencies = Readonly<{
  state: Deepside2HistoricalWorkerState;
  artifacts: Deepside2ContentAddressedArtifacts;
  operations: Deepside2HistoricalPhaseOperations;
}>;

export type Deepside2HistoricalWorkResult =
  | Readonly<{ jobId: string; outcome: 'COMPLETED'; snapshot: Deepside2ExecutionSnapshot }>
  | Readonly<{ jobId: string; outcome: 'ERROR'; error: unknown; leaseReleased: boolean }>;

function contentHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function copyBytes(value: Uint8Array, maxBytes = DEEPSIDE2_MAX_ARTIFACT_BYTES): Uint8Array {
  // Use typed-array internal slots, not a shadowable length or untrusted iterator.
  const length: number = typedArrayByteLength.call(value);
  if (length > maxBytes || length > DEEPSIDE2_MAX_ARTIFACT_BYTES) {
    throw new Error('ARTIFACT_TOO_LARGE');
  }
  const copy = new Uint8Array(length);
  Uint8Array.prototype.set.call(copy, value);
  return copy;
}

function validateOwner(owner: string): void {
  if (typeof owner !== 'string' || !HASH.test(owner)) throw new Error('INVALID_OWNER');
}

function assertOwned(snapshot: Deepside2ExecutionSnapshot, ownership: Deepside2Ownership): void {
  if (snapshot.record.status !== 'RUNNING' || snapshot.record.leaseOwner !== ownership.owner
    || snapshot.record.leaseEpoch !== ownership.epoch || snapshot.lease.owner !== ownership.owner
    || snapshot.lease.epoch !== ownership.epoch || !snapshot.lease.active) {
    throw new Error(snapshot.lease.owner === ownership.owner && snapshot.lease.epoch === ownership.epoch
      ? 'LEASE_EXPIRED' : 'STALE_OWNER');
  }
}

function isRenewalTransportFailure(error: unknown): boolean {
  const codes = new Set(['ECONNRESET', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH',
    'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
  for (let current = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth++) {
    if (current.name === 'TimeoutError'
      || 'code' in current && typeof current.code === 'string' && codes.has(current.code)) return true;
  }
  return false;
}

async function loadArtifact(
  store: Deepside2ContentAddressedArtifacts,
  hash: string,
  lease: ClaimLease,
  maxBytes = DEEPSIDE2_MAX_ARTIFACT_BYTES,
): Promise<Uint8Array> {
  lease.check();
  if (typeof hash !== 'string' || !HASH.test(hash)) throw new Error('ARTIFACT_CORRUPT');
  const bytes = await lease.wait(() => store.read(hash, lease.signal));
  lease.check();
  if (!(bytes instanceof Uint8Array)) throw new Error('ARTIFACT_MISSING');
  const privateBytes = copyBytes(bytes, maxBytes);
  if (contentHash(privateBytes) !== hash) throw new Error('ARTIFACT_CORRUPT');
  return privateBytes;
}

async function persistArtifact(
  store: Deepside2ContentAddressedArtifacts,
  bytes: Uint8Array,
  lease: ClaimLease,
  maxBytes: number,
): Promise<{ hash: string; bytes: Uint8Array }> {
  lease.check();
  if (!(bytes instanceof Uint8Array)) throw new Error('INVALID_PHASE_OUTPUT');
  const stableBytes = copyBytes(bytes, maxBytes);
  const expectedHash = contentHash(stableBytes);
  const storedHash = await lease.wait(() => store.put(copyBytes(stableBytes), lease.signal));
  lease.check();
  if (storedHash !== expectedHash) throw new Error('ARTIFACT_HASH_MISMATCH');
  return { hash: expectedHash, bytes: await loadArtifact(store, expectedHash, lease, maxBytes) };
}

function phaseOutput(record: Deepside2ExecutionRecord, artifact: Deepside2PhaseArtifact): string | null {
  return record.phaseOutputs[artifact];
}

async function verifiedInputs(
  record: Deepside2ExecutionRecord,
  store: Deepside2ContentAddressedArtifacts,
  lease: ClaimLease,
  claimArtifactBudget: number,
): Promise<Partial<Record<Deepside2PhaseArtifact, Uint8Array>> & { source: Uint8Array }> {
  const artifacts: Partial<Record<Deepside2PhaseArtifact, Uint8Array>> & { source: Uint8Array } = {
    source: await loadArtifact(store, record.sourceHash, lease),
  };
  let totalBytes = artifacts.source.byteLength;
  const phaseIndex = ['PLANNED', 'INPUTS_VERIFIED', 'COMPUTED', 'RECONCILED'].indexOf(record.phase);
  if (phaseIndex < 0) throw new Error('CORRUPT_STATE');
  for (let index = 0; index < phaseIndex; index++) {
    const key = STEPS[index].artifact;
    const hash = phaseOutput(record, key);
    if (!hash) throw new Error('CORRUPT_STATE');
    const bytes = await loadArtifact(store, hash, lease, claimArtifactBudget - totalBytes);
    totalBytes += bytes.byteLength;
    artifacts[key] = bytes;
  }
  return artifacts;
}

function operationContext(
  job: Deepside2ExecutionRecord,
  artifacts: Partial<Record<Deepside2PhaseArtifact, Uint8Array>> & { source: Uint8Array },
  signal: AbortSignal,
  persistEvidence: (bytes: Uint8Array) => Promise<string>,
  readEvidence: (hash: string) => Promise<Uint8Array>,
): Deepside2PhaseOperationContext {
  return {
    signal,
    persistEvidence,
    readEvidence,
    job: {
      ...job,
      phaseOutputs: { ...job.phaseOutputs },
      events: job.events.map(event => ({ ...event })),
    },
    artifacts: {
      source: copyBytes(artifacts.source),
      ...(artifacts.inputsVerified && { inputsVerified: copyBytes(artifacts.inputsVerified) }),
      ...(artifacts.computed && { computed: copyBytes(artifacts.computed) }),
      ...(artifacts.reconciled && { reconciled: copyBytes(artifacts.reconciled) }),
    },
  };
}

/**
 * Serializes every state mutation for this claim, including timer-driven
 * renewals. A failed renewal is sticky, even if a later call might succeed.
 */
class ClaimLease {
  snapshot: Deepside2ExecutionSnapshot;
  private tail: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private failed = false;
  private failure: unknown;
  private heartbeats = 0;
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;

  constructor(
    private readonly state: Deepside2HistoricalWorkerState,
    private readonly ownership: Deepside2Ownership,
    snapshot: Deepside2ExecutionSnapshot,
    private readonly leaseMs: number,
  ) {
    this.snapshot = snapshot;
  }

  check = (): void => {
    if (this.failed) throw this.failure;
  };

  /**
   * Stop waiting as soon as the lease fails, even if the dependency ignores
   * abort. Late settlement cannot resume the worker or trigger a checkpoint.
   */
  wait<T>(operation: () => T | Promise<T>): Promise<T> {
    this.check();
    let pending: Promise<T>;
    try {
      pending = Promise.resolve(operation());
    } catch (error) {
      return Promise.reject(error);
    }
    return new Promise<T>((resolve, reject) => {
      const callbacks: { finish?: (error: unknown, value?: T) => void } = {};
      const onAbort = () => callbacks.finish?.(this.signal.reason);
      callbacks.finish = (error, value) => {
        callbacks.finish = undefined;
        this.signal.removeEventListener('abort', onAbort);
        if (error !== undefined) reject(error);
        else resolve(value as T);
      };
      if (this.signal.aborted) onAbort();
      else this.signal.addEventListener('abort', onAbort, { once: true });
      // These handlers retain only the cleared callback holder if work never settles.
      pending.then(
        value => callbacks.finish?.(undefined, value),
        error => callbacks.finish?.(error === undefined ? new Error('DEPENDENCY_FAILED') : error),
      );
    });
  }

  start(): void {
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped || this.failed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.serial(async () => {
        if (this.stopped || this.failed) return;
        if (this.heartbeats >= DEEPSIDE2_MAX_HEARTBEATS_PER_CLAIM) {
          this.setFailure(new Error('HEARTBEAT_LIMIT'));
          return;
        }
        this.heartbeats++;
        try {
          await this.renewInsideLock();
        } catch {
          // renewInsideLock records the failure; the running operation observes it.
        }
      }).then(() => this.schedule());
    }, Math.max(1, Math.floor(this.leaseMs / 3)));
  }

  private setFailure(error: unknown): void {
    if (!this.failed) {
      this.failed = true;
      this.failure = error instanceof Error ? error : new Error('LEASE_RENEWAL_FAILED');
      this.controller.abort(this.failure);
    }
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async renewInsideLock(): Promise<void> {
    this.check();
    try {
      try {
        this.snapshot = await this.state.renew(this.snapshot.record.jobId, this.ownership, this.leaseMs);
      } catch (error) {
        if (this.stopped || !isRenewalTransportFailure(error)) throw error;
        console.warn('[deepside2-worker] Retrying fenced lease renewal after a transport failure');
        this.snapshot = await this.state.renew(this.snapshot.record.jobId, this.ownership, this.leaseMs);
      }
      assertOwned(this.snapshot, this.ownership);
    } catch (error) {
      this.setFailure(error);
      throw error;
    }
  }

  /** Renewal and the associated transition are one serialized critical section. */
  async update(
    transition?: (snapshot: Deepside2ExecutionSnapshot) => Promise<Deepside2ExecutionSnapshot>,
    terminal = false,
  ): Promise<Deepside2ExecutionSnapshot> {
    return this.serial(async () => {
      this.check();
      await this.renewInsideLock();
      this.check();
      if (transition) {
        this.snapshot = await transition(this.snapshot);
        if (terminal) this.cancelTimer();
        else assertOwned(this.snapshot, this.ownership);
      }
      return this.snapshot;
    });
  }

  private cancelTimer(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  async stop(): Promise<void> {
    this.cancelTimer();
    if (!this.signal.aborted) this.controller.abort(new Error('WORKER_STOPPED'));
    await this.tail;
  }
}

async function runClaim(
  dependencies: Deepside2HistoricalWorkerDependencies,
  claim: Deepside2AcquiredWork,
  leaseMs: number,
): Promise<Deepside2HistoricalWorkResult> {
  const { state, artifacts: artifactStore, operations } = dependencies;
  const { ownership } = claim;
  const lease = new ClaimLease(state, ownership, claim.snapshot, leaseMs);
  const jobId = claim.snapshot.record.jobId;
  let leaseReleased = false;
  try {
    assertOwned(lease.snapshot, ownership);
    lease.start();
    await lease.update();
    const claimArtifactBudget = lease.snapshot.record.mode === 'LIVE_RESEARCH'
      ? DEEPSIDE2_MAX_LIVE_CLAIM_ARTIFACT_BYTES : DEEPSIDE2_MAX_CLAIM_ARTIFACT_BYTES;
    const available = await verifiedInputs(lease.snapshot.record, artifactStore, lease, claimArtifactBudget);
    let totalBytes = Object.values(available).reduce((total, value) => total + value.byteLength, 0);

    const phaseIndex = ['PLANNED', 'INPUTS_VERIFIED', 'COMPUTED', 'RECONCILED']
      .indexOf(lease.snapshot.record.phase);
    if (phaseIndex < 0) throw new Error('CORRUPT_STATE');

    for (let index = phaseIndex; index < STEPS.length; index++) {
      const current = await lease.update();

      const step = STEPS[index];
      const output = await lease.wait(() =>
        operations[step.artifact](operationContext(
          current.record,
          available,
          lease.signal,
          async bytes => {
            const persisted = await persistArtifact(
              artifactStore, bytes, lease, claimArtifactBudget - totalBytes,
            );
            totalBytes += persisted.bytes.byteLength;
            return persisted.hash;
          },
          async hash => loadArtifact(artifactStore, hash, lease),
        )));
      lease.check();
      const persisted = await persistArtifact(
        artifactStore, output, lease,         claimArtifactBudget - totalBytes,
      );
      totalBytes += persisted.bytes.byteLength;
      available[step.artifact] = persisted.bytes;

      // Renewal is a preflight only; advance() remains the atomic lease fence.
      await lease.update(snapshot => state.advance(
        jobId,
        ownership,
        snapshot.record.revision,
        step.phase as Exclude<Deepside2Phase, 'PLANNED'>,
        persisted.hash,
      ));
    }

    const resultHash = lease.snapshot.record.phaseOutputs.reconciled;
    if (lease.snapshot.record.phase !== 'RECONCILED' || !resultHash) throw new Error('CORRUPT_STATE');
    const reconciled = await loadArtifact(artifactStore, resultHash, lease);
    available.reconciled = reconciled;
    const snapshot = await lease.update(snapshot => state.complete(
      jobId,
      ownership,
      snapshot.record.revision,
      resultHash,
    ), true);
    return { jobId, outcome: 'COMPLETED', snapshot };
  } catch (error) {
    await lease.stop();
    // Prefer a heartbeat error if it occurred while the operation was pending.
    let reportedError = error;
    try { lease.check(); } catch (failure) { reportedError = failure; }
    try {
      const interrupted = await state.interrupt(
        jobId,
        ownership,
        lease.snapshot.record.revision,
      );
      leaseReleased = !interrupted.lease.active;
    } catch {
      // A lost/expired lease is already fenced; never mask the original failure.
    }
    return { jobId, outcome: 'ERROR', error: reportedError, leaseReleased };
  } finally {
    await lease.stop();
  }
}

/**
 * Bounded, explicitly invoked worker pass. It never creates work or initializes
 * storage. Phase functions must be deterministic/idempotent and must not perform
 * acquisition or publication. Injected code and stores are not network-isolated;
 * executable wiring must enforce the no-paid-acquisition/no-publication policy
 * independently (including on artifact I/O). State flags do not enforce it.
 * Synchronous CPU work blocks heartbeats and must be bounded or offloaded.
 * Abort is cooperative and cannot terminate arbitrary code. Production wiring
 * requires killable isolated execution and bounded state/artifact adapter timeouts.
 * All outputs are verified before state checkpoint. Artifact limits are per
 * claim; one claim per pass keeps memory bounded. Parallel work requires separately
 * leased worker processes with externally verified resource limits.
 */
export async function runDeepside2HistoricalBatch(
  dependencies: Deepside2HistoricalWorkerDependencies,
  owner: string,
  limit = 1,
  leaseMs = 30_000,
): Promise<Deepside2HistoricalWorkResult[]> {
  validateOwner(owner);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > DEEPSIDE2_MAX_WORKER_CLAIMS_PER_PASS
    || limit > DEEPSIDE2_DISCOVERY_MAX_BATCH) {
    throw new Error('INVALID_DISCOVERY_LIMIT');
  }
  const claims = await dependencies.state.discover(owner, limit, leaseMs);
  const seen = new Set<string>();
  const uniqueClaims: Deepside2AcquiredWork[] = [];
  for (const claim of claims) {
    const jobId = claim.snapshot.record.jobId;
    if (seen.has(jobId)) continue;
    seen.add(jobId);
    uniqueClaims.push(claim);
  }
  return Promise.all(uniqueClaims.map(claim => runClaim(dependencies, claim, leaseMs)));
}
