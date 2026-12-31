import { createHash } from 'node:crypto';

for (const key of Object.keys(process.env)) {
  if (!['BLOB_READ_WRITE_TOKEN', 'PATH', 'HOME', 'NBA_BLOB_PROBE_MODE', 'NBA_BLOB_PROBE_SHA256'].includes(key)) delete process.env[key];
}
const { createNBAV1PrivateStreamingArchive } = await import('../lib/nba/prediction/v1PrivateArchive.mjs');
const artifacts = ['plan', 'receipts', 'sources', 'records', 'outcome', 'report'].map(type => ({
  type, name: `${type}.json`, bytes: Buffer.from(JSON.stringify({ fixture: 'synthetic-stream-v1', type })),
}));
const store = createNBAV1PrivateStreamingArchive();
let sha256 = process.env.NBA_BLOB_PROBE_SHA256;
if (process.env.NBA_BLOB_PROBE_MODE === 'write') sha256 = (await store.save(artifacts.map(artifact => ({
  type: artifact.type, name: artifact.name, size: artifact.bytes.length,
  sha256: createHash('sha256').update(artifact.bytes).digest('hex'),
  bytes: (async function* () { yield artifact.bytes; })(),
})))).sha256;
else if (process.env.NBA_BLOB_PROBE_MODE !== 'read') throw new Error('NBA_BLOB_PROBE_MODE_REQUIRED');
const manifest = await store.loadManifest(sha256);
if (manifest.artifacts.length !== artifacts.length) throw new Error('NBA_BLOB_PROBE_MISMATCH');
for (const artifact of artifacts) {
  const chunks = [];
  for await (const chunk of store.readArtifactUnverifiedUntilComplete(manifest, artifact.name)) chunks.push(chunk);
  if (!Buffer.concat(chunks).equals(artifact.bytes)) throw new Error('NBA_BLOB_PROBE_MISMATCH');
}
const response = await fetch(`https://jq6ofpuxthrkoxx0.private.blob.vercel-storage.com/nba-v1-preview/objects/${sha256}`);
if (response.ok) throw new Error('NBA_BLOB_PROBE_PUBLIC');
console.log(JSON.stringify({ mode: process.env.NBA_BLOB_PROBE_MODE, authenticatedRead: true,
  anonymousStatus: response.status, anonymousDenied: true, artifacts: manifest.artifacts.length, sha256 }));