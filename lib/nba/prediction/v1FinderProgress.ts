import { createHash } from 'node:crypto';
import type { NBACandidate } from '../../finder/nbaEngine';
import { decodeFinderArchive, encodeFinderArchive } from './finderArchiveCodec';
import { V1ArchivedBatchCheckpoint, type V1ArchivedBatchScope } from './v1ArchivedBatchCheckpoint';
import type { V1RunLeaseOwnership } from './v1RunLease';
import { updateFinderCandidateDigest } from './finderCandidateDigest';

type ProgressInput = { runId: string; gameId: string; eventId: string; planKey: string; receiptKey: string; evidenceKey: string;
  reuseManifestHash?: string; generation?: number };
type ProgressDocument = { version: 1; scope: V1ArchivedBatchScope; gameId: string; eventId: string; candidates: NBACandidate[] };
const progressScopes = new WeakMap<object, ProgressInput>();

function progressScope(input: ProgressInput, index: number): V1ArchivedBatchScope {
  if (input.reuseManifestHash !== undefined && !/^[a-f0-9]{64}$/.test(input.reuseManifestHash)) {
    throw new Error('V1_FINDER_PROGRESS_INVALID');
  }
  if (input.generation !== undefined && (!Number.isSafeInteger(input.generation) || input.generation < 0 || input.generation >= 1250)) {
    throw new Error('V1_FINDER_PROGRESS_INVALID');
  }
  return { runId: input.runId, planKey: input.planKey, receiptKey: input.receiptKey, evidenceKey: input.evidenceKey,
    player: `__FINDER_PROGRESS_${index}${input.reuseManifestHash ? `_${input.reuseManifestHash}` : ''}${input.generation ? `_g${input.generation}` : ''}__`,
    modelVersion: 'strict-finder-progress-v1' };
}

type ProgressHistoryEntry = { version: 1; input: ProgressInput; generation: number; selectionHash: string | null;
  previous: { count: number; digest: string; algorithm?: 'json-v1' } | null; previousEntryHash: string | null };

function historyScope(input: ProgressInput, generation: number): V1ArchivedBatchScope {
  const scope = progressScope({ ...input, generation: 0 }, 0);
  return { ...scope, player: `__FINDER_HISTORY_${generation}${input.reuseManifestHash ? `_${input.reuseManifestHash}` : ''}__`,
    modelVersion: 'strict-finder-history-v1' };
}

export async function readV1FinderProgressHistory(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint) {
  const base = { ...input, generation: 0 };
  const entries: ProgressHistoryEntry[] = [];
  let previousEntryHash: string | null = null;
  for (let generation = 0; generation < 1250; generation += 1) {
    const bytes = await checkpoint.read(historyScope(base, generation));
    if (!bytes) return entries;
    let entry: ProgressHistoryEntry;
    try { entry = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new Error('V1_FINDER_HISTORY_INVALID'); }
    if (entry.version !== 1 || JSON.stringify(entry.input) !== JSON.stringify(base) || entry.generation !== generation
      || entry.previousEntryHash !== previousEntryHash
      || entry.selectionHash !== null && !/^[a-f0-9]{64}$/.test(entry.selectionHash)
      || generation === 0 && entry.previous !== null
      || generation > 0 && (!entry.previous || !Number.isSafeInteger(entry.previous.count) || entry.previous.count < 0
        || !/^[a-f0-9]{64}$/.test(entry.previous.digest)
        || entry.previous.algorithm !== undefined && entry.previous.algorithm !== 'json-v1')) throw new Error('V1_FINDER_HISTORY_INVALID');
    entries.push(entry);
    previousEntryHash = createHash('sha256').update(bytes).digest('hex');
  }
  if (await checkpoint.read(historyScope(base, 1250))) throw new Error('V1_FINDER_HISTORY_LIMIT');
  return entries;
}

export async function appendV1FinderProgressHistory(input: ProgressInput, selectionHash: string | null,
  previous: ProgressHistoryEntry['previous'], checkpoint: V1ArchivedBatchCheckpoint, lease: V1RunLeaseOwnership) {
  const base = { ...input, generation: 0 };
  const entries = await readV1FinderProgressHistory(base, checkpoint);
  const generation = entries.length;
  if (generation >= 1250 || selectionHash !== null && !/^[a-f0-9]{64}$/.test(selectionHash)
    || generation === 0 && previous !== null || generation > 0 && (!previous || !Number.isSafeInteger(previous.count)
      || previous.count < 0 || !/^[a-f0-9]{64}$/.test(previous.digest)
      || previous.algorithm !== undefined && previous.algorithm !== 'json-v1')) throw new Error('V1_FINDER_HISTORY_INVALID');
  const previousBytes = generation ? await checkpoint.read(historyScope(base, generation - 1)) : null;
  if (generation && !previousBytes) throw new Error('V1_FINDER_HISTORY_INVALID');
  const entry: ProgressHistoryEntry = { version: 1, input: base, generation, selectionHash, previous,
    previousEntryHash: previousBytes ? createHash('sha256').update(previousBytes).digest('hex') : null };
  await checkpoint.save(historyScope(base, generation), Buffer.from(JSON.stringify(entry)), lease);
  return entry;
}

function verifyProgress(document: ProgressDocument, input: ProgressInput, scope: V1ArchivedBatchScope): void {
  if (document.version !== 1 || JSON.stringify(document.scope) !== JSON.stringify(scope)
    || document.gameId !== input.gameId || document.eventId !== input.eventId
    || !Array.isArray(document.candidates) || document.candidates.length < 1 || document.candidates.length > 8
    || document.candidates.some(candidate => candidate.gameId !== input.gameId || candidate.eventId !== input.eventId
      || typeof candidate.id !== 'string' || candidate.historicalReplay === true
      || candidate.nbaPrediction != null && candidate.nbaPrediction.modelVersion !== 'NBA_MODEL_V1'
      || candidate.nbaPrediction?.eligibleForReview === true
      || candidate.nbaPrediction?.valueQualified === true || candidate.eliteAnalysis?.eliteQualified === true
      || candidate.eliteAnalysis?.valueQualified === true || candidate.eliteAnalysis?.researchQualified === true)) {
    throw new Error('V1_FINDER_PROGRESS_INVALID');
  }
}

export function createV1FinderProgress(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint, lease: V1RunLeaseOwnership,
  options?: { shouldYield?: () => boolean; fallback?: V1FinderProgress; replaySequences?: readonly (readonly string[])[] }) {
  if (options?.fallback) {
    const previous = progressScopes.get(options.fallback);
    if (!previous || previous.runId !== input.runId || previous.gameId !== input.gameId || previous.eventId !== input.eventId
      || previous.planKey !== input.planKey || previous.receiptKey !== input.receiptKey
      || previous.evidenceKey !== input.evidenceKey || previous.reuseManifestHash !== input.reuseManifestHash
      || (previous.generation ?? 0) >= (input.generation ?? 0)) throw new Error('V1_FINDER_PROGRESS_SCOPE_INVALID');
  }
  const replaySequences = (options?.replaySequences ?? []).map(sequence => ({ ids: sequence, present: new Set(sequence), position: 0 }));
  if (replaySequences.some(sequence => sequence.ids.length !== sequence.present.size)) throw new Error('V1_FINDER_PROGRESS_INVALID');
  let index = 0;
  let pending: NBACandidate[] = [];
  let prior: string[] | undefined;
  const locations = new Map<string, number>();
  const batchIds: string[][] = [];
  const batchHashes: string[] = [];
  let cachedIndex = -1;
  let cachedCandidates: NBACandidate[] = [];
  let replayed = 0;
  async function initialize() {
    if (prior) return;
    const ids: string[] = [];
    for (let start = 0; start < 1250; start += 4) {
      const count = Math.min(4, 1250 - start);
      const scopes = Array.from({ length: count }, (_, offset) => progressScope(input, start + offset));
      const results = await Promise.all(scopes.map(scope => checkpoint.read(scope)));
      for (let offset = 0; offset < count; offset += 1) {
        const batch = start + offset;
        const bytes = results[offset];
        if (!bytes) {
          index = batch;
          prior = ids;
          return;
        }
        const document = decodeFinderArchive<ProgressDocument>(bytes);
        verifyProgress(document, input, scopes[offset]);
        const names = document.candidates.map(item => item.id);
        for (const id of names) {
          if (locations.has(id)) throw new Error('V1_FINDER_PROGRESS_INVALID');
          locations.set(id, batch);
          ids.push(id);
        }
        batchIds.push(names);
        batchHashes.push(createHash('sha256').update(bytes).digest('hex'));
      }
    }
    if (await checkpoint.read(progressScope(input, 1250))) throw new Error('V1_FINDER_PROGRESS_LIMIT');
    index = 1250;
    prior = ids;
  }
  async function flush() {
    await initialize();
    if (!pending.length) return;
    if (index >= 1250) throw new Error('V1_FINDER_PROGRESS_LIMIT');
    const scope = progressScope(input, index);
    const document: ProgressDocument = { version: 1, scope, gameId: input.gameId, eventId: input.eventId, candidates: pending };
    verifyProgress(document, input, scope);
    await checkpoint.save(scope, encodeFinderArchive(document), lease);
    pending = [];
    index += 1;
  }
  const progress = { append: async (candidate: NBACandidate) => {
    await initialize();
    for (const sequence of replaySequences) if (sequence.present.has(candidate.id)) {
      if (sequence.ids[sequence.position] !== candidate.id) throw new Error('V1_FINDER_PROGRESS_CONFLICT');
      sequence.position += 1;
    }
    if (replayed < prior!.length) {
      if (prior![replayed] !== candidate.id) throw new Error('V1_FINDER_PROGRESS_CONFLICT');
      replayed += 1;
      return;
    }
    pending.push(candidate);
    if (pending.length === 8) await flush();
    if (options?.shouldYield?.()) {
      await flush();
      throw new Error('V1_FINDER_YIELD');
    }
  }, find: async (id: string): Promise<NBACandidate | null> => {
    await initialize();
    const batch = locations.get(id);
    if (batch == null) return options?.fallback ? options.fallback.find(id) : null;
    if (batch !== cachedIndex) {
      const scope = progressScope(input, batch);
      const bytes = await checkpoint.read(scope);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== batchHashes[batch]) {
        throw new Error('V1_FINDER_PROGRESS_INVALID');
      }
      const document = decodeFinderArchive<ProgressDocument>(bytes);
      verifyProgress(document, input, scope);
      if (JSON.stringify(document.candidates.map(candidate => candidate.id)) !== JSON.stringify(batchIds[batch])) {
        throw new Error('V1_FINDER_PROGRESS_INVALID');
      }
      cachedCandidates = document.candidates;
      cachedIndex = batch;
    }
    return cachedCandidates.find(candidate => candidate.id === id) ?? null;
  }, flush, assertReplayComplete: () => {
    if (replaySequences.some(sequence => sequence.position !== sequence.ids.length)) throw new Error('V1_FINDER_PROGRESS_CONFLICT');
    if (prior && replayed !== prior.length) throw new Error('V1_FINDER_PROGRESS_MISMATCH');
  } };
  progressScopes.set(progress, { ...input });
  return progress;
}

export type V1FinderProgress = ReturnType<typeof createV1FinderProgress>;

export function isV1FinderProgressBound(progress: V1FinderProgress, evidenceKey: string, gameId: string, eventId: string) {
  const scope = progressScopes.get(progress);
  return Boolean(scope && scope.evidenceKey === evidenceKey && scope.gameId === gameId && scope.eventId === eventId);
}

export type V1FinderProgressPrefix = {
  status: 'INCOMPLETE'; current: false; prospectivePrediction: false;
  candidateCount: number; batches: number; nextBatch: number;
};

/**
 * Pulls the contiguous persisted prefix, at most one full batch per yield.
 * The supplied scope is copied immediately. Pending rows are excluded.
 *
 * Every yield is provisional: later reads, duplicate checks, or the final
 * stability recheck can fail. Drain the generator through its done result to
 * receive the incomplete-prefix summary; breaking early skips those checks.
 * A missing next batch is not completion or publication authority. A consumer
 * must independently verify a trusted completion manifest, count and digest,
 * freshness, and publication rules before committing any output.
 *
 * Real checkpoint reads authenticate stored bytes. Rechecking observed hashes
 * detects changes during the scan, but cannot provide an atomic snapshot.
 * Aside from one batch, only bounded identity and hash metadata is retained.
 */
export function iterateV1FinderProgressBatches(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint):
  AsyncGenerator<NBACandidate[], V1FinderProgressPrefix, void> {
  return iterateProgressBatches({ ...input }, checkpoint);
}

export async function summarizeV1FinderProgress(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint,
  algorithm?: 'json-v1', visit?: (batch: NBACandidate[]) => void) {
  const digest = createHash('sha256');
  if (algorithm === 'json-v1') digest.update('finder-progress-json-v1:');
  let count = 0;
  for await (const batch of iterateV1FinderProgressBatches(input, checkpoint)) {
    for (const candidate of batch) {
      if (algorithm === 'json-v1') {
        const json = JSON.stringify(candidate);
        digest.update(`${Buffer.byteLength(json)}:`).update(json);
      } else updateFinderCandidateDigest(digest, candidate);
      count += 1;
    }
    visit?.(batch);
  }
  return { count, digest: digest.digest('hex'), ...(algorithm ? { algorithm } : {}) };
}

async function* iterateProgressBatches(boundInput: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint):
  AsyncGenerator<NBACandidate[], V1FinderProgressPrefix, void> {
  const hashPattern = /^[a-f0-9]{64}(?![\s\S])/;
  if (typeof boundInput.runId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}(?![\s\S])/.test(boundInput.runId)
    || ![boundInput.planKey, boundInput.receiptKey, boundInput.evidenceKey].every(value =>
      typeof value === 'string' && hashPattern.test(value))
    || boundInput.reuseManifestHash !== undefined && !hashPattern.test(boundInput.reuseManifestHash)
    || boundInput.generation !== undefined && (!Number.isSafeInteger(boundInput.generation)
      || boundInput.generation < 0 || boundInput.generation >= 1250)
    || ![boundInput.gameId, boundInput.eventId].every(value =>
      typeof value === 'string' && value.trim().length > 0 && value.length <= 200)) {
    throw new Error('V1_FINDER_PROGRESS_INVALID');
  }
  const hashes: string[] = [];
  const identities = new Set<string>();
  let identityBytes = 0;
  for (let index = 0; index < 1250; index += 1) {
    const scope = progressScope(boundInput, index);
    const bytes = await checkpoint.read(scope);
    if (!bytes) break;
    const document = decodeFinderArchive<ProgressDocument>(bytes);
    verifyProgress(document, boundInput, scope);
    for (const candidate of document.candidates) {
      const size = Buffer.byteLength(candidate.id);
      identityBytes += size;
      if (!size || size > 4096 || identityBytes > 8 * 1024 * 1024 || identities.has(candidate.id)) {
        throw new Error('V1_FINDER_PROGRESS_INVALID');
      }
      identities.add(candidate.id);
    }
    hashes.push(createHash('sha256').update(bytes).digest('hex'));
    yield document.candidates;
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  const nextScope = progressScope(boundInput, hashes.length);
  if (await checkpoint.read(nextScope)) {
    throw new Error(hashes.length === 1250 ? 'V1_FINDER_PROGRESS_LIMIT' : 'V1_FINDER_PROGRESS_CHANGED');
  }
  for (const [index, hash] of hashes.entries()) {
    const bytes = await checkpoint.read(progressScope(boundInput, index));
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== hash) {
      throw new Error('V1_FINDER_PROGRESS_CHANGED');
    }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  if (await checkpoint.read(nextScope)) throw new Error('V1_FINDER_PROGRESS_CHANGED');
  return { status: 'INCOMPLETE' as const, current: false as const, prospectivePrediction: false as const,
    candidateCount: identities.size, batches: hashes.length, nextBatch: hashes.length };
}

/**
 * Visits provisional persisted rows. The callback must only accumulate
 * temporary data; the final checks can still fail after it has run.
 */
export async function visitV1FinderProgress(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint,
  visit: (candidate: NBACandidate) => Promise<void> | void) {
  const batches = iterateV1FinderProgressBatches(input, checkpoint);
  while (true) {
    const result = await batches.next();
    if (result.done) return result.value;
    for (const candidate of result.value) await visit(candidate);
  }
}

async function loadProgress(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint) {
  const candidates: NBACandidate[] = [];
  const identities = new Set<string>();
  for (let index = 0; index < 1250; index += 1) {
    const scope = progressScope(input, index);
    const bytes = await checkpoint.read(scope);
    if (!bytes) return { candidates, batches: index };
    const document = decodeFinderArchive<ProgressDocument>(bytes);
    verifyProgress(document, input, scope);
    for (const candidate of document.candidates) {
      if (identities.has(candidate.id)) throw new Error('V1_FINDER_PROGRESS_INVALID');
      identities.add(candidate.id);
      candidates.push(candidate);
    }
  }
  if (await checkpoint.read(progressScope(input, 1250))) throw new Error('V1_FINDER_PROGRESS_LIMIT');
  return { candidates, batches: 1250 };
}

export async function readV1FinderProgress(input: ProgressInput, checkpoint: V1ArchivedBatchCheckpoint) {
  const { candidates } = await loadProgress(input, checkpoint);
  return { status: 'INCOMPLETE' as const, current: false as const, prospectivePrediction: false as const,
    candidates: candidates.map(candidate => ({ ...candidate, historicalReplay: true as const, priceFreshness: 'STALE' as const,
      nbaPrediction: candidate.nbaPrediction ? { ...candidate.nbaPrediction, eligibleForReview: false, valueQualified: false,
        expectedValuePercent: null, quoteStatus: 'UNAVAILABLE' as const,
        reasons: [...candidate.nbaPrediction.reasons, 'HISTORICAL_REPLAY_NOT_PROSPECTIVE'] } : null })) };
}