import { createHash } from 'node:crypto';
import { runNBAFinderDeepSearch, type NBACandidate } from '../../finder/nbaEngine';
import { nbaArchivedEvidenceAsOf, type NBAArchivedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import type { NBAReceiptPropSource } from './researchReceipt';
import { decodeFinderArchive, encodeFinderArchive } from './finderArchiveCodec';
import { V1ArchivedBatchCheckpoint, type V1ArchivedBatchScope } from './v1ArchivedBatchCheckpoint';
import type { V1RunLeaseOwnership } from './v1RunLease';

// Checkpoint namespace only: this does not change the underlying prediction model.
// Older checkpoints may contain a different book's timestamp or opposite price.
const MODEL_VERSION = 'strict-archived-finder-v1-quote-provenance-2';
const PROVISIONAL_MODEL_VERSION = 'strict-provisional-finder-v2-quote-provenance-2';
export const V1_ARCHIVED_REPORT_CHECKPOINT_VERSION = 'strict-archived-report-v1-quote-provenance-2';
const MAX_PART_BYTES = 8 * 1024 * 1024;
const MAX_PART_NODES = 500_000;
const MAX_PARTS = 256;
const MAX_CANDIDATES = 10_000;
const MAX_PLAYER_BYTES = 128 * 1024 * 1024;
const MAX_PLAYER_NODES = 6_000_000;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type V1ArchivedResearchInput = {
  runId: string; date: string; gameId: string; eventId: string; planKey: string; receiptKey: string; evidenceKey: string;
  evidence: NBAArchivedPublicEvidence; receipt: NBAReceiptPropSource; provisionalAvailability?: boolean;
};

function scope(input: V1ArchivedResearchInput, player: string): V1ArchivedBatchScope {
  return { runId: input.runId, planKey: input.planKey, receiptKey: input.receiptKey, evidenceKey: input.evidenceKey,
    player, modelVersion: input.provisionalAvailability ? PROVISIONAL_MODEL_VERSION : MODEL_VERSION };
}

function players(input: V1ArchivedResearchInput): string[] {
  if (input.receipt.sourceOrigin !== 'LOCALLY_SUPPLIED_RECEIPT' || input.receipt.events.length !== 1
    || input.receipt.events[0].id !== input.eventId || Object.keys(input.receipt.propsByEventId).join(',') !== input.eventId) {
    throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  }
  const names = [...new Set((input.receipt.propsByEventId[input.eventId] ?? []).map(prop => prop.player))];
  if (!names.length || names.length > 100 || names.some(name => typeof name !== 'string' || !name.trim() || name.length > 200)) {
    throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
  }
  return names;
}

function verifyCandidates(candidates: NBACandidate[], expected: V1ArchivedBatchScope) {
  if (candidates.some(candidate => candidate.playerName !== expected.player || candidate.historicalReplay !== true
      || candidate.priceFreshness !== 'STALE' || candidate.nbaPrediction?.eligibleForReview === true
      || candidate.nbaPrediction?.valueQualified === true || candidate.nbaPrediction?.expectedValuePercent != null)) {
    throw new Error('V1_ARCHIVED_BATCH_INVALID');
  }
}

function partScope(expected: V1ArchivedBatchScope, hash: string): V1ArchivedBatchScope {
  return { ...expected, player: `__PART__:${hash}` };
}

async function* decodeBatch(bytes: Uint8Array, expected: V1ArchivedBatchScope, checkpoint: V1ArchivedBatchCheckpoint): AsyncGenerator<NBACandidate> {
  const document = decodeFinderArchive<{ version: number; scope: V1ArchivedBatchScope; candidates?: NBACandidate[];
    parts?: string[]; candidateCount?: number }>(bytes);
  if (JSON.stringify(document.scope) !== JSON.stringify(expected)) throw new Error('V1_ARCHIVED_BATCH_INVALID');
  if (document.version === 1 && Array.isArray(document.candidates)) {
    verifyCandidates(document.candidates, expected);
    yield* document.candidates;
    return;
  }
  if ((document.version !== 2 && document.version !== 3) || !Array.isArray(document.parts) || !document.parts.length || document.parts.length > MAX_PARTS
    || new Set(document.parts).size !== document.parts.length || document.parts.some(hash => !/^[a-f0-9]{64}$/.test(hash))
    || !Number.isSafeInteger(document.candidateCount) || document.candidateCount! < 1 || document.candidateCount! > MAX_CANDIDATES) {
    throw new Error('V1_ARCHIVED_BATCH_INVALID');
  }
  let count = 0;
  let storedBytes = 0;
  let totalBytes = 0;
  let totalNodes = 0;
  for (const hash of document.parts) {
    const part = await checkpoint.read(partScope(expected, hash));
    if (!part || sha(part) !== hash) throw new Error('V1_ARCHIVED_BATCH_INVALID');
    storedBytes += part.byteLength;
    if (storedBytes > MAX_PLAYER_BYTES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
    const decoded = decodeFinderArchive<{ version: number; scope: V1ArchivedBatchScope; candidates: NBACandidate[] }>(part);
    if (decoded.version !== document.version || JSON.stringify(decoded.scope) !== JSON.stringify(expected)
      || !Array.isArray(decoded.candidates) || !decoded.candidates.length) throw new Error('V1_ARCHIVED_BATCH_INVALID');
    verifyCandidates(decoded.candidates, expected);
    let partBytes = 4096;
    let partNodes = 100;
    for (const candidate of decoded.candidates) {
      const size = candidateSize(candidate);
      partBytes += size.size + 1;
      partNodes += size.nodes;
      if (partBytes > MAX_PART_BYTES || partNodes > MAX_PART_NODES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
      if (document.version === 2) {
        totalBytes += size.size;
        totalNodes += size.nodes;
        if (totalBytes > MAX_PLAYER_BYTES || totalNodes > MAX_PLAYER_NODES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
      }
      count += 1;
      if (count > document.candidateCount!) throw new Error('V1_ARCHIVED_BATCH_INVALID');
      yield candidate;
      await new Promise<void>(resolve => setImmediate(resolve));
    }
  }
  if (count !== document.candidateCount) throw new Error('V1_ARCHIVED_BATCH_INVALID');
}

function candidateSize(candidate: NBACandidate) {
  const json = JSON.stringify(candidate);
  const size = Buffer.byteLength(json);
  const pending: unknown[] = [JSON.parse(json)];
  let nodes = 0;
  while (pending.length) {
    const value = pending.pop();
    if (++nodes > MAX_PART_NODES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
    if (value !== null && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  if (size > MAX_PART_BYTES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
  return { size, nodes };
}

function createBatchWriter(expected: V1ArchivedBatchScope, checkpoint: V1ArchivedBatchCheckpoint, lease: V1RunLeaseOwnership) {
  const parts: string[] = [];
  let batch: NBACandidate[] = [];
  let bytes = 4096;
  let nodes = 100;
  let storedBytes = 0;
  let count = 0;
  const identities = new Set<string>();
  async function savePart() {
    if (!batch.length) return;
    const encoded = encodeFinderArchive({ version: 3, scope: expected, candidates: batch });
    const hash = sha(encoded);
    storedBytes += encoded.byteLength;
    if (storedBytes > MAX_PLAYER_BYTES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
    if (parts.includes(hash) || parts.length >= MAX_PARTS) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
    await checkpoint.save(partScope(expected, hash), encoded, lease);
    parts.push(hash);
    batch = [];
    bytes = 4096;
    nodes = 100;
  }
  return {
    append: async (candidate: NBACandidate) => {
      verifyCandidates([candidate], expected);
      if (identities.has(candidate.id)) throw new Error('V1_ARCHIVED_BATCH_INVALID');
      identities.add(candidate.id);
      if (identities.size > MAX_CANDIDATES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
      const size = candidateSize(candidate);
      if (size.size + 4097 > MAX_PART_BYTES || size.nodes + 100 > MAX_PART_NODES) {
        throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
      }
      if (batch.length && (bytes + size.size + 1 > MAX_PART_BYTES || nodes + size.nodes > MAX_PART_NODES)) await savePart();
      batch.push(candidate);
      bytes += size.size + 1;
      nodes += size.nodes;
      count += 1;
      await new Promise<void>(resolve => setImmediate(resolve));
    },
    finish: async (expectedCount: number) => {
      if (count !== expectedCount) throw new Error('V1_ARCHIVED_BATCH_INVALID');
      if (!parts.length) {
        try { return encodeFinderArchive({ version: 1, scope: expected, candidates: batch }); }
        catch (error) {
          if (!(error instanceof Error) || !['FINDER_ARCHIVE_INVALID:EXPANDED_NODES',
            'FINDER_ARCHIVE_INVALID:EXPANDED_BYTES'].includes(error.message)) throw error;
        }
      }
      await savePart();
      if (!parts.length) throw new Error('V1_ARCHIVED_BATCH_INVALID');
      return encodeFinderArchive({ version: 3, scope: expected, parts, candidateCount: count });
    },
  };
}

export async function runV1ArchivedResearchBatches(input: V1ArchivedResearchInput, checkpoint: V1ArchivedBatchCheckpoint,
  lease: V1RunLeaseOwnership | null, maximumNewPlayers: number, onBatch?: () => Promise<void>, collectCandidates = true,
  onCandidate?: (candidate: NBACandidate) => Promise<void> | void) {
  if (!Number.isSafeInteger(maximumNewPlayers) || maximumNewPlayers < 0 || maximumNewPlayers > 20
    || maximumNewPlayers > 0 && !lease) {
    throw new Error('V1_ARCHIVED_RESEARCH_LIMIT_INVALID');
  }
  nbaArchivedEvidenceAsOf(input.evidence);
  const names = players(input);
  let processed = 0;
  let reused = 0;
  let candidateCount = 0;
  let collectedBytes = 0;
  let collectedNodes = 0;
  const candidates: NBACandidate[] = [];
  const identities = new Set<string>();
  for (const player of names) {
    const batchScope = scope(input, player);
    let bytes = await checkpoint.read(batchScope);
    if (bytes) reused += 1;
    else {
      if (processed >= maximumNewPlayers) continue;
      const writer = createBatchWriter(batchScope, checkpoint, lease!);
      const result = await runNBAFinderDeepSearch(input.date, { strictPreparedEvidence: true,
        archivedPublicEvidence: input.evidence, archivedPlayer: player, provisionalAvailability: input.provisionalAvailability,
        streamArchivedCandidates: true, onStrictCandidate: async candidate => {
          if (candidate.gameId !== input.gameId || candidate.eventId !== input.eventId) {
            throw new Error('V1_ARCHIVED_RESEARCH_SCOPE_INVALID');
          }
          await writer.append(candidate);
        },
        validationGameIds: [input.gameId],
        validationMaxGames: 1, receiptProps: input.receipt });
      if (!Number.isSafeInteger(result.streamedCandidateCount)) throw new Error('V1_ARCHIVED_BATCH_INVALID');
      bytes = await writer.finish(result.streamedCandidateCount!);
      await checkpoint.save(batchScope, bytes, lease!);
      processed += 1;
      await onBatch?.();
    }
    for await (const candidate of decodeBatch(bytes, batchScope, checkpoint)) {
      if (candidate.gameId !== input.gameId || candidate.eventId !== input.eventId || identities.has(candidate.id)) {
        throw new Error('V1_ARCHIVED_BATCH_INVALID');
      }
      identities.add(candidate.id);
      if (identities.size > MAX_CANDIDATES) throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
      candidateCount += 1;
      if (collectCandidates) {
        const size = candidateSize(candidate);
        collectedBytes += size.size;
        collectedNodes += size.nodes;
        if (collectedBytes > MAX_PLAYER_BYTES || collectedNodes > MAX_PLAYER_NODES) {
          throw new Error('V1_ARCHIVED_BATCH_CANDIDATE_LIMIT');
        }
        candidates.push(candidate);
      }
      await onCandidate?.(candidate);
    }
  }
  return { status: processed + reused === names.length ? 'COMPLETE' as const : 'IN_PROGRESS' as const,
    totalPlayers: names.length, completedPlayers: processed + reused, processedPlayers: processed, reusedPlayers: reused, candidateCount, candidates };
}