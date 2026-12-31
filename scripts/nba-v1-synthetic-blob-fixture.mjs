import { createReadStream } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createNBAV1PrivateStreamingArchive } from '../lib/nba/prediction/v1PrivateArchive.mjs';
import { restoreSyntheticCapture } from './nba-v1-synthetic-blob-integration.mjs';

export function mockArchive(directory, calls = []) {
  return createNBAV1PrivateStreamingArchive({
    async write(key, input, options) {
      calls.push({ operation: 'write', options });
      const parts = [];
      if (input instanceof Uint8Array) parts.push(input);
      else for await (const part of input) parts.push(part);
      await writeFile(path.join(directory, path.basename(key)), Buffer.concat(parts), { flag: 'wx', mode: 0o600 });
    },
    async read(key, options) {
      calls.push({ operation: 'read', options });
      const file = path.join(directory, path.basename(key));
      try { await readFile(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      return { statusCode: 200, stream: createReadStream(file) };
    },
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.send) {
  globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };
  process.once('message', async ({ directory, reference, destination, expected }) => {
    try {
      await restoreSyntheticCapture(mockArchive(directory), reference, destination, expected);
      process.disconnect();
    } catch {
      process.exitCode = 1;
      process.disconnect();
    }
  });
}