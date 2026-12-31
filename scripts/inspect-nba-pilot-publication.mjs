import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const runId = 'fc5b06e0-dc7a-41ce-b824-98891085ea61';
const prefix = 'preview:deepside-nba-research-v1:nba:prediction:v1:';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export function inspectRegistry(fields, publication) {
  if (!Array.isArray(fields) || fields.length % 2 !== 0 || fields.some(value => typeof value !== 'string')) {
    throw new Error('REGISTRY_RESPONSE_INVALID');
  }
  const registry = Object.fromEntries(Array.from({ length: fields.length / 2 }, (_, index) => fields.slice(index * 2, index * 2 + 2)));
  const manifestHash = registry.manifest ?? null;
  if (manifestHash !== null && !/^[a-f0-9]{64}$/.test(manifestHash)) throw new Error('REGISTRY_RESPONSE_INVALID');
  let binding = null;
  if (publication !== null) {
    if (typeof publication !== 'string') throw new Error('PUBLICATION_RESPONSE_INVALID');
    binding = JSON.parse(publication);
    if (binding.runId !== runId || binding.manifestHash !== manifestHash) throw new Error('PUBLICATION_RESPONSE_INVALID');
  }
  return { manifestHash, headPresent: Boolean(registry.head), publicationPresent: binding !== null,
    publicationDeadline: binding?.deadlineMs ? new Date(binding.deadlineMs).toISOString() : null };
}

export function verifyFinder(bytes, entry) {
  if (bytes.length !== entry.size || hash(bytes) !== entry.sha256) throw new Error('FINDER_INTEGRITY_INVALID');
  const document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (document.classification !== 'RESEARCH_ONLY' || document.validation !== 'UNVALIDATED'
    || !Array.isArray(document.result?.nbaCandidates)) throw new Error('FINDER_CONTENT_INVALID');
  return { classification: document.classification, validation: document.validation,
    capturedAt: document.capturedAt ?? null, analyzedAt: document.result.analyzedAt ?? null,
    candidateCount: document.result.nbaCandidates.length };
}

async function main() {
  const credentials = resolvePreviewLedgerCredentials(process.env, '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b');
  if (!credentials.ready || !process.env.BLOB_READ_WRITE_TOKEN || /^\[(SENSITIVE|REDACTED)\]$/i.test(process.env.BLOB_READ_WRITE_TOKEN)) {
    throw new Error('READ_ONLY_CREDENTIALS_UNAVAILABLE');
  }
  async function redis(command, key) {
    const response = await fetch(new URL(credentials.url).origin, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify([command, key]) });
    if (!response.ok) throw new Error('REDIS_READ_FAILED');
    const data = await response.json();
    if (data.error || !Object.hasOwn(data, 'result')) throw new Error('REDIS_READ_FAILED');
    return data.result;
  }
  const registry = inspectRegistry(await redis('HGETALL', `${prefix}hosted-registry:run:${runId}`),
    await redis('GET', `${prefix}durable-publication:run:${runId}`));
  const summary = { status: 'READ_ONLY_INSPECTION_COMPLETE', runId, registry, artifactNames: [], finder: null,
    paidRequestsMadeByInspector: 0 };
  if (registry.manifestHash) {
    const { createNBAV1PrivateStreamingArchive } = await import('../lib/nba/prediction/v1PrivateArchive.mjs');
    const archive = createNBAV1PrivateStreamingArchive();
    const manifest = await archive.loadManifest(registry.manifestHash);
    if (hash(Buffer.from(JSON.stringify(manifest))) !== registry.manifestHash) throw new Error('MANIFEST_INTEGRITY_INVALID');
    summary.artifactNames = manifest.artifacts.map(entry => entry.name);
    const entry = manifest.artifacts.find(item => item.name === 'finder.json' && item.type === 'records');
    if (entry) {
      if (entry.size > 32 * 1024 * 1024) throw new Error('FINDER_SIZE_INVALID');
      const chunks = [];
      let total = 0;
      for await (const part of archive.readArtifactUnverifiedUntilComplete(manifest, entry.name)) {
        total += part.length;
        if (total > entry.size) throw new Error('FINDER_SIZE_INVALID');
        chunks.push(Buffer.from(part));
      }
      const bytes = Buffer.concat(chunks);
      summary.finder = verifyFinder(bytes, entry);
      const privateFinderPath = `/private/tmp/deepside-nba-pilot-${runId}-finder.json`;
      try { writeFileSync(privateFinderPath, bytes, { flag: 'wx', mode: 0o600 }); }
      catch (error) { if (error?.code !== 'EEXIST') throw error; summary.finder.existingFilePreserved = true; }
      summary.finder.privateFinderPath = privateFinderPath;
      summary.finder.sha256 = entry.sha256;
    }
  }
  console.log(JSON.stringify(summary));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : 'READ_ONLY_INSPECTION_FAILED';
    console.error(JSON.stringify({ status: 'BLOCKED', code, paidRequestsMadeByInspector: 0 }));
    process.exitCode = 1;
  });
}