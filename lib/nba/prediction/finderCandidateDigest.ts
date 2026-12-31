import type { Hash } from 'node:crypto';
import { types } from 'node:util';
import type { NBACandidate } from '../../finder/nbaEngine';
import { FINDER_ARCHIVE_LIMITS } from './finderArchiveCodec';

/**
 * Update a SHA-256 candidate stream with UTF-8 byte length, colon, and
 * canonical JSON. Object keys are sorted by JavaScript UTF-16 order at every
 * level; array order and JSON values are preserved. The caller owns the hash.
 *
 * Only losslessly JSON-representable data is accepted: non-finite numbers,
 * undefined, sparse arrays, accessors, symbols, custom objects and cycles
 * fail closed rather than changing evidence during archive serialization.
 */
export function updateFinderCandidateDigest(hash: Hash, candidate: NBACandidate): void {
  updateFinderCandidateDigests([hash], candidate);
}

/** Hash the same validated canonical candidate into several independent streams. */
export function updateFinderCandidateDigests(hashes: readonly Hash[], candidate: NBACandidate): void {
  updateFinderCandidateBatchDigests([{ hashes, candidate }]);
}

export function updateFinderCandidateBatchDigests(entries: readonly { hashes: readonly Hash[]; candidate: NBACandidate }[]): void {
  if (!entries.length || entries.some(entry => !entry.hashes.length)) throw new Error('FINDER_CANDIDATE_DIGEST_INVALID');
  const active = new Set<object>();
  const cache = new WeakMap<object, { text: string; bytes: number; nodes: number; height: number }>();
  let cachedBytes = 0;
  let cachedEntries = 0;
  let nodes = 0;
  const fail = (): never => { throw new Error('FINDER_CANDIDATE_DIGEST_INVALID'); };
  function canonical(value: unknown, depth: number): { text: string; bytes: number; nodes: number; height: number } {
    if (++nodes > FINDER_ARCHIVE_LIMITS.expandedNodes || depth > FINDER_ARCHIVE_LIMITS.depth) return fail();
    const startNodes = nodes;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') {
      if (typeof value === 'string' && Buffer.byteLength(value) > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
      const json = JSON.stringify(value);
      const bytes = Buffer.byteLength(json);
      if (bytes > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
      return { text: json, bytes, nodes: 1, height: 0 };
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value) || Object.is(value, -0)) return fail();
      const text = JSON.stringify(value);
      return { text, bytes: Buffer.byteLength(text), nodes: 1, height: 0 };
    }
    if (typeof value !== 'object' || types.isProxy(value) || active.has(value)) return fail();
    const cached = cache.get(value);
    if (cached) {
      nodes += cached.nodes - 1;
      if (nodes > FINDER_ARCHIVE_LIMITS.expandedNodes || depth + cached.height > FINDER_ARCHIVE_LIMITS.depth) return fail();
      return cached;
    }
    active.add(value);
    let result: string;
    let bytes = 2;
    let height = 0;
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype || Object.getOwnPropertySymbols(value).length
        || Object.getOwnPropertyNames(value).length !== value.length + 1) return fail();
      const entries: string[] = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return fail();
        const entry = canonical(descriptor.value, depth + 1);
        height = Math.max(height, entry.height + 1);
        bytes += entry.bytes + (index ? 1 : 0);
        if (bytes > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
        entries.push(entry.text);
      }
      result = `[${entries.join(',')}]`;
    } else {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null || Object.getOwnPropertySymbols(value).length) return fail();
      const keys = Object.getOwnPropertyNames(value).sort();
      const entries: string[] = [];
      for (const key of keys) {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return fail();
        if (Buffer.byteLength(key) > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
        const keyText = JSON.stringify(key);
        const child = canonical(descriptor.value, depth + 1);
        height = Math.max(height, child.height + 1);
        const entry = `${keyText}:${child.text}`;
        bytes += Buffer.byteLength(keyText) + 1 + child.bytes + (entries.length ? 1 : 0);
        if (bytes > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
        entries.push(entry);
      }
      result = `{${entries.join(',')}}`;
    }
    active.delete(value);
    const entry = { text: result, bytes, nodes: nodes - startNodes + 1, height };
    // Keep memoization local to this synchronous call and explicitly bounded.
    // Proxies are rejected before any traps, so validated objects cannot mutate
    // during the walk. Repeated occurrences still count toward all limits.
    if (bytes >= 256 && cachedEntries < 4096 && cachedBytes + bytes <= 8 * 1024 * 1024) {
      cache.set(value, entry);
      cachedBytes += bytes;
      cachedEntries++;
    }
    return entry;
  }
  for (const { hashes, candidate } of entries) {
    nodes = 0;
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return fail();
    const json = canonical(candidate, 0);
    const length = json.bytes;
    if (length > FINDER_ARCHIVE_LIMITS.expandedBytes) return fail();
    for (const hash of hashes) hash.update(`${length}:`).update(json.text);
  }
}
