import { createHash } from 'node:crypto';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export const FINDER_ARCHIVE_LIMITS = Object.freeze({ bytes: 32 * 1024 * 1024,
  expandedBytes: 64 * 1024 * 1024, expandedNodes: 2_000_000,
  nodes: 1_000_000, references: 100_000, depth: 96, entries: 50_000 });
const FORMAT = 'finder-shared-json-v1';
const REF = '$finderRef';
const LITERAL = '$finderLiteral';
function fail(): never { throw new Error('FINDER_ARCHIVE_INVALID'); }
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const canonical = (value: Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') return `{${Object.keys(value).sort()
    .map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
};
const object = (value: Json): value is { [key: string]: Json } => value !== null && typeof value === 'object' && !Array.isArray(value);

export function encodeFinderArchive(document: object): Buffer {
  const input = JSON.stringify(document);
  if (Buffer.byteLength(input) > FINDER_ARCHIVE_LIMITS.expandedBytes) throw new Error('FINDER_ARCHIVE_INVALID:EXPANDED_BYTES');
  const normalized: Json = JSON.parse(input);
  const counts = new Map<string, number>();
  const identities = new WeakMap<object, string>();
  let nodes = 0;
  // Use a bounded structural fingerprint for large children. Raw NUL cannot
  // occur in JSON.stringify output, so the tagged SHA-256 token cannot be
  // confused with literal JSON. Archive reference IDs remain hashes of the
  // actual canonical encoded entries; these fingerprints only group equals.
  function inspect(value: Json, depth: number): { text: string; bytes: number } {
    if (++nodes > FINDER_ARCHIVE_LIMITS.expandedNodes) throw new Error('FINDER_ARCHIVE_INVALID:EXPANDED_NODES');
    if (depth > FINDER_ARCHIVE_LIMITS.depth) throw new Error('FINDER_ARCHIVE_INVALID:DEPTH');
    if (value === null || typeof value !== 'object') {
      const text = JSON.stringify(value);
      return { text, bytes: Buffer.byteLength(text) };
    }
    let text: string;
    let bytes = 2;
    if (Array.isArray(value)) {
      const children = value.map(child => inspect(child, depth + 1));
      bytes += children.reduce((total, child) => total + child.bytes, 0) + Math.max(0, children.length - 1);
      text = `[${children.map(child => child.text).join(',')}]`;
    } else {
      const children = new Map(Object.keys(value).map(key => [key, inspect(value[key], depth + 1)]));
      const keys = Object.keys(value).sort();
      text = `{${keys.map(key => {
        const keyText = JSON.stringify(key);
        const child = children.get(key)!;
        bytes += Buffer.byteLength(keyText) + 1 + child.bytes;
        return `${keyText}:${child.text}`;
      }).join(',')}}`;
      bytes += Math.max(0, keys.length - 1);
    }
    if (bytes >= 256) {
      const id = hash(text);
      identities.set(value, id);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      return { text: `\0${id}\0`, bytes };
    }
    return { text, bytes };
  }
  inspect(normalized, 0);
  const shared: Record<string, Json> = Object.create(null);
  const encodedIds = new Map<string, string>();
  function encode(value: Json, allowRef = true): Json {
    if (value === null || typeof value !== 'object') return value;
    const identity = identities.get(value);
    if (allowRef && identity && counts.get(identity)! > 1) {
      let id = encodedIds.get(identity);
      if (!id) {
        const entry = encode(value, false);
        id = hash(canonical(entry));
        shared[id] = entry;
        encodedIds.set(identity, id);
        if (Object.keys(shared).length > FINDER_ARCHIVE_LIMITS.entries) fail();
      }
      return { [REF]: id };
    }
    if (Array.isArray(value)) return value.map(child => encode(child));
    const entries = Object.keys(value).map(key => [key, encode(value[key])] as Json[]);
    if (Object.hasOwn(value, REF) || Object.hasOwn(value, LITERAL)) return { [LITERAL]: entries };
    return Object.fromEntries(entries as [string, Json][]);
  }
  const root = encode(normalized);
  const uses = new Map<string, number>();
  function count(value: Json) {
    if (value === null || typeof value !== 'object') return;
    if (object(value) && typeof value[REF] === 'string') {
      uses.set(value[REF], (uses.get(value[REF]) ?? 0) + 1);
    } else for (const child of Object.values(value)) count(child);
  }
  count(root);
  for (const entry of Object.values(shared)) count(entry);
  const pruned: Record<string, Json> = Object.create(null);
  const remapped = new Map<string, string>();
  function prune(value: Json): Json {
    if (value === null || typeof value !== 'object') return value;
    if (object(value) && typeof value[REF] === 'string') {
      const oldId = value[REF];
      if (uses.get(oldId) === 1) return prune(shared[oldId]);
      let id = remapped.get(oldId);
      if (!id) {
        const entry = prune(shared[oldId]);
        id = hash(canonical(entry));
        pruned[id] = entry;
        remapped.set(oldId, id);
      }
      return { [REF]: id };
    }
    return Array.isArray(value) ? value.map(prune) : Object.fromEntries(Object.entries(value).map(([key, child]) => [key, prune(child)]));
  }
  const compactRoot = prune(root);
  const bytes = Buffer.from(JSON.stringify({ archiveEncoding: FORMAT, document: compactRoot, shared: pruned }));
  if (bytes.length > FINDER_ARCHIVE_LIMITS.bytes) fail();
  return bytes;
}

export function decodeFinderArchive<Document extends object = Record<string, unknown>>(input: Uint8Array | object): Document {
  const bytes = input instanceof Uint8Array ? input : Buffer.from(JSON.stringify(input));
  if (bytes.byteLength < 1 || bytes.byteLength > FINDER_ARCHIVE_LIMITS.bytes) fail();
  let parsed: Json;
  try { parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return fail(); }
  let structuralNodes = 0;
  function bound(value: Json, depth: number) {
    if (++structuralNodes > FINDER_ARCHIVE_LIMITS.nodes || depth > FINDER_ARCHIVE_LIMITS.depth
      || (typeof value === 'number' && !Number.isFinite(value))) fail();
    if (value !== null && typeof value === 'object') for (const child of Object.values(value)) bound(child, depth + 1);
  }
  bound(parsed, 0);
  if (!object(parsed)) fail();
  const compact = Object.hasOwn(parsed, 'archiveEncoding');
  if (compact && (parsed.archiveEncoding !== FORMAT || Object.keys(parsed).sort().join(',') !== 'archiveEncoding,document,shared'
    || !object(parsed.shared))) fail();
  const shared = compact ? parsed.shared as Record<string, Json> : {};
  if (Object.keys(shared).length > FINDER_ARCHIVE_LIMITS.entries) fail();
  let nodes = 0;
  let references = 0;
  const active = new Set<string>();
  const cache = new Map<string, { value: Json; size: number; height: number; count: number }>();
  const used = new Set<string>();
  function expand(value: Json, depth: number): { value: Json; size: number; height: number; count: number } {
    if (++nodes > FINDER_ARCHIVE_LIMITS.nodes || depth > FINDER_ARCHIVE_LIMITS.depth) fail();
    if (compact && object(value) && Object.hasOwn(value, REF)) {
      const id = value[REF];
      if (++references > FINDER_ARCHIVE_LIMITS.references || Object.keys(value).length !== 1 || typeof id !== 'string'
        || !/^[a-f0-9]{64}$/.test(id) || !Object.hasOwn(shared, id) || active.has(id)) fail();
      used.add(id);
      let result = cache.get(id);
      if (!result) {
        active.add(id);
        if (hash(canonical(shared[id])) !== id) fail();
        result = expand(shared[id], depth + 1);
        active.delete(id);
        cache.set(id, result);
      }
      if (depth + result.height + 1 > FINDER_ARCHIVE_LIMITS.depth) fail();
      return { ...result, height: result.height + 1 };
    }
    if (value === null || typeof value !== 'object') return { value, size: Buffer.byteLength(JSON.stringify(value)), height: 0, count: 1 };
    let entries: [string, Json][] | null = null;
    if (compact && object(value) && Object.hasOwn(value, LITERAL)) {
      if (Object.keys(value).length !== 1 || !Array.isArray(value[LITERAL])) fail();
      const seen = new Set<string>();
      entries = value[LITERAL].map(pair => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string' || seen.has(pair[0])) fail();
        seen.add(pair[0]);
        return [pair[0], pair[1]];
      });
    } else if (object(value)) entries = Object.entries(value);
    const output: Json = entries ? {} : [];
    let size = 2;
    let height = 0;
    let count = 1;
    const children = entries ?? (value as Json[]).map((child, index) => [String(index), child] as [string, Json]);
    for (const [key, child] of children) {
      const expanded = expand(child, depth + 1);
      size += expanded.size + (entries ? Buffer.byteLength(JSON.stringify(key)) + 1 : 0) + 1;
      height = Math.max(height, expanded.height + 1);
      count += expanded.count;
      if (size > FINDER_ARCHIVE_LIMITS.expandedBytes || count > FINDER_ARCHIVE_LIMITS.expandedNodes) fail();
      if (entries) Object.defineProperty(output, key, { value: expanded.value, enumerable: true, writable: true, configurable: true });
      else (output as Json[]).push(expanded.value);
    }
    return { value: output, size, height, count };
  }
  const result = expand(compact ? parsed.document : parsed, 0).value;
  if (!object(result) || used.size !== Object.keys(shared).length) fail();
  return result as Document;
}