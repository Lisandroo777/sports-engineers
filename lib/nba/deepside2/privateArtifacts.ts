import { createHash } from 'node:crypto';
import { get, put } from '@vercel/blob';
import { previewStoragePrefix } from '../../storage/previewNamespace.ts';

export const DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX = 'deepside2/private/artifacts/sha256/';
export const DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES = 8 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const PREVIEW_ARTIFACT_PREFIX = /^deepside2\/previews\/[a-z][a-z0-9-]{7,63}\/private\/artifacts\/sha256\/$/;
const ARTIFACT_INTEGRITY_ERRORS = new Set([
  'DEEPSIDE2_ARTIFACT_HASH_MISMATCH',
  'DEEPSIDE2_ARTIFACT_SIZE_INVALID',
  'DEEPSIDE2_ARTIFACT_SIZE_MISMATCH',
  'DEEPSIDE2_ARTIFACT_STREAM_INVALID',
]);

type StoredBlob = Readonly<{ size: number | null; stream: ReadableStream<Uint8Array> }>;
type ReadStoredBlob = (pathname: string, signal: AbortSignal) => Promise<StoredBlob | null>;
type WriteStoredBlob = (pathname: string, bytes: Uint8Array, signal: AbortSignal) => Promise<void>;

export function deepside2PrivateArtifactPrefix(): string {
  const namespace = previewStoragePrefix();
  if (!namespace) return DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX;
  const id = namespace.slice('preview:'.length, -1);
  return `deepside2/previews/${id}/private/artifacts/sha256/`;
}

function hash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function copyArtifact(value: Uint8Array): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new Error('DEEPSIDE2_ARTIFACT_INPUT_INVALID');
  const length: number = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(Uint8Array.prototype), 'byteLength',
  )!.get!.call(value);
  if (length < 1 || length > DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES) {
    throw new Error('DEEPSIDE2_ARTIFACT_SIZE_INVALID');
  }
  const result = new Uint8Array(length);
  Uint8Array.prototype.set.call(result, value);
  return result;
}

function checkSignal(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason instanceof Error ? signal.reason : new Error('DEEPSIDE2_ARTIFACT_ABORTED');
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

async function readBounded(blob: StoredBlob, signal: AbortSignal): Promise<Uint8Array> {
  if (blob.size !== null && (!Number.isSafeInteger(blob.size)
    || blob.size < 1 || blob.size > DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES)) {
    throw new Error('DEEPSIDE2_ARTIFACT_SIZE_INVALID');
  }
  const reader = blob.stream.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      checkSignal(signal);
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new Error('DEEPSIDE2_ARTIFACT_STREAM_INVALID');
      length += value.byteLength;
      if (length > DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES || blob.size !== null && length > blob.size) {
        throw new Error('DEEPSIDE2_ARTIFACT_SIZE_INVALID');
      }
      chunks.push(new Uint8Array(value));
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* Preserve the original read error. */ }
    throw error;
  } finally {
    reader.releaseLock();
  }
  checkSignal(signal);
  if (length < 1 || blob.size !== null && length !== blob.size) throw new Error('DEEPSIDE2_ARTIFACT_SIZE_MISMATCH');
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createDeepside2PrivateArtifactStore(
  dependencies: Readonly<{ read: ReadStoredBlob; write: WriteStoredBlob; pathnamePrefix?: string }>,
) {
  const pathnamePrefix = dependencies.pathnamePrefix ?? DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX;
  if (pathnamePrefix !== DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX && !PREVIEW_ARTIFACT_PREFIX.test(pathnamePrefix)) {
    throw new Error('DEEPSIDE2_ARTIFACT_PATH_INVALID');
  }

  async function read(sha256: string, signal: AbortSignal): Promise<Uint8Array | null> {
    if (typeof sha256 !== 'string' || !HASH.test(sha256)) throw new Error('DEEPSIDE2_ARTIFACT_HASH_INVALID');
    checkSignal(signal);
    const stored = await dependencies.read(`${pathnamePrefix}${sha256}`, signal);
    if (!stored) return null;
    const bytes = await readBounded(stored, signal);
    if (hash(bytes) !== sha256) throw new Error('DEEPSIDE2_ARTIFACT_HASH_MISMATCH');
    return bytes;
  }

  async function put(bytes: Uint8Array, signal: AbortSignal): Promise<string> {
    const stableBytes = copyArtifact(bytes);
    const sha256 = hash(stableBytes);
    const pathname = `${pathnamePrefix}${sha256}`;
    checkSignal(signal);
    try {
      await dependencies.write(pathname, stableBytes, signal);
    } catch (writeError) {
      let existing: Uint8Array | null;
      try {
        existing = await read(sha256, signal);
      } catch (readError) {
        if (readError instanceof Error && ARTIFACT_INTEGRITY_ERRORS.has(readError.message)) throw readError;
        throw new AggregateError([writeError, readError], 'DEEPSIDE2_ARTIFACT_WRITE_UNRESOLVED');
      }
      if (!existing) throw writeError;
      if (!equalBytes(existing, stableBytes)) throw new Error('DEEPSIDE2_ARTIFACT_HASH_MISMATCH');
      return sha256;
    }

    const persisted = await read(sha256, signal);
    if (!persisted || !equalBytes(persisted, stableBytes)) {
      throw new Error('DEEPSIDE2_ARTIFACT_PERSISTENCE_UNVERIFIED');
    }
    return sha256;
  }

  return { read, put };
}

const readPrivateBlob: ReadStoredBlob = async (pathname, signal) => {
  const result = await get(pathname, { access: 'private', useCache: false, abortSignal: signal });
  if (!result) return null;
  if (result.statusCode !== 200 || !result.stream) throw new Error('DEEPSIDE2_ARTIFACT_BLOB_UNAVAILABLE');
  const contentLength = result.headers.get('content-length');
  const encoding = result.headers.get('content-encoding');
  const size = contentLength === null || encoding && encoding.toLowerCase() !== 'identity'
    ? null : /^\d+$/.test(contentLength) ? Number(contentLength) : NaN;
  return { size, stream: result.stream };
};

const writePrivateBlob: WriteStoredBlob = async (pathname, bytes, signal) => {
  await put(pathname, Buffer.from(bytes), {
    access: 'private',
    addRandomSuffix: false,
    allowOverwrite: false,
    contentType: 'application/octet-stream',
    abortSignal: signal,
    maximumSizeInBytes: DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES,
  });
};

export function createDeepside2PrivateBlobStore() {
  return createDeepside2PrivateArtifactStore({
    read: readPrivateBlob,
    write: writePrivateBlob,
    pathnamePrefix: deepside2PrivateArtifactPrefix(),
  });
}
