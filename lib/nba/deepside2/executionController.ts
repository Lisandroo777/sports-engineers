import { createHash } from 'node:crypto';
import type {
  Deepside2ExecutionSnapshot,
  Deepside2ExecutionStateStore,
  Deepside2HistoricalWorkInput,
} from './executionStateCore.ts';
import { deepside2WorkJobId } from './executionStateCore.ts';
import {
  runDeepside2HistoricalBatch,
  type Deepside2ContentAddressedArtifacts,
  type Deepside2HistoricalWorkerState,
  type Deepside2HistoricalPhaseOperations,
  type Deepside2HistoricalWorkResult,
} from './historicalWorker.ts';

const HASH = /^[a-f0-9]{64}$/;

export type Deepside2HistoricalControllerDependencies = Readonly<{
  state: Pick<Deepside2ExecutionStateStore, 'create' | 'read'> & Deepside2HistoricalWorkerState;
  artifacts: Deepside2ContentAddressedArtifacts;
  operations: Deepside2HistoricalPhaseOperations;
}>;

export type Deepside2HistoricalControllerRead = Readonly<{
  snapshot: Deepside2ExecutionSnapshot;
  result: Uint8Array | null;
}>;

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function copySource(bytes: Uint8Array): Uint8Array {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1) {
    throw new Error('DEEPSIDE2_SOURCE_ARTIFACT_INVALID');
  }
  return new Uint8Array(bytes);
}

/**
 * Coordinates already-retained inputs through the historical-only queue.
 * It has no provider acquisition, authorization spending, or publication path.
 */
export function createDeepside2HistoricalExecutionController(
  dependencies: Deepside2HistoricalControllerDependencies,
) {
  async function submit(
    input: Omit<Deepside2HistoricalWorkInput, 'sourceHash'> & Readonly<{ sourceBytes: Uint8Array }>,
    signal: AbortSignal,
  ): Promise<Deepside2ExecutionSnapshot> {
    const source = copySource(input.sourceBytes);
    const sourceHash = hash(source);
    const storedHash = await dependencies.artifacts.put(source, signal);
    if (storedHash !== sourceHash) throw new Error('DEEPSIDE2_SOURCE_ARTIFACT_HASH_MISMATCH');
    return dependencies.state.create({
      idempotencyKey: input.idempotencyKey,
      targetDate: input.targetDate,
      sourceHash,
    });
  }

  async function read(
    jobId: string,
    signal: AbortSignal = AbortSignal.timeout(30_000),
  ): Promise<Deepside2HistoricalControllerRead | null> {
    const snapshot = await dependencies.state.read(jobId);
    if (!snapshot) return null;
    if (snapshot.record.status !== 'COMPLETED') return { snapshot, result: null };
    const resultHash = snapshot.record.resultHash;
    if (!resultHash || !HASH.test(resultHash)) throw new Error('DEEPSIDE2_RESULT_HASH_INVALID');
    const result = await dependencies.artifacts.read(resultHash, signal);
    if (!result || hash(result) !== resultHash) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
    return { snapshot, result: new Uint8Array(result) };
  }

  async function runWorkerPass(
    owner: string,
    limit = 1,
    leaseMs = 30_000,
  ): Promise<Deepside2HistoricalWorkResult[]> {
    return runDeepside2HistoricalBatch({
      state: dependencies.state,
      artifacts: dependencies.artifacts,
      operations: dependencies.operations,
    }, owner, limit, leaseMs);
  }

  return { submit, read, runWorkerPass };
}

export function createDeepside2LiveResearchExecutionController(
  dependencies: Deepside2HistoricalControllerDependencies,
) {
  function find(idempotencyKey: string): Promise<Deepside2ExecutionSnapshot | null> {
    return dependencies.state.read(deepside2WorkJobId('LIVE_RESEARCH', idempotencyKey));
  }

  async function prepare(
    input: Readonly<{ targetDate: string; sourceBytes: Uint8Array }>,
    signal: AbortSignal,
  ) {
    const source = copySource(input.sourceBytes);
    const sourceHash = hash(source);
    const storedHash = await dependencies.artifacts.put(source, signal);
    if (storedHash !== sourceHash) throw new Error('DEEPSIDE2_SOURCE_ARTIFACT_HASH_MISMATCH');
    return {
      submit(idempotencyKey: string): Promise<Deepside2ExecutionSnapshot> {
        signal.throwIfAborted();
        return dependencies.state.create({
          mode: 'LIVE_RESEARCH', idempotencyKey, targetDate: input.targetDate, sourceHash,
        });
      },
    };
  }

  async function submit(
    input: Readonly<{ idempotencyKey: string; targetDate: string; sourceBytes: Uint8Array }>,
    signal: AbortSignal,
  ): Promise<Deepside2ExecutionSnapshot> {
    const prepared = await prepare(input, signal);
    return prepared.submit(input.idempotencyKey);
  }

  async function read(
    jobId: string,
    signal: AbortSignal = AbortSignal.timeout(30_000),
  ): Promise<Deepside2HistoricalControllerRead | null> {
    const snapshot = await dependencies.state.read(jobId);
    if (!snapshot) return null;
    if (snapshot.record.status !== 'COMPLETED') return { snapshot, result: null };
    const resultHash = snapshot.record.resultHash;
    if (!resultHash || !HASH.test(resultHash)) throw new Error('DEEPSIDE2_RESULT_HASH_INVALID');
    const result = await dependencies.artifacts.read(resultHash, signal);
    if (!result || hash(result) !== resultHash) throw new Error('DEEPSIDE2_RESULT_ARTIFACT_INVALID');
    return { snapshot, result: new Uint8Array(result) };
  }

  async function readSource(sourceHash: string, signal: AbortSignal): Promise<Uint8Array> {
    if (!HASH.test(sourceHash)) throw new Error('DEEPSIDE2_SOURCE_ARTIFACT_INVALID');
    const source = await dependencies.artifacts.read(sourceHash, signal);
    if (!source || hash(source) !== sourceHash) throw new Error('DEEPSIDE2_SOURCE_ARTIFACT_INVALID');
    return new Uint8Array(source);
  }

  async function runWorkerPass(
    owner: string,
    limit = 1,
    leaseMs = 30_000,
  ): Promise<Deepside2HistoricalWorkResult[]> {
    return runDeepside2HistoricalBatch({
      state: dependencies.state,
      artifacts: dependencies.artifacts,
      operations: dependencies.operations,
    }, owner, limit, leaseMs);
  }

  return { submit, prepare, find, read, readSource, runWorkerPass };
}
