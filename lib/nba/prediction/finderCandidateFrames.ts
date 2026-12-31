import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NBACandidate } from '../../finder/nbaEngine';
import { decodeFinderArchive, encodeFinderArchive, FINDER_ARCHIVE_LIMITS } from './finderArchiveCodec';
import { updateFinderCandidateBatchDigests, updateFinderCandidateDigest } from './finderCandidateDigest';
import type { V1HostedStreamingArtifact } from './v1HostedStreamingCoordinator';

const CHUNK = 4 * 1024 * 1024;
const MAX_CANDIDATES = 10_000;
const MAX_TOTAL = 1024 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;

type Summary = { count: number; digest: string };
export type FinderCandidateFrameDescriptor = Summary & { size: number; sha256: string };
type OpenBatches = () => AsyncIterable<NBACandidate[]>;

function validSummary(summary: Summary) {
  return Number.isSafeInteger(summary.count) && summary.count > 0 && summary.count <= MAX_CANDIDATES
    && HASH.test(summary.digest);
}

function verifyCandidate(candidate: NBACandidate, ids: Set<string>) {
  if (!candidate || typeof candidate.id !== 'string' || !candidate.id || Buffer.byteLength(candidate.id) > 4096
    || ids.has(candidate.id) || ids.size >= MAX_CANDIDATES) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
  ids.add(candidate.id);
}

function addCandidate(hash: ReturnType<typeof createHash>, candidate: NBACandidate, ids: Set<string>) {
  verifyCandidate(candidate, ids);
  updateFinderCandidateDigest(hash, candidate);
}

// Progress decoding already shares repeated evidence by identity. Encode that
// graph directly in the existing finder-shared-json-v1 format, avoiding a
// stringify/parse and canonical comparison of every expanded subtree. Every
// candidate must first pass addCandidate's synchronous losslessness checks.
function encodeValidatedBatch(batch: NBACandidate[]): Buffer {
  type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
  const document = { candidates: batch };
  const seen = new WeakMap<object, { count: number; height: number; bytes: number }>();
  const uses = new WeakMap<object, number>();
  const active = new Set<object>();
  function inspect(value: unknown, depth: number): { count: number; height: number; bytes: number } {
    if (depth > FINDER_ARCHIVE_LIMITS.depth) throw new Error('FINDER_ARCHIVE_INVALID:DEPTH');
    if (value === null || typeof value !== 'object') return { count: 1, height: 0, bytes: Buffer.byteLength(JSON.stringify(value)) };
    if (active.has(value)) throw new Error('FINDER_ARCHIVE_INVALID');
    uses.set(value, (uses.get(value) ?? 0) + 1);
    const previous = seen.get(value);
    if (previous) {
      if (depth + previous.height > FINDER_ARCHIVE_LIMITS.depth) throw new Error('FINDER_ARCHIVE_INVALID:DEPTH');
      return previous;
    }
    active.add(value);
    let count = 1;
    let height = 0;
    let bytes = 2;
    const array = Array.isArray(value);
    const children = Object.entries(value);
    for (const [index, [key, child]] of children.entries()) {
      const item = inspect(child, depth + 1);
      count += item.count;
      height = Math.max(height, item.height + 1);
      bytes += item.bytes + (index ? 1 : 0) + (array ? 0 : Buffer.byteLength(JSON.stringify(key)) + 1);
      if (count > FINDER_ARCHIVE_LIMITS.expandedNodes) throw new Error('FINDER_ARCHIVE_INVALID:EXPANDED_NODES');
      if (bytes > FINDER_ARCHIVE_LIMITS.expandedBytes) throw new Error('FINDER_ARCHIVE_INVALID:EXPANDED_BYTES');
    }
    active.delete(value);
    const result = { count, height, bytes };
    seen.set(value, result);
    return result;
  }
  inspect(document, 0);
  const shared: Record<string, Json> = Object.create(null);
  const encoded = new WeakMap<object, string>();
  let entries = 0;
  let references = 0;
  const canonical = (value: Json): string => {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort()
      .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
    return JSON.stringify(value);
  };
  function encode(value: unknown, allowRef = true): Json {
    if (value === null || typeof value !== 'object') return value as Json;
    if (allowRef && (uses.get(value) ?? 0) > 1 && (seen.get(value)?.bytes ?? 0) >= 256) {
      if (++references > FINDER_ARCHIVE_LIMITS.references) throw new Error('FINDER_ARCHIVE_INVALID');
      let id = encoded.get(value);
      if (!id) {
        const entry = encode(value, false);
        id = createHash('sha256').update(canonical(entry)).digest('hex');
        if (!Object.hasOwn(shared, id) && ++entries > FINDER_ARCHIVE_LIMITS.entries) throw new Error('FINDER_ARCHIVE_INVALID');
        shared[id] = entry;
        encoded.set(value, id);
      }
      return { $finderRef: id };
    }
    if (Array.isArray(value)) return value.map(child => encode(child));
    const pairs = Object.entries(value).map(([key, child]) => [key, encode(child)] as [string, Json]);
    if (Object.hasOwn(value, '$finderRef') || Object.hasOwn(value, '$finderLiteral')) {
      return { $finderLiteral: pairs as Json[] };
    }
    return Object.fromEntries(pairs);
  }
  const root = encode(document);
  const bytes = Buffer.from(JSON.stringify({ archiveEncoding: 'finder-shared-json-v1', document: root, shared }));
  if (bytes.length > FINDER_ARCHIVE_LIMITS.bytes) throw new Error('FINDER_ARCHIVE_INVALID');
  return bytes;
}

async function* frames(open: OpenBatches, expected: Summary | (() => Summary), useIdentityEncoding = false): AsyncGenerator<Uint8Array> {
  const digest = createHash('sha256');
  const ids = new Set<string>();
  for await (const batch of open()) {
    if (!Array.isArray(batch) || !batch.length || batch.length > 8) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
    for (const candidate of batch) verifyCandidate(candidate, ids);
    updateFinderCandidateBatchDigests(batch.map(candidate => ({ hashes: [digest], candidate })));
    const encoded = useIdentityEncoding ? encodeValidatedBatch(batch) : encodeFinderArchive({ candidates: batch });
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(encoded.length);
    yield prefix;
    for (let offset = 0; offset < encoded.length; offset += CHUNK) yield encoded.subarray(offset, offset + CHUNK);
  }
  const summary = typeof expected === 'function' ? expected() : expected;
  if (!validSummary(summary) || ids.size !== summary.count || digest.digest('hex') !== summary.digest) {
    throw new Error('FINDER_CANDIDATE_FRAMES_INCOMPLETE');
  }
}

export async function createFinderCandidateFrames(open: OpenBatches, expected: Summary): Promise<{
  artifact: V1HostedStreamingArtifact; descriptor: FinderCandidateFrameDescriptor;
}> {
  const summary = { ...expected };
  if (!validSummary(summary)) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
  let size = 0;
  const hash = createHash('sha256');
  for await (const chunk of frames(open, summary)) {
    size += chunk.length;
    if (size > MAX_TOTAL) throw new Error('FINDER_CANDIDATE_FRAMES_LIMIT');
    hash.update(chunk);
  }
  const sha256 = hash.digest('hex');
  const descriptor = { ...summary, size, sha256 };
  return { descriptor, artifact: { type: 'records', name: 'finder-candidates.bin', size, sha256,
    bytes: async function* () {
      let actual = 0;
      const current = createHash('sha256');
      for await (const chunk of frames(open, summary)) {
        actual += chunk.length;
        if (actual > size) throw new Error('FINDER_CANDIDATE_FRAMES_CHANGED');
        current.update(chunk);
        yield chunk;
      }
      if (actual !== size || current.digest('hex') !== sha256) throw new Error('FINDER_CANDIDATE_FRAMES_CHANGED');
    } } };
}

/** Encode once into a private, bounded spool; caller must dispose it after archive save. */
export async function createSpooledFinderCandidateFrames(openBatches: OpenBatches, expected: Summary | (() => Summary)): Promise<{
  artifact: V1HostedStreamingArtifact; descriptor: FinderCandidateFrameDescriptor;
}> {
  let summary: Summary | undefined = typeof expected === 'function' ? undefined : { ...expected };
  const resolveSummary = () => {
    summary ??= { ...(expected as () => Summary)() };
    if (!validSummary(summary)) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
    return summary;
  };
  if (summary) resolveSummary();
  const directory = await mkdtemp(join(tmpdir(), 'nba-v1-frames-'));
  const path = join(directory, 'frames');
  let active = true;
  const dispose = async () => {
    if (!active) return;
    active = false;
    await rm(directory, { recursive: true, force: true });
  };
  try {
    const handle = await open(path, 'wx', 0o600);
    const digest = createHash('sha256');
    let size = 0;
    try {
      for await (const chunk of frames(openBatches, resolveSummary, true)) {
        size += chunk.length;
        if (size > MAX_TOTAL) throw new Error('FINDER_CANDIDATE_FRAMES_LIMIT');
        digest.update(chunk);
        await handle.writeFile(chunk);
      }
    } finally { await handle.close(); }
    const sha256 = digest.digest('hex');
    const descriptor = { ...resolveSummary(), size, sha256 };
    return { descriptor, artifact: { type: 'records', name: 'finder-candidates.bin', size, sha256, dispose,
      bytes: async function* () {
        if (!active) throw new Error('FINDER_CANDIDATE_SPOOL_CLOSED');
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
        let length = 0;
        const current = createHash('sha256');
        try {
          while (length < size) {
            if (!active) throw new Error('FINDER_CANDIDATE_SPOOL_CLOSED');
            const chunk = Buffer.alloc(Math.min(CHUNK, size - length));
            let offset = 0;
            while (offset < chunk.length) {
              const result = await file.read(chunk, offset, chunk.length - offset, null);
              if (!result.bytesRead) throw new Error('FINDER_CANDIDATE_FRAMES_CHANGED');
              offset += result.bytesRead;
            }
            length += chunk.length;
            current.update(chunk);
            yield chunk;
          }
          const extra = Buffer.alloc(1);
          if (!active || (await file.read(extra, 0, 1, null)).bytesRead || current.digest('hex') !== sha256) {
            throw new Error('FINDER_CANDIDATE_FRAMES_CHANGED');
          }
        } finally { await file.close(); }
      } } };
  } catch (error) {
    await dispose();
    throw error;
  }
}

// Visitor results remain provisional until this function verifies the entire artifact.
export async function visitFinderCandidateFrames(source: AsyncIterable<Uint8Array>, descriptor: FinderCandidateFrameDescriptor,
  visit: (candidate: NBACandidate) => Promise<void> | void): Promise<void> {
  const expected = { ...descriptor };
  if (!validSummary(expected) || !Number.isSafeInteger(expected.size) || expected.size < 1
    || expected.size > MAX_TOTAL || !HASH.test(expected.sha256)) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
  const frameHash = createHash('sha256');
  const candidateHash = createHash('sha256');
  const ids = new Set<string>();
  let size = 0;
  let pending = Buffer.alloc(0);
  let length: number | null = null;
  for await (const chunk of source) {
    if (!(chunk instanceof Uint8Array) || !chunk.length || chunk.length > CHUNK || chunk.length > expected.size - size) {
      throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
    }
    size += chunk.length;
    frameHash.update(chunk);
    pending = Buffer.concat([pending, chunk]);
    while (true) {
      if (length === null) {
        if (pending.length < 4) break;
        length = pending.readUInt32BE(0);
        pending = pending.subarray(4);
        if (length < 1 || length > FINDER_ARCHIVE_LIMITS.bytes) throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
      }
      if (pending.length < length) break;
      const batch = decodeFinderArchive<{ candidates: NBACandidate[] }>(pending.subarray(0, length));
      pending = pending.subarray(length);
      length = null;
      if (!Array.isArray(batch.candidates) || !batch.candidates.length || batch.candidates.length > 8) {
        throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
      }
      for (const candidate of batch.candidates) {
        addCandidate(candidateHash, candidate, ids);
        await visit(candidate);
      }
    }
  }
  if (size !== expected.size || pending.length || length !== null || frameHash.digest('hex') !== expected.sha256
    || ids.size !== expected.count || candidateHash.digest('hex') !== expected.digest) {
    throw new Error('FINDER_CANDIDATE_FRAMES_INVALID');
  }
}
