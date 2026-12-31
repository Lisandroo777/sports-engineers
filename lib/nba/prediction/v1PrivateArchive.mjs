import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { get, put } from '@vercel/blob';
import { createNBAV1PrivateBlob } from './v1PrivateBlob.mjs';

const chunkBytes = 4 * 1024 * 1024;
const maxTotalBytes = 64 * 1024 * 1024;
const maxStreamingTotalBytes = 1024 * 1024 * 1024;
const maxManifestBytes = 128 * 1024;
const maxArtifacts = 64;
const objectPrefix = 'nba-v1-preview/objects/';
const types = new Set(['records', 'sources', 'receipts', 'plan', 'outcome', 'report']);
const hashPattern = /^[a-f0-9]{64}(?![\s\S])/;
const namePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\s\S])/;
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const invalid = () => { throw new Error('NBA_V1_ARCHIVE_INVALID'); };

function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validateManifest(manifest, maxBytes = maxTotalBytes) {
  if (!exactKeys(manifest, ['version', 'artifacts']) || manifest.version !== 1
    || !Array.isArray(manifest.artifacts) || manifest.artifacts.length < 1
    || manifest.artifacts.length > maxArtifacts) invalid();
  const names = new Set();
  let total = 0;
  for (const artifact of manifest.artifacts) {
    if (!exactKeys(artifact, ['type', 'name', 'size', 'sha256', 'chunks'])
      || !types.has(artifact.type) || typeof artifact.name !== 'string' || !namePattern.test(artifact.name)
      || names.has(artifact.name) || !Number.isSafeInteger(artifact.size) || artifact.size < 0
      || typeof artifact.sha256 !== 'string' || !hashPattern.test(artifact.sha256)
      || !Array.isArray(artifact.chunks) || artifact.chunks.length !== Math.ceil(artifact.size / chunkBytes)) invalid();
    names.add(artifact.name);
    total += artifact.size;
    if (total > maxBytes) invalid();
    for (let index = 0; index < artifact.chunks.length; index += 1) {
      const chunk = artifact.chunks[index];
      const expectedSize = Math.min(chunkBytes, artifact.size - index * chunkBytes);
      if (!exactKeys(chunk, ['sha256', 'size']) || typeof chunk.sha256 !== 'string'
        || !hashPattern.test(chunk.sha256) || chunk.size !== expectedSize) invalid();
    }
  }
}

function verifyBytes(bytes, sha256, size) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== size || digest(bytes) !== sha256) {
    throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
  }
}

export function createNBAV1PrivateArchive({ blob = createNBAV1PrivateBlob() } = {}) {
  async function save(artifacts) {
    if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > maxArtifacts) invalid();
    const names = new Set();
    let total = 0;
    for (const artifact of artifacts) {
      if (!exactKeys(artifact, ['type', 'name', 'bytes']) || !types.has(artifact.type)
        || typeof artifact.name !== 'string' || !namePattern.test(artifact.name) || names.has(artifact.name)
        || !(artifact.bytes instanceof Uint8Array)) invalid();
      names.add(artifact.name);
      total += artifact.bytes.byteLength;
      if (total > maxTotalBytes) invalid();
    }
    const inputs = artifacts.map(artifact => ({ ...artifact, bytes: Buffer.from(artifact.bytes) }));
    const entries = [];
    for (const artifact of inputs) {
      const chunks = [];
      for (let offset = 0; offset < artifact.bytes.length; offset += chunkBytes) {
        const bytes = artifact.bytes.subarray(offset, offset + chunkBytes);
        const sha256 = digest(bytes);
        const result = await blob.save(bytes);
        if (result?.sha256 !== sha256 || result?.size !== bytes.length) throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
        verifyBytes(await blob.load(sha256), sha256, bytes.length);
        chunks.push({ sha256, size: bytes.length });
      }
      entries.push({ type: artifact.type, name: artifact.name, size: artifact.bytes.length, sha256: digest(artifact.bytes), chunks });
    }
    const manifest = { version: 1, artifacts: entries };
    validateManifest(manifest);
    const bytes = Buffer.from(JSON.stringify(manifest));
    if (bytes.length > maxManifestBytes) invalid();
    const sha256 = digest(bytes);
    const result = await blob.save(bytes);
    if (result?.sha256 !== sha256 || result?.size !== bytes.length) throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
    verifyBytes(await blob.load(sha256), sha256, bytes.length);
    return { sha256, size: bytes.length };
  }

  async function load(sha256) {
    if (typeof sha256 !== 'string' || !hashPattern.test(sha256)) invalid();
    const bytes = await blob.load(sha256);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxManifestBytes) invalid();
    verifyBytes(bytes, sha256, bytes.byteLength);
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      invalid();
    }
    validateManifest(manifest);
    const artifacts = [];
    for (const entry of manifest.artifacts) {
      const output = Buffer.alloc(entry.size);
      let offset = 0;
      for (const chunk of entry.chunks) {
        const data = await blob.load(chunk.sha256);
        verifyBytes(data, chunk.sha256, chunk.size);
        output.set(data, offset);
        offset += chunk.size;
      }
      verifyBytes(output, entry.sha256, entry.size);
      artifacts.push({ type: entry.type, name: entry.name, bytes: output });
    }
    return artifacts;
  }

  return { save, load };
}

/**
 * Streaming inputs have type, name, size, sha256 and bytes (an async iterable
 * of nonempty Uint8Arrays no larger than 4 MiB). One chunk is spooled to disk.
 */
export function createNBAV1PrivateStreamingArchive({ read = get, write = put } = {}) {
  async function* readObject(sha256, size) {
    const result = await read(`${objectPrefix}${sha256}`, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) throw new Error('NBA_V1_BLOB_UNAVAILABLE');
    const hash = createHash('sha256');
    let length = 0;
    for await (const bytes of result.stream) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > chunkBytes
        || bytes.byteLength > size - length) throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
      length += bytes.byteLength;
      hash.update(bytes);
      yield bytes;
    }
    if (length !== size || hash.digest('hex') !== sha256) throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
  }

  async function verifyObject(sha256, size) {
    for await (const unused of readObject(sha256, size)) void unused;
  }

  async function storeObject(sha256, size, body) {
    const input = body();
    const closed = typeof input.destroy === 'function' ? finished(input, { cleanup: true }).catch(() => {}) : null;
    try {
      await write(`${objectPrefix}${sha256}`, input, { access: 'private', addRandomSuffix: false, allowOverwrite: false });
    } catch (error) {
      try {
        await verifyObject(sha256, size);
        return;
      } catch {
        throw error;
      }
    } finally {
      if (closed) {
        input.destroy();
        await closed;
      }
    }
    await verifyObject(sha256, size);
  }

  async function save(artifacts, onManifest) {
    if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > maxArtifacts) invalid();
    const names = new Set();
    const inputs = [];
    let total = 0;
    for (const artifact of artifacts) {
      if (!exactKeys(artifact, ['type', 'name', 'size', 'sha256', 'bytes']) || !types.has(artifact.type)
        || typeof artifact.name !== 'string' || !namePattern.test(artifact.name) || names.has(artifact.name)
        || !Number.isSafeInteger(artifact.size) || artifact.size < 0
        || typeof artifact.sha256 !== 'string' || !hashPattern.test(artifact.sha256)
        || artifact.bytes == null || typeof artifact.bytes[Symbol.asyncIterator] !== 'function') invalid();
      names.add(artifact.name);
      total += artifact.size;
      if (total > maxStreamingTotalBytes) invalid();
      inputs.push({ ...artifact });
    }

    const directory = await mkdtemp(join(tmpdir(), 'nba-v1-archive-'));
    const path = join(directory, 'chunk');
    try {
      const entries = [];
      for (const artifact of inputs) {
        const chunks = [];
        const fileHash = createHash('sha256');
        let chunkHash = createHash('sha256');
        let chunkSize = 0;
        let length = 0;
        let file;
        try {
          for await (const bytes of artifact.bytes) {
            if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > chunkBytes
              || bytes.byteLength > artifact.size - length) invalid();
            length += bytes.byteLength;
            let offset = 0;
            while (offset < bytes.byteLength) {
              if (!file) file = await open(path, 'w');
              const part = bytes.subarray(offset, offset + Math.min(chunkBytes - chunkSize, bytes.byteLength - offset));
              await file.writeFile(part);
              fileHash.update(part);
              chunkHash.update(part);
              chunkSize += part.byteLength;
              offset += part.byteLength;
              if (chunkSize === chunkBytes) {
                await file.close();
                file = undefined;
                const sha256 = chunkHash.digest('hex');
                await storeObject(sha256, chunkSize, () => createReadStream(path, { highWaterMark: 64 * 1024 }));
                chunks.push({ sha256, size: chunkSize });
                chunkHash = createHash('sha256');
                chunkSize = 0;
              }
            }
          }
          if (length !== artifact.size || fileHash.digest('hex') !== artifact.sha256) {
            throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
          }
          if (file) {
            await file.close();
            file = undefined;
            const sha256 = chunkHash.digest('hex');
            await storeObject(sha256, chunkSize, () => createReadStream(path, { highWaterMark: 64 * 1024 }));
            chunks.push({ sha256, size: chunkSize });
          }
        } finally {
          if (file) await file.close();
        }
        entries.push({ type: artifact.type, name: artifact.name, size: length, sha256: artifact.sha256, chunks });
      }
      const manifest = { version: 1, artifacts: entries };
      validateManifest(manifest, maxStreamingTotalBytes);
      const bytes = Buffer.from(JSON.stringify(manifest));
      if (bytes.length > maxManifestBytes) invalid();
      const sha256 = digest(bytes);
      if (onManifest) await onManifest(Uint8Array.from(bytes), sha256);
      await storeObject(sha256, bytes.length, () => bytes);
      return { sha256, size: bytes.length };
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  async function loadManifest(sha256) {
    if (typeof sha256 !== 'string' || !hashPattern.test(sha256)) invalid();
    const result = await read(`${objectPrefix}${sha256}`, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) throw new Error('NBA_V1_BLOB_UNAVAILABLE');
    const buffer = Buffer.alloc(maxManifestBytes);
    let length = 0;
    for await (const part of result.stream) {
      if (!(part instanceof Uint8Array) || part.byteLength === 0 || part.byteLength > maxManifestBytes - length) invalid();
      buffer.set(part, length);
      length += part.byteLength;
    }
    const bytes = buffer.subarray(0, length);
    verifyBytes(bytes, sha256, length);
    let manifest;
    try {
      manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      invalid();
    }
    validateManifest(manifest, maxStreamingTotalBytes);
    return manifest;
  }

  /** Do not publish yielded bytes until the iterator completes successfully. */
  async function* readArtifactUnverifiedUntilComplete(manifest, name) {
    validateManifest(manifest, maxStreamingTotalBytes);
    const entry = manifest.artifacts.find(artifact => artifact.name === name);
    if (!entry) invalid();
    const expectedHash = entry.sha256;
    const chunks = entry.chunks.map(chunk => ({ ...chunk }));
    const hash = createHash('sha256');
    for (const chunk of chunks) {
      for await (const bytes of readObject(chunk.sha256, chunk.size)) {
        hash.update(bytes);
        yield bytes;
      }
    }
    if (hash.digest('hex') !== expectedHash) throw new Error('NBA_V1_ARCHIVE_INTEGRITY');
  }

  async function restoreManifest(input) {
    if (!(input instanceof Uint8Array) || input.byteLength < 1 || input.byteLength > maxManifestBytes) invalid();
    const bytes = Buffer.from(input);
    let manifest;
    try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { invalid(); }
    validateManifest(manifest, maxStreamingTotalBytes);
    if (!Buffer.from(JSON.stringify(manifest)).equals(bytes)) invalid();
    const sha256 = digest(bytes);
    await storeObject(sha256, bytes.length, () => bytes);
    return { sha256, size: bytes.length };
  }

  return { save, loadManifest, readArtifactUnverifiedUntilComplete, restoreManifest };
}