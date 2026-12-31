import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { V1HostedArtifact } from './v1HostedCoordinator';
import type { V1CaptureResult, V1PublicationFreshnessFailure, V1PublicationResult } from './v1HostedCoordinator';
import type { V1HostedRegistry } from './v1HostedRegistry';
import type { V1CaptureCheckpoint } from './v1CaptureCheckpoint';
import type { V1RunLeaseOwnership } from './v1RunLease';

type V1StreamingCaptureResult = V1CaptureResult | { status: 'IN_PROGRESS'; stage: 'FINDER' };

export type V1HostedStreamingArtifact = {
  type: V1HostedArtifact['type'];
  name: string;
  size: number;
  sha256: string;
  bytes: () => AsyncIterable<Uint8Array>;
  /** Optional owner cleanup for temporary generated artifacts, after archive save. */
  dispose?: () => Promise<void>;
};

const TYPES = new Set(['records', 'sources', 'receipts', 'plan', 'outcome', 'report']);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\s\S])/;
const HASH = /^[a-f0-9]{64}(?![\s\S])/;
const MAX_TOTAL = 1024 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;
const MAX_MANIFEST = 128 * 1024;
const MAX_FINALIZATION_REPLACEMENTS = 3;
const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?![\s\S])/;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function receiptFreshnessFailure(error: unknown): V1PublicationFreshnessFailure | undefined {
  if (!(error instanceof Error)) return undefined;
  switch (error.message) {
    case 'V1_RECEIPT_NO_FRESH_PROPS':
    case 'V1_RECEIPT_NO_FRESH_GAME_QUOTES':
    case 'V1_RECEIPT_EXPIRED':
    case 'V1_RECEIPT_QUOTES_EXPIRED':
    case 'V1_RECEIPT_GAME_QUOTES_EXPIRED':
    case 'NBA_PREPARED_CAPTURE_REQUIRED':
    case 'NBA_PREPARED_SNAPSHOT_INVALID':
    case 'EVIDENCE_STALE':
    case 'V1_PUBLICATION_EVIDENCE_EXPIRED':
    case 'V1_PUBLICATION_GAME_UNAVAILABLE':
      return error.message;
    default:
      return undefined;
  }
}

type ManifestEntry = Omit<V1HostedStreamingArtifact, 'bytes'> & { chunks: { sha256: string; size: number }[] };
type Manifest = { version: 1; artifacts: ManifestEntry[] };

export interface V1HostedStreamingArchive {
  save(artifacts: Array<Omit<V1HostedStreamingArtifact, 'bytes'> & { bytes: AsyncIterable<Uint8Array> }>, onManifest?: (bytes: Uint8Array, sha256: string) => Promise<void>): Promise<{ sha256: string; size: number }>;
  restoreManifest?(bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  loadManifest(sha256: string): Promise<Manifest>;
  readArtifactUnverifiedUntilComplete(manifest: Manifest, name: string): AsyncIterable<Uint8Array>;
}

type MeasuredStage = 'REGISTRY_PREFLIGHT' | 'ARCHIVE' | 'ARCHIVE_READBACK' | 'FINALIZE' | 'REGISTER' | 'REGISTRY_READBACK'
  | 'COMPLETED_REGISTER' | 'COMPLETED_READBACK';

export type V1HostedStreamingDependencies<Evidence, Capture, Finder> = {
  measure?: <Result>(runId: string, stage: MeasuredStage, operation: () => Promise<Result>) => Promise<Result>;
  onError?: (stage: string, error: unknown, runId: string) => void | Promise<void>;
  registry: V1HostedRegistry;
  checkpoint: V1CaptureCheckpoint;
  completedCheckpoint: V1CaptureCheckpoint;
  archive: V1HostedStreamingArchive;
  capture: (evidence: Evidence, lease?: V1RunLeaseOwnership) => Promise<{ value: Capture; artifacts: V1HostedStreamingArtifact[] }>;
  reconstructCapture?: (runId: string, artifacts: V1HostedStreamingArtifact[], lease?: V1RunLeaseOwnership) => Promise<{ evidence: Evidence; capture: Capture }>;
  reconstructFinder?: (runId: string, capture: Capture, artifacts: V1HostedStreamingArtifact[]) => Promise<Finder>;
  finder: (capture: Capture, evidence: Evidence, lease?: V1RunLeaseOwnership) => Promise<{ value: Finder; artifacts: V1HostedStreamingArtifact[] }>;
  finalize?: (capture: Capture, finder: Finder, artifacts: V1HostedStreamingArtifact[], evidence: Evidence, lease?: V1RunLeaseOwnership) => Promise<{ finder: Finder; artifacts: V1HostedStreamingArtifact[]; capture?: Capture; evidence?: Evidence } | { notFresh: true } | null>;
  fresh: (evidence: Evidence, capture: Capture, finder: Finder) => Promise<boolean>;
  publish: (input: { runId: string; manifestHash: string; artifacts: V1HostedStreamingArtifact[]; lease?: V1RunLeaseOwnership }) => Promise<void>;
  readPublished?: (runId: string) => Promise<{ manifestHash: string } | null>;
};

export function snapshotStreamingDescriptors(artifacts: V1HostedStreamingArtifact[]): V1HostedStreamingArtifact[] {
  if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 64) throw new Error('INVALID_ARTIFACTS');
  const names = new Set<string>();
  let total = 0;
  return artifacts.map(artifact => {
    if (!artifact) throw new Error('INVALID_ARTIFACTS');
    const { type, name, size, sha256, bytes, dispose } = artifact;
    if (!TYPES.has(type) || typeof name !== 'string' || !NAME.test(name)
      || names.has(name) || !Number.isSafeInteger(size) || size < 0
      || typeof sha256 !== 'string' || !HASH.test(sha256) || typeof bytes !== 'function'
      || dispose !== undefined && typeof dispose !== 'function') {
      throw new Error('INVALID_ARTIFACTS');
    }
    names.add(name);
    total += size;
    if (total > MAX_TOTAL) throw new Error('INVALID_ARTIFACTS');
    return { type, name, size, sha256, bytes, ...(dispose ? { dispose } : {}) };
  });
}

export async function disposeStreamingArtifacts(artifacts: V1HostedStreamingArtifact[]) {
  for (const artifact of artifacts) if (artifact.dispose) await artifact.dispose();
}

function manifestSnapshot(value: Manifest, expectedHash: string, expectedSize?: number): Manifest {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > MAX_MANIFEST || (expectedSize !== undefined && bytes.length !== expectedSize)
    || digest(bytes) !== expectedHash) throw new Error('INVALID_MANIFEST');
  const manifest: Manifest = JSON.parse(bytes.toString());
  if (manifest.version !== 1 || Object.keys(manifest).sort().join(',') !== 'artifacts,version'
    || !Array.isArray(manifest.artifacts)) throw new Error('INVALID_MANIFEST');
  snapshotStreamingDescriptors(manifest.artifacts.map(entry => ({ ...entry, bytes: async function* () {} })));
  for (const entry of manifest.artifacts) {
    if (Object.keys(entry).sort().join(',') !== 'chunks,name,sha256,size,type' || !Array.isArray(entry.chunks)
      || entry.chunks.length !== Math.ceil(entry.size / CHUNK)) throw new Error('INVALID_MANIFEST');
    for (const [index, chunk] of entry.chunks.entries()) {
      if (!chunk || Object.keys(chunk).sort().join(',') !== 'sha256,size' || typeof chunk.sha256 !== 'string'
        || !HASH.test(chunk.sha256) || chunk.size !== Math.min(CHUNK, entry.size - index * CHUNK)) {
        throw new Error('INVALID_MANIFEST');
      }
    }
  }
  return manifest;
}

function matches(entries: Array<Omit<V1HostedStreamingArtifact, 'bytes'>>, expected: V1HostedStreamingArtifact[]): boolean {
  return entries.length === expected.length && entries.every((entry, index) => {
    const item = expected[index];
    return entry.type === item.type && entry.name === item.name && entry.size === item.size && entry.sha256 === item.sha256;
  });
}

export async function verifiedSpool(archive: V1HostedStreamingArchive, hash: string, expected?: V1HostedStreamingArtifact[], size?: number) {
  const manifest = manifestSnapshot(await archive.loadManifest(hash), hash, size);
  if (expected && !matches(manifest.artifacts, expected)) throw new Error('READBACK_MISMATCH');
  const directory = await mkdtemp(join(tmpdir(), 'nba-v1-coordinator-'));
  let active = true;
  try {
    const artifacts: V1HostedStreamingArtifact[] = [];
    for (const [index, entry] of manifest.artifacts.entries()) {
      const path = join(directory, String(index));
      const file = await open(path, 'wx', 0o600);
      const fileHash = createHash('sha256');
      let chunkHash = createHash('sha256');
      let length = 0;
      let chunkLength = 0;
      let chunkIndex = 0;
      try {
        for await (const input of archive.readArtifactUnverifiedUntilComplete(manifestSnapshot(manifest, hash), entry.name)) {
          if (!(input instanceof Uint8Array) || input.byteLength === 0 || input.byteLength > CHUNK
            || input.byteLength > entry.size - length) throw new Error('READBACK_MISMATCH');
          const bytes = Buffer.from(input);
          await file.writeFile(bytes);
          fileHash.update(bytes);
          length += bytes.length;
          for (let offset = 0; offset < bytes.length;) {
            const part = bytes.subarray(offset, offset + Math.min(CHUNK - chunkLength, bytes.length - offset));
            chunkHash.update(part);
            chunkLength += part.length;
            offset += part.length;
            if (chunkLength === CHUNK || length === entry.size && offset === bytes.length) {
              const chunk = entry.chunks[chunkIndex++];
              if (!chunk || chunk.size !== chunkLength || chunk.sha256 !== chunkHash.digest('hex')) throw new Error('READBACK_MISMATCH');
              chunkHash = createHash('sha256');
              chunkLength = 0;
            }
          }
        }
        if (length !== entry.size || chunkIndex !== entry.chunks.length || fileHash.digest('hex') !== entry.sha256) {
          throw new Error('READBACK_MISMATCH');
        }
      } finally {
        await file.close();
      }
      artifacts.push({ type: entry.type, name: entry.name, size: entry.size, sha256: entry.sha256,
        bytes: async function* () {
          if (!active) throw new Error('SPOOL_CLOSED');
          const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            for (const chunk of entry.chunks) {
              if (!active) throw new Error('SPOOL_CLOSED');
              const bytes = Buffer.alloc(chunk.size);
              let offset = 0;
              while (offset < bytes.length) {
                const result = await handle.read(bytes, offset, bytes.length - offset, null);
                if (!result.bytesRead) throw new Error('SPOOL_INTEGRITY');
                offset += result.bytesRead;
              }
              if (!active || digest(bytes) !== chunk.sha256) throw new Error('SPOOL_INTEGRITY');
              yield bytes;
            }
          } finally {
            await handle.close();
          }
        } });
    }
    return { artifacts, capturePrefix: async (captureHash: string) => {
      if (!active) throw new Error('SPOOL_CLOSED');
      const capture = manifestSnapshot(await archive.loadManifest(captureHash), captureHash);
      if (!active || capture.artifacts.length > manifest.artifacts.length
        || capture.artifacts.some((entry, index) => {
          const current = manifest.artifacts[index];
          return entry.type !== current.type || entry.name !== current.name || entry.size !== current.size
            || entry.sha256 !== current.sha256 || entry.chunks.length !== current.chunks.length
            || entry.chunks.some((chunk, part) => chunk.sha256 !== current.chunks[part].sha256
              || chunk.size !== current.chunks[part].size);
        })) {
        throw new Error('CAPTURE_CHECKPOINT_MISMATCH');
      }
      return artifacts.slice(0, capture.artifacts.length);
    }, close: async () => { active = false; await rm(directory, { recursive: true, force: true }); } };
  } catch (error) {
    active = false;
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export class V1HostedStreamingCoordinator<Evidence, Capture, Finder> {
  private readonly preparing = new Set<string>();
  private readonly prepared = new Map<string, { evidence: Evidence; capture: Capture; finder: Finder; hash: string; artifacts: V1HostedStreamingArtifact[]; lease?: V1RunLeaseOwnership }>();

  constructor(private readonly deps: V1HostedStreamingDependencies<Evidence, Capture, Finder>) {}

  private async reportError(stage: string, error: unknown, runId: string): Promise<void> {
    try { await this.deps.onError?.(stage, error, runId); }
    catch { console.error('[nba-diagnostics] coordinator failure reporting failed'); }
  }

  async prepareCapture(runId: string, evidence: Evidence, lease?: V1RunLeaseOwnership): Promise<V1StreamingCaptureResult> {
    if (typeof runId !== 'string' || !RUN.test(runId)) return { status: 'NO_PUBLISH', reason: 'INVALID_INPUT', stage: 'INPUT' };
    if (this.preparing.has(runId) || this.prepared.has(runId)) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    this.preparing.add(runId);
    let stage = 'REGISTRY_PREFLIGHT';
    let captureSpool: Awaited<ReturnType<typeof verifiedSpool>> | undefined;
    try {
      if (await this.measure(runId, 'REGISTRY_PREFLIGHT', () => this.deps.registry.read(runId))) return { status: 'NO_PUBLISH', reason: 'ALREADY_REGISTERED', stage };
      if (lease) { stage = 'CANDIDATE_RECOVERY'; await this.recoverCandidates(runId, lease); }
      const completed = await this.restoreCompleted(runId, value => { stage = value; }, lease);
      if (completed) return completed;
      const captureHash = lease ? await this.deps.checkpoint.read(runId) : null;
      if (captureHash) {
        stage = 'CAPTURE_READBACK';
        captureSpool = await verifiedSpool(this.deps.archive, captureHash);
        stage = 'CAPTURE_RECONSTRUCTION';
        if (!this.deps.reconstructCapture) throw new Error('RECONSTRUCTION_UNAVAILABLE');
        const restored = await this.deps.reconstructCapture(runId, captureSpool.artifacts, lease);
        return await this.finishCapture(runId, restored.evidence, restored.capture, captureSpool.artifacts, value => { stage = value; }, lease);
      }
      stage = 'CAPTURE';
      const capture = await this.deps.capture(evidence, lease);
      const captured = snapshotStreamingDescriptors(capture.artifacts);
      stage = 'CAPTURE_ARCHIVE';
      const captureSaved = await this.deps.archive.save(captured.map(({ type, name, size, sha256, bytes }) =>
        ({ type, name, size, sha256, bytes: bytes() })), lease
        ? async (bytes, hash) => { if (digest(bytes) !== hash) throw new Error('INVALID_MANIFEST'); await this.deps.checkpoint.registerCandidate(runId, bytes, lease); }
        : undefined);
      if (!captureSaved || typeof captureSaved.sha256 !== 'string' || !HASH.test(captureSaved.sha256)
        || !Number.isSafeInteger(captureSaved.size) || captureSaved.size < 0 || captureSaved.size > MAX_MANIFEST) throw new Error('SAVE_MISMATCH');
      stage = 'CAPTURE_READBACK';
      captureSpool = await verifiedSpool(this.deps.archive, captureSaved.sha256, captured, captureSaved.size);
      stage = 'CHECKPOINT_REGISTER';
      await this.deps.checkpoint.register(runId, captureSaved.sha256, lease);
      stage = 'CHECKPOINT_READBACK';
      if (await this.deps.checkpoint.read(runId) !== captureSaved.sha256) throw new Error('CHECKPOINT_MISMATCH');
      return await this.finishCapture(runId, evidence, capture.value, captureSpool.artifacts, value => { stage = value; }, lease);
    } catch (error) {
      if (stage === 'FINDER' && error instanceof Error && error.message === 'V1_FINDER_YIELD') {
        return { status: 'IN_PROGRESS', stage: 'FINDER' };
      }
      await this.reportError(stage, error, runId);
      const reason = ['CHECKPOINT_REGISTER', 'COMPLETED_REGISTER'].includes(stage) && error instanceof Error && error.message === 'MANIFEST_CONFLICT'
        ? 'MANIFEST_CONFLICT' : ['REGISTRY_PREFLIGHT', 'CHECKPOINT_REGISTER', 'CHECKPOINT_READBACK', 'COMPLETED_REGISTER', 'COMPLETED_READBACK'].includes(stage) ? 'UNCERTAIN' : 'FAILED';
      const failureCode = reason === 'FAILED' ? receiptFreshnessFailure(error) : undefined;
      return { status: 'NO_PUBLISH', reason, stage, ...(failureCode ? { failureCode } : {}) };
    } finally {
      if (captureSpool) await captureSpool.close();
      this.preparing.delete(runId);
    }
  }

  async resumeCapture(runId: string, lease?: V1RunLeaseOwnership): Promise<V1StreamingCaptureResult> {
    if (typeof runId !== 'string' || !RUN.test(runId)) return { status: 'NO_PUBLISH', reason: 'INVALID_INPUT', stage: 'INPUT' };
    if (this.preparing.has(runId) || this.prepared.has(runId)) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    this.preparing.add(runId);
    let stage = 'REGISTRY_PREFLIGHT';
    let spool: Awaited<ReturnType<typeof verifiedSpool>> | undefined;
    try {
      if (await this.measure(runId, 'REGISTRY_PREFLIGHT', () => this.deps.registry.read(runId))) return { status: 'NO_PUBLISH', reason: 'ALREADY_REGISTERED', stage };
      if (lease) { stage = 'CANDIDATE_RECOVERY'; await this.recoverCandidates(runId, lease); }
      const completed = await this.restoreCompleted(runId, value => { stage = value; }, lease);
      if (completed) return completed;
      stage = 'CHECKPOINT_READBACK';
      const manifestHash = await this.deps.checkpoint.read(runId);
      if (!manifestHash) return { status: 'NO_PUBLISH', reason: 'FAILED', stage };
      stage = 'CAPTURE_READBACK';
      spool = await verifiedSpool(this.deps.archive, manifestHash);
      stage = 'CAPTURE_RECONSTRUCTION';
      if (!this.deps.reconstructCapture) throw new Error('RECONSTRUCTION_UNAVAILABLE');
      const restored = await this.deps.reconstructCapture(runId, spool.artifacts, lease);
      return await this.finishCapture(runId, restored.evidence, restored.capture, spool.artifacts, value => { stage = value; }, lease);
    } catch (error) {
      if (stage === 'FINDER' && error instanceof Error && error.message === 'V1_FINDER_YIELD') {
        return { status: 'IN_PROGRESS', stage: 'FINDER' };
      }
      await this.reportError(stage, error, runId);
      const reason = stage === 'COMPLETED_REGISTER' && error instanceof Error && error.message === 'MANIFEST_CONFLICT'
        ? 'MANIFEST_CONFLICT' : ['REGISTRY_PREFLIGHT', 'CHECKPOINT_READBACK', 'COMPLETED_REGISTER', 'COMPLETED_READBACK'].includes(stage) ? 'UNCERTAIN' : 'FAILED';
      const failureCode = reason === 'FAILED' ? receiptFreshnessFailure(error) : undefined;
      return { status: 'NO_PUBLISH', reason, stage, ...(failureCode ? { failureCode } : {}) };
    } finally {
      if (spool) await spool.close();
      this.preparing.delete(runId);
    }
  }

  private async finishCapture(runId: string, evidence: Evidence, capture: Capture, captured: V1HostedStreamingArtifact[], setStage: (stage: string) => void, lease?: V1RunLeaseOwnership): Promise<V1CaptureResult> {
    setStage('FINDER');
    const finder = await this.deps.finder(capture, evidence, lease);
    let artifacts: V1HostedStreamingArtifact[];
    try { artifacts = snapshotStreamingDescriptors([...captured, ...finder.artifacts]); }
    catch (error) {
      await disposeStreamingArtifacts(finder.artifacts);
      throw error;
    }
    setStage('ARCHIVE');
    let saved: Awaited<ReturnType<V1HostedStreamingArchive['save']>>;
    try {
      saved = await this.measure(runId, 'ARCHIVE', () => this.deps.archive.save(artifacts.map(({ type, name, size, sha256, bytes }) =>
        ({ type, name, size, sha256, bytes: bytes() })), lease
        ? async (bytes, hash) => { if (digest(bytes) !== hash) throw new Error('INVALID_MANIFEST'); await this.deps.completedCheckpoint.registerCandidate(runId, bytes, lease); }
        : undefined));
    } finally { await disposeStreamingArtifacts(finder.artifacts); }
    if (!saved || typeof saved.sha256 !== 'string' || !HASH.test(saved.sha256)
      || !Number.isSafeInteger(saved.size) || saved.size < 0 || saved.size > MAX_MANIFEST) throw new Error('SAVE_MISMATCH');
    setStage('ARCHIVE_READBACK');
    const spool = await this.measure(runId, 'ARCHIVE_READBACK', () => verifiedSpool(this.deps.archive, saved.sha256, artifacts, saved.size));
    await spool.close();
    setStage('COMPLETED_REGISTER');
    await this.measure(runId, 'COMPLETED_REGISTER', () => this.deps.completedCheckpoint.register(runId, saved.sha256, lease));
    setStage('COMPLETED_READBACK');
    await this.measure(runId, 'COMPLETED_READBACK', async () => {
      if (await this.deps.completedCheckpoint.read(runId) !== saved.sha256) throw new Error('CHECKPOINT_MISMATCH');
    });
    this.prepared.set(runId, { evidence, capture, finder: finder.value, hash: saved.sha256, artifacts, lease });
    return { status: 'PREPARED', manifestHash: saved.sha256 };
  }

  private async restoreCompleted(runId: string, setStage: (stage: string) => void, lease?: V1RunLeaseOwnership): Promise<V1CaptureResult | null> {
    setStage('COMPLETED_READBACK');
    const manifestHash = await this.deps.completedCheckpoint.read(runId);
    if (!manifestHash) return null;
    setStage('CHECKPOINT_READBACK');
    const captureHash = await this.deps.checkpoint.read(runId);
    if (!captureHash) throw new Error('CAPTURE_CHECKPOINT_MISSING');
    setStage('COMPLETED_ARCHIVE_READBACK');
    const completed = await verifiedSpool(this.deps.archive, manifestHash);
    try {
        await completed.capturePrefix(captureHash);
        setStage('COMPLETED_RECONSTRUCTION');
        if (!this.deps.reconstructCapture || !this.deps.reconstructFinder) throw new Error('RECONSTRUCTION_UNAVAILABLE');
        const restored = await this.deps.reconstructCapture(runId, completed.artifacts, lease);
        const finder = await this.deps.reconstructFinder(runId, restored.capture, completed.artifacts);
        this.prepared.set(runId, { ...restored, finder, hash: manifestHash, artifacts: completed.artifacts, lease });
        return { status: 'PREPARED', manifestHash };
    } finally { await completed.close(); }
  }

  private async recoverCandidates(runId: string, lease: V1RunLeaseOwnership): Promise<void> {
    for (const checkpoint of [this.deps.checkpoint, this.deps.completedCheckpoint]) {
      if (await checkpoint.read(runId)) continue;
      const candidate = await checkpoint.readCandidate(runId);
      if (!candidate) continue;
      if (!this.deps.archive.restoreManifest) throw new Error('MANIFEST_RESTORATION_UNAVAILABLE');
      const restored = await this.deps.archive.restoreManifest(candidate);
      if (restored.sha256 !== digest(candidate) || restored.size !== candidate.byteLength) throw new Error('INVALID_MANIFEST');
      const spool = await verifiedSpool(this.deps.archive, restored.sha256, undefined, restored.size);
      await spool.close();
      await checkpoint.register(runId, restored.sha256, lease);
      if (await checkpoint.read(runId) !== restored.sha256) throw new Error('CHECKPOINT_MISMATCH');
    }
  }

  async publishPrepared(runId: string, manifestHash: string, lease?: V1RunLeaseOwnership): Promise<V1PublicationResult> {
    if (typeof runId !== 'string' || !RUN.test(runId) || typeof manifestHash !== 'string' || !HASH.test(manifestHash)) {
      return { status: 'NO_PUBLISH', reason: 'INVALID_INPUT', stage: 'INPUT' };
    }
    const prepared = this.prepared.get(runId);
    if (!prepared) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    if (prepared.lease?.owner !== lease?.owner || prepared.lease?.epoch !== lease?.epoch) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    if (prepared.hash !== manifestHash) return { status: 'NO_PUBLISH', reason: 'MANIFEST_CONFLICT', stage: 'PREPARATION' };
    this.prepared.delete(runId);
    let stage = 'ARCHIVE_READBACK';
    let spool: Awaited<ReturnType<typeof verifiedSpool>> | undefined;
    let working = prepared;
    let replacements = 0;
    try {
      while (true) {
        spool = await this.measure(runId, 'ARCHIVE_READBACK', () => verifiedSpool(this.deps.archive, working.hash, working.artifacts));
        stage = 'FINALIZE';
        const finalize = this.deps.finalize;
        const verifiedArtifacts = spool.artifacts;
        const finalized = finalize
          ? await this.measure(runId, 'FINALIZE', () => finalize(working.capture, working.finder, verifiedArtifacts, working.evidence, lease))
          : null;
        if (!finalized) break;
        if ('notFresh' in finalized) return { status: 'NO_PUBLISH', reason: 'NOT_FRESH', stage: 'FRESHNESS' };
        if (replacements >= MAX_FINALIZATION_REPLACEMENTS) {
          await disposeStreamingArtifacts(finalized.artifacts);
          throw new Error('V1_FINALIZATION_LIMIT');
        }
        let artifacts: V1HostedStreamingArtifact[];
        try { artifacts = snapshotStreamingDescriptors(finalized.artifacts); }
        catch (error) {
          await disposeStreamingArtifacts(finalized.artifacts);
          throw error;
        }
        stage = 'ARCHIVE';
        let saved: Awaited<ReturnType<V1HostedStreamingArchive['save']>>;
        try {
          saved = await this.measure(runId, 'ARCHIVE', () => this.deps.archive.save(artifacts.map(({ type, name, size, sha256, bytes }) =>
            ({ type, name, size, sha256, bytes: bytes() }))));
        } finally { await disposeStreamingArtifacts(artifacts); }
        if (!saved || typeof saved.sha256 !== 'string' || !HASH.test(saved.sha256)
          || !Number.isSafeInteger(saved.size) || saved.size < 0 || saved.size > MAX_MANIFEST) throw new Error('SAVE_MISMATCH');
        await spool.close();
        spool = undefined;
        working = { ...working, capture: finalized.capture ?? working.capture, evidence: finalized.evidence ?? working.evidence,
          finder: finalized.finder, hash: saved.sha256, artifacts };
        replacements += 1;
        stage = 'ARCHIVE_READBACK';
      }
      stage = 'FRESHNESS';
      if (await this.deps.fresh(working.evidence, working.capture, working.finder) !== true) return { status: 'NO_PUBLISH', reason: 'NOT_FRESH', stage };
      stage = 'REGISTER';
      if (await this.measure(runId, 'REGISTER', () => this.deps.registry.register(runId, working.hash, lease)) !== 'CREATED') return { status: 'NO_PUBLISH', reason: 'ALREADY_REGISTERED', stage };
      stage = 'REGISTRY_READBACK';
      const state = await this.measure(runId, 'REGISTRY_READBACK', () => this.deps.registry.read(runId));
      if (!state || state.manifestHash !== working.hash || state.headHash !== null) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage };
      stage = 'FRESHNESS';
      if (await this.deps.fresh(working.evidence, working.capture, working.finder) !== true) return { status: 'NO_PUBLISH', reason: 'NOT_FRESH', stage };
      stage = 'PUBLISH';
      await this.deps.publish({ runId, manifestHash: working.hash, artifacts: spool.artifacts, lease });
      return { status: 'PUBLISHED', manifestHash: working.hash };
    } catch (error) {
      await this.reportError(stage, error, runId);
      if (stage === 'PUBLISH') {
        try {
          const published = this.deps.readPublished
            ? await this.measure(runId, 'REGISTRY_READBACK', () => this.deps.readPublished!(runId))
            : null;
          if (published?.manifestHash === working.hash) {
            return { status: 'PUBLISHED', manifestHash: working.hash };
          }
        } catch {
          // Keep the original uncertainty result when persisted state cannot be verified.
        }
        const failureCode = receiptFreshnessFailure(error);
        return { status: 'PUBLISH_UNCERTAIN', stage: 'PUBLISH', ...(failureCode ? { failureCode } : {}) };
      }
      const reason = stage === 'REGISTER' && error instanceof Error && error.message === 'MANIFEST_CONFLICT'
        ? 'MANIFEST_CONFLICT' : ['REGISTER', 'REGISTRY_READBACK'].includes(stage) ? 'UNCERTAIN' : 'FAILED';
      const failureCode = reason === 'FAILED' ? receiptFreshnessFailure(error) : undefined;
      return { status: 'NO_PUBLISH', reason, stage, ...(failureCode ? { failureCode } : {}) };
    } finally {
      if (spool) await spool.close();
    }
  }

  async captureAndPublish(runId: string, evidence: Evidence): Promise<V1PublicationResult | Extract<V1StreamingCaptureResult, { status: 'IN_PROGRESS' }>> {
    const prepared = await this.prepareCapture(runId, evidence);
    return prepared.status === 'PREPARED' ? this.publishPrepared(runId, prepared.manifestHash) : prepared;
  }

  discardPrepared(runId: string, lease: V1RunLeaseOwnership): void {
    const prepared = this.prepared.get(runId);
    if (prepared?.lease?.owner === lease.owner && prepared.lease.epoch === lease.epoch) this.prepared.delete(runId);
  }

  private measure<Result>(runId: string, stage: MeasuredStage, operation: () => Promise<Result>) {
    return this.deps.measure ? this.deps.measure(runId, stage, operation) : operation();
  }

  async inspectManifest(manifestHash: string): Promise<{ status: 'VERIFIED'; manifestHash: string } | { status: 'FAILED' }> {
    if (typeof manifestHash !== 'string' || !HASH.test(manifestHash)) return { status: 'FAILED' };
    try {
      const spool = await verifiedSpool(this.deps.archive, manifestHash);
      await spool.close();
      return { status: 'VERIFIED', manifestHash };
    } catch {
      return { status: 'FAILED' };
    }
  }

  async inspectCapture(runId: string): Promise<{ status: 'VERIFIED'; manifestHash: string; artifacts: Array<Omit<V1HostedStreamingArtifact, 'bytes'>> }
    | { status: 'NOT_FOUND' } | { status: 'FAILED' }> {
    try {
      const manifestHash = await this.deps.checkpoint.read(runId);
      if (!manifestHash) return { status: 'NOT_FOUND' };
      const spool = await verifiedSpool(this.deps.archive, manifestHash);
      try {
        return { status: 'VERIFIED', manifestHash, artifacts: spool.artifacts.map(({ type, name, size, sha256 }) => ({ type, name, size, sha256 })) };
      } finally { await spool.close(); }
    } catch { return { status: 'FAILED' }; }
  }
}