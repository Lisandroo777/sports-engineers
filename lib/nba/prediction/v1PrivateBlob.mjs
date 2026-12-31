import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { get, put } from '@vercel/blob';

const prefix = 'nba-v1-preview/objects/';
const maxStoredBytes = 32 * 1024 * 1024;
const maxSourceBytes = 64 * 1024 * 1024;
const chunkBytes = 8 * 1024 * 1024;
const compressedPrefix = Buffer.from('NBA-V1-GZIP\0');
const chunkedPrefix = Buffer.from('NBA-V1-CHUNKS\0');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function createNBAV1PrivateBlob({ read = get, write = put } = {}) {
  async function readStored(sha256) {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('NBA_V1_BLOB_HASH_INVALID');
    const result = await read(`${prefix}${sha256}`, { access: 'private', useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) throw new Error('NBA_V1_BLOB_UNAVAILABLE');
    const chunks = [];
    let length = 0;
    for await (const chunk of result.stream) {
      length += chunk.length;
      if (length > maxStoredBytes) throw new Error('NBA_V1_BLOB_TOO_LARGE');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }

  async function load(sha256) {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('NBA_V1_BLOB_HASH_INVALID');
    let stored = await readStored(sha256);
    if (stored.subarray(0, chunkedPrefix.length).equals(chunkedPrefix)) {
      let manifest;
      try {
        manifest = JSON.parse(stored.subarray(chunkedPrefix.length).toString('utf8'));
      } catch {
        if (digest(stored) === sha256) return stored;
        throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
      }
      const valid = manifest && typeof manifest === 'object' && !Array.isArray(manifest)
        && Object.keys(manifest).length === 4 && manifest.version === 1 && manifest.sha256 === sha256
        && Number.isSafeInteger(manifest.size) && manifest.size > maxStoredBytes && manifest.size <= maxSourceBytes
        && Array.isArray(manifest.chunks) && manifest.chunks.length === Math.ceil(manifest.size / chunkBytes)
        && manifest.chunks.every((chunk, index) => chunk && typeof chunk === 'object' && !Array.isArray(chunk)
          && Object.keys(chunk).length === 2 && /^[a-f0-9]{64}$/.test(chunk.sha256)
          && chunk.size === Math.min(chunkBytes, manifest.size - index * chunkBytes));
      if (!valid) {
        if (digest(stored) === sha256) return stored;
        throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
      }
      const parts = [];
      for (const chunk of manifest.chunks) {
        const bytes = await readStored(chunk.sha256);
        if (bytes.length !== chunk.size || digest(bytes) !== chunk.sha256) {
          throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
        }
        parts.push(bytes);
      }
      stored = Buffer.concat(parts, manifest.size);
    }
    if (stored.subarray(0, compressedPrefix.length).equals(compressedPrefix)) {
      try {
        const bytes = gunzipSync(stored.subarray(compressedPrefix.length), { maxOutputLength: maxSourceBytes });
        if (bytes.length <= maxSourceBytes && digest(bytes) === sha256) return bytes;
      } catch {
        if (digest(stored) !== sha256) throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
      }
    }
    if (digest(stored) !== sha256) throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
    return stored;
  }

  async function storeChunk(sha256, bytes) {
    try {
      await write(`${prefix}${sha256}`, bytes, { access: 'private', addRandomSuffix: false, allowOverwrite: false });
    } catch (error) {
      try {
        const existing = await readStored(sha256);
        if (existing.equals(bytes) && digest(existing) === sha256) return;
      } catch {}
      throw error;
    }
    const verified = await readStored(sha256);
    if (!verified.equals(bytes) || digest(verified) !== sha256) throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
  }

  async function save(input) {
    if (!(input instanceof Uint8Array) || input.byteLength > maxSourceBytes) throw new Error('NBA_V1_BLOB_INPUT_INVALID');
    const bytes = Buffer.from(input);
    const sha256 = digest(bytes);
    const compressed = bytes.length > maxStoredBytes
      ? Buffer.concat([compressedPrefix, gzipSync(bytes, { level: 1 })])
      : bytes;
    const stored = compressed.length < bytes.length ? compressed : bytes;
    let root;
    if (stored.length > maxStoredBytes) {
      const chunks = [];
      for (let offset = 0; offset < stored.length; offset += chunkBytes) {
        const part = stored.subarray(offset, Math.min(offset + chunkBytes, stored.length));
        const chunkHash = digest(part);
        await storeChunk(chunkHash, part);
        chunks.push({ sha256: chunkHash, size: part.length });
      }
      root = Buffer.concat([chunkedPrefix, Buffer.from(JSON.stringify({
        version: 1, sha256, size: stored.length, chunks,
      }))]);
    } else {
      root = stored;
    }
    try {
      await write(`${prefix}${sha256}`, root, { access: 'private', addRandomSuffix: false, allowOverwrite: false });
    } catch (error) {
      try {
        const existing = await load(sha256);
        if (!existing.equals(bytes)) throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
        return { sha256, size: bytes.length };
      } catch {
        throw error;
      }
    }
    if (!(await load(sha256)).equals(bytes)) throw new Error('NBA_V1_BLOB_HASH_MISMATCH');
    return { sha256, size: bytes.length };
  }

  return { save, load };
}