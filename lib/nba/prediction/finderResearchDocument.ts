import { createHash } from 'node:crypto';
import type { NBAFinderSummary, NBACandidate } from '../../finder/nbaEngine';
import type { NBAMatchup } from '../presentation/types';
import { decodeFinderArchive, encodeFinderArchive, FINDER_ARCHIVE_LIMITS } from './finderArchiveCodec.ts';

export type FinderResearchDocument = { classification: string; validation: string; capturedAt: string;
  result: NBAFinderSummary; matchupProofs: Record<string, NBAMatchup> };
type Batch = { name: string; sha256: string; size: number; count: number };
type IndexedDocument = FinderResearchDocument & { candidateBatches?: Batch[] };
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const MAX_BATCH_CANDIDATES = 32;

function boundedNodeCount(value: unknown): number {
  const pending = [value];
  let count = 0;
  while (pending.length) {
    const current = pending.pop();
    if (++count > FINDER_ARCHIVE_LIMITS.expandedNodes) return count;
    if (current !== null && typeof current === 'object') {
      for (const child of Object.values(current)) pending.push(child);
    }
  }
  return count;
}

export async function encodeFinderResearchDocument(document: FinderResearchDocument) {
  const candidates = document.result.nbaCandidates;
  const header = JSON.stringify({ ...document, result: { ...document.result, nbaCandidates: [] } });
  let expanded = Buffer.byteLength(header);
  let nodes = boundedNodeCount(JSON.parse(header));
  const sizes: Array<{ bytes: number; nodes: number }> = [];
  for (const [index, candidate] of candidates.entries()) {
    if (index > 0 && index % 8 === 0) await new Promise<void>(resolve => setImmediate(resolve));
    const serialized = JSON.stringify(candidate);
    const size = { bytes: Buffer.byteLength(serialized), nodes: boundedNodeCount(JSON.parse(serialized)) };
    sizes.push(size);
    expanded += size.bytes + 1;
    nodes += size.nodes;
  }
  if (expanded < FINDER_ARCHIVE_LIMITS.expandedBytes - 1024 && nodes <= FINDER_ARCHIVE_LIMITS.expandedNodes) {
    return [{ name: 'finder.json', bytes: encodeFinderArchive(document) }];
  }
  const artifacts: Array<{ name: string; bytes: Buffer }> = [];
  const batches: Batch[] = [];
  for (let offset = 0; offset < candidates.length;) {
    if (offset > 0) await new Promise<void>(resolve => setImmediate(resolve));
    if (batches.length >= 48) throw new Error('FINDER_RESEARCH_BATCH_LIMIT');
    let end = offset;
    let bytes = 32;
    let nodes = 2;
    while (end < candidates.length && end - offset < MAX_BATCH_CANDIDATES
      && bytes + sizes[end].bytes + 1 < FINDER_ARCHIVE_LIMITS.expandedBytes
      && nodes + sizes[end].nodes <= FINDER_ARCHIVE_LIMITS.expandedNodes) {
      bytes += sizes[end].bytes + 1;
      nodes += sizes[end].nodes;
      end += 1;
    }
    if (end === offset) throw new Error('FINDER_RESEARCH_BATCH_LIMIT');
    const rows = candidates.slice(offset, end);
    offset = end;
    const encoded = encodeFinderArchive({ nbaCandidates: rows });
    const name = `finder-batch-${String(batches.length).padStart(3, '0')}.json`;
    batches.push({ name, sha256: sha(encoded), size: encoded.length, count: rows.length });
    artifacts.push({ name, bytes: encoded });
  }
  const index = { ...document, candidateBatches: batches, result: { ...document.result,
    nbaCandidates: candidates.map(candidate => ({ id: candidate.id, nbaPrediction: candidate.nbaPrediction ? {
      modelVersion: candidate.nbaPrediction.modelVersion, probabilities: candidate.nbaPrediction.probabilities,
      expectedValuePercent: candidate.nbaPrediction.expectedValuePercent,
    } : null })) } };
  return [{ name: 'finder.json', bytes: encodeFinderArchive(index) }, ...artifacts];
}

// Visitor results must remain provisional until the complete document has been verified.
export async function visitFinderResearchDocument(bytes: Uint8Array, read: (name: string) => Promise<Uint8Array>,
  visit: (candidate: NBACandidate, index: number) => Promise<void> | void): Promise<FinderResearchDocument> {
  const document = decodeFinderArchive<IndexedDocument>(bytes);
  if (document.candidateBatches === undefined) {
    if (!Array.isArray(document.result?.nbaCandidates)) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
    for (const [index, candidate] of document.result.nbaCandidates.entries()) await visit(candidate, index);
    return { ...document, result: { ...document.result, nbaCandidates: [] } };
  }
  if (!Array.isArray(document.candidateBatches) || !document.candidateBatches.length || document.candidateBatches.length > 48
    || !Array.isArray(document.result?.nbaCandidates) || document.result.nbaCandidates.length > 10000) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
  const names = new Set<string>();
  const indexes = new Map<string, { position: number; prediction: NBACandidate['nbaPrediction'] }>();
  for (const [position, candidate] of document.result.nbaCandidates.entries()) {
    if (typeof candidate.id !== 'string' || indexes.has(candidate.id)) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
    indexes.set(candidate.id, { position, prediction: candidate.nbaPrediction });
  }
  const seen = new Set<string>();
  for (const entry of document.candidateBatches) {
    if (!/^finder-batch-\d{3}\.json$/.test(entry.name) || names.has(entry.name) || !/^[a-f0-9]{64}$/.test(entry.sha256)
      || !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > FINDER_ARCHIVE_LIMITS.bytes
      || !Number.isSafeInteger(entry.count) || entry.count < 1 || entry.count > MAX_BATCH_CANDIDATES) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
    names.add(entry.name);
    const content = await read(entry.name);
    if (content.byteLength !== entry.size || sha(content) !== entry.sha256) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
    const batch = decodeFinderArchive<{ nbaCandidates: NBACandidate[] }>(content);
    if (!Array.isArray(batch.nbaCandidates) || batch.nbaCandidates.length !== entry.count) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
    for (const candidate of batch.nbaCandidates) {
      const index = indexes.get(candidate.id);
      if (typeof candidate.id !== 'string' || !index || seen.has(candidate.id)
        || JSON.stringify(index.prediction) !== JSON.stringify(candidate.nbaPrediction ? {
          modelVersion: candidate.nbaPrediction.modelVersion, probabilities: candidate.nbaPrediction.probabilities,
          expectedValuePercent: candidate.nbaPrediction.expectedValuePercent,
        } : null)) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
      seen.add(candidate.id);
      await visit(candidate, index.position);
    }
  }
  if (seen.size !== document.result.nbaCandidates.length) throw new Error('FINDER_RESEARCH_BATCH_INVALID');
  const rest = { ...document };
  delete rest.candidateBatches;
  return { ...rest, result: { ...document.result, nbaCandidates: [] } };
}

export async function readFinderResearchDocument(bytes: Uint8Array, read: (name: string) => Promise<Uint8Array>): Promise<FinderResearchDocument> {
  const candidates: NBACandidate[] = [];
  const document = await visitFinderResearchDocument(bytes, read, (candidate, index) => {
    candidates[index] = candidate;
  });
  return { ...document, result: { ...document.result, nbaCandidates: candidates } };
}