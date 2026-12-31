import { createHash } from 'node:crypto';
import { V1HostedRegistry } from './v1HostedRegistry';

/**
 * Standalone coordination only: injected capture, finder and grading must use
 * preprepared evidence and have no paid dispatch or externally visible side
 * effects. Archive and registry must be durable and authenticated. A registry
 * claim is not proof of publication; uncertain results require reconciliation.
 * Prepared capture state is process-local and consumed before publication;
 * a restart does not resume or retry an attempt.
 * This module grants no authorization or prospective eligibility.
 */
export type V1HostedArtifact = { type: 'records' | 'sources' | 'receipts' | 'plan' | 'outcome' | 'report'; name: string; bytes: Uint8Array };
export interface V1HostedArchive {
  save(artifacts: V1HostedArtifact[]): Promise<{ sha256: string; size: number }>;
  load(sha256: string): Promise<V1HostedArtifact[]>;
}

export type V1HostedDependencies<Evidence, Capture, Finder, GradeInput> = {
  registry: V1HostedRegistry;
  archive: V1HostedArchive;
  capture: (evidence: Evidence) => Promise<{ value: Capture; artifacts: V1HostedArtifact[] }>;
  finder: (capture: Capture, evidence: Evidence) => Promise<{ value: Finder; artifacts: V1HostedArtifact[] }>;
  fresh: (evidence: Evidence, capture: Capture, finder: Finder) => Promise<boolean>;
  publish: (input: { runId: string; manifestHash: string; artifacts: V1HostedArtifact[] }) => Promise<void>;
  grade: (input: GradeInput) => Promise<V1HostedArtifact[]>;
};

export type V1PublicationFreshnessFailure =
  | 'V1_RECEIPT_NO_FRESH_PROPS'
  | 'V1_RECEIPT_NO_FRESH_GAME_QUOTES'
  | 'V1_RECEIPT_EXPIRED'
  | 'V1_RECEIPT_QUOTES_EXPIRED'
  | 'V1_RECEIPT_GAME_QUOTES_EXPIRED'
  | 'NBA_PREPARED_CAPTURE_REQUIRED'
  | 'NBA_PREPARED_SNAPSHOT_INVALID'
  | 'EVIDENCE_STALE'
  | 'V1_PUBLICATION_EVIDENCE_EXPIRED'
  | 'V1_PUBLICATION_GAME_UNAVAILABLE';

export type V1PublicationResult =
  | { status: 'PUBLISHED'; manifestHash: string }
  | { status: 'PUBLISH_UNCERTAIN'; stage: 'PUBLISH'; failureCode?: V1PublicationFreshnessFailure }
  | { status: 'NO_PUBLISH'; reason: 'INVALID_INPUT' | 'ALREADY_REGISTERED' | 'MANIFEST_CONFLICT' | 'NOT_FRESH' | 'FAILED' | 'UNCERTAIN'; stage: string;
    failureCode?: V1PublicationFreshnessFailure };
export type V1CaptureResult = { status: 'PREPARED'; manifestHash: string }
  | Extract<V1PublicationResult, { status: 'NO_PUBLISH' }>;
export type V1OutcomeResult =
  | { status: 'STORED' | 'EXISTS'; revisionHash: string }
  | { status: 'COMMIT_UNCERTAIN'; stage: 'APPEND' }
  | { status: 'NOT_STORED'; reason: 'INVALID_INPUT' | 'MANIFEST_MISMATCH' | 'CONFLICT' | 'FAILED' | 'UNCERTAIN'; stage: string };

const HASH = /^[a-f0-9]{64}$/;
const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TYPES = new Set(['records', 'sources', 'receipts', 'plan', 'outcome', 'report']);
const CHUNK = 4 * 1024 * 1024;
const BINDING = 'v1-outcome-binding.json';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const validRun = (runId: string) => typeof runId === 'string' && RUN.test(runId);
const validHash = (hash: string) => typeof hash === 'string' && HASH.test(hash);
const validParent = (hash: string | null) => hash === null || validHash(hash);
const binding = (runId: string, manifestHash: string, expectedHead: string | null): V1HostedArtifact => ({
  type: 'outcome', name: BINDING, bytes: Buffer.from(JSON.stringify({ version: 1, runId, manifestHash, expectedHead })),
});

function snapshot(artifacts: V1HostedArtifact[]): V1HostedArtifact[] {
  if (!Array.isArray(artifacts) || artifacts.length < 1 || artifacts.length > 64) throw new Error('INVALID_ARTIFACTS');
  const names = new Set<string>();
  let total = 0;
  return artifacts.map(artifact => {
    if (!artifact || !TYPES.has(artifact.type) || typeof artifact.name !== 'string' || !NAME.test(artifact.name)
      || names.has(artifact.name) || !(artifact.bytes instanceof Uint8Array)) throw new Error('INVALID_ARTIFACTS');
    names.add(artifact.name);
    total += artifact.bytes.byteLength;
    if (total > 64 * 1024 * 1024) throw new Error('INVALID_ARTIFACTS');
    return { type: artifact.type, name: artifact.name, bytes: Uint8Array.from(artifact.bytes) };
  });
}

function manifest(artifacts: V1HostedArtifact[]) {
  const entries = artifacts.map(artifact => {
    const chunks = [];
    for (let offset = 0; offset < artifact.bytes.length; offset += CHUNK) {
      const bytes = artifact.bytes.subarray(offset, offset + CHUNK);
      chunks.push({ sha256: sha(bytes), size: bytes.length });
    }
    return { type: artifact.type, name: artifact.name, size: artifact.bytes.length, sha256: sha(artifact.bytes), chunks };
  });
  const bytes = Buffer.from(JSON.stringify({ version: 1, artifacts: entries }));
  if (bytes.length > 128 * 1024) throw new Error('INVALID_MANIFEST');
  return { sha256: sha(bytes), size: bytes.length };
}

async function verifiedRead(archive: V1HostedArchive, expected: V1HostedArtifact[], hash: string): Promise<V1HostedArtifact[]> {
  const actual = snapshot(await archive.load(hash));
  if (actual.length !== expected.length || actual.some((artifact, index) => {
    const original = expected[index];
    return artifact.type !== original.type || artifact.name !== original.name || !Buffer.from(artifact.bytes).equals(Buffer.from(original.bytes));
  })) throw new Error('READBACK_MISMATCH');
  return actual;
}

async function verifiedSave(archive: V1HostedArchive, input: V1HostedArtifact[]): Promise<{ hash: string; artifacts: V1HostedArtifact[] }> {
  const expected = snapshot(input);
  const identity = manifest(expected);
  const result = await archive.save(snapshot(expected));
  if (!result || result.sha256 !== identity.sha256 || result.size !== identity.size) throw new Error('SAVE_MISMATCH');
  const actual = await verifiedRead(archive, expected, identity.sha256);
  return { hash: identity.sha256, artifacts: actual };
}

export class V1HostedCoordinator<Evidence, Capture, Finder, GradeInput> {
  private readonly preparing = new Set<string>();
  private readonly prepared = new Map<string, { evidence: Evidence; capture: Capture; finder: Finder; hash: string; artifacts: V1HostedArtifact[] }>();

  constructor(private readonly deps: V1HostedDependencies<Evidence, Capture, Finder, GradeInput>) {}

  async prepareCapture(runId: string, evidence: Evidence): Promise<V1CaptureResult> {
    if (!validRun(runId)) return { status: 'NO_PUBLISH', reason: 'INVALID_INPUT', stage: 'INPUT' };
    if (this.preparing.has(runId) || this.prepared.has(runId)) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    this.preparing.add(runId);
    let stage = 'REGISTRY_PREFLIGHT';
    try {
      if (await this.deps.registry.read(runId)) return { status: 'NO_PUBLISH', reason: 'ALREADY_REGISTERED', stage };
      stage = 'CAPTURE';
      const capture = await this.deps.capture(evidence);
      const capturedArtifacts = snapshot(capture.artifacts);
      stage = 'FINDER';
      const finder = await this.deps.finder(capture.value, evidence);
      stage = 'ARCHIVE';
      const stored = await verifiedSave(this.deps.archive, [...capturedArtifacts, ...finder.artifacts]);
      this.prepared.set(runId, { evidence, capture: capture.value, finder: finder.value, hash: stored.hash, artifacts: stored.artifacts });
      return { status: 'PREPARED', manifestHash: stored.hash };
    } catch {
      return { status: 'NO_PUBLISH', reason: stage === 'REGISTRY_PREFLIGHT' ? 'UNCERTAIN' : 'FAILED', stage };
    } finally {
      this.preparing.delete(runId);
    }
  }

  async publishPrepared(runId: string, manifestHash: string): Promise<V1PublicationResult> {
    if (!validRun(runId) || !validHash(manifestHash)) return { status: 'NO_PUBLISH', reason: 'INVALID_INPUT', stage: 'INPUT' };
    const prepared = this.prepared.get(runId);
    if (!prepared) return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage: 'PREPARATION' };
    if (prepared.hash !== manifestHash) return { status: 'NO_PUBLISH', reason: 'MANIFEST_CONFLICT', stage: 'PREPARATION' };
    this.prepared.delete(runId);
    let stage = 'ARCHIVE_READBACK';
    try {
      const artifacts = await verifiedRead(this.deps.archive, prepared.artifacts, prepared.hash);
      stage = 'REGISTER';
      const registration = await this.deps.registry.register(runId, prepared.hash);
      if (registration !== 'CREATED') return { status: 'NO_PUBLISH', reason: 'ALREADY_REGISTERED', stage };
      stage = 'REGISTRY_READBACK';
      const state = await this.deps.registry.read(runId);
      if (!state || state.manifestHash !== prepared.hash || state.headHash !== null) {
        return { status: 'NO_PUBLISH', reason: 'UNCERTAIN', stage };
      }
      stage = 'FRESHNESS';
      if (await this.deps.fresh(prepared.evidence, prepared.capture, prepared.finder) !== true) {
        return { status: 'NO_PUBLISH', reason: 'NOT_FRESH', stage };
      }
      stage = 'PUBLISH';
      await this.deps.publish({ runId, manifestHash: prepared.hash, artifacts: snapshot(artifacts) });
      return { status: 'PUBLISHED', manifestHash: prepared.hash };
    } catch (error) {
      if (stage === 'PUBLISH') return { status: 'PUBLISH_UNCERTAIN', stage: 'PUBLISH' };
      const reason = stage === 'REGISTER' && error instanceof Error && error.message === 'MANIFEST_CONFLICT'
        ? 'MANIFEST_CONFLICT' : ['REGISTRY_PREFLIGHT', 'REGISTER', 'REGISTRY_READBACK'].includes(stage) ? 'UNCERTAIN' : 'FAILED';
      return { status: 'NO_PUBLISH', reason, stage };
    }
  }

  async captureAndPublish(runId: string, evidence: Evidence): Promise<V1PublicationResult> {
    const prepared = await this.prepareCapture(runId, evidence);
    return prepared.status === 'PREPARED' ? this.publishPrepared(runId, prepared.manifestHash) : prepared;
  }

  async prepareOutcome(runId: string, manifestHash: string, expectedHead: string | null, input: GradeInput): Promise<
    { status: 'PREPARED'; revisionHash: string } | { status: 'FAILED'; stage: string }
  > {
    if (!validRun(runId) || !validHash(manifestHash) || !validParent(expectedHead)) return { status: 'FAILED', stage: 'INPUT' };
    let stage = 'REGISTRY_READ';
    try {
      const state = await this.deps.registry.read(runId);
      if (!state || state.manifestHash !== manifestHash || state.headHash !== expectedHead) return { status: 'FAILED', stage };
      stage = 'GRADE';
      const artifacts = snapshot(await this.deps.grade(input));
      if (artifacts.some(artifact => (artifact.type !== 'outcome' && artifact.type !== 'report') || artifact.name === BINDING)) {
        throw new Error('INVALID_OUTCOME');
      }
      stage = 'ARCHIVE';
      const stored = await verifiedSave(this.deps.archive, [binding(runId, manifestHash, expectedHead), ...artifacts]);
      return { status: 'PREPARED', revisionHash: stored.hash };
    } catch { return { status: 'FAILED', stage }; }
  }

  async commitOutcome(runId: string, manifestHash: string, expectedHead: string | null, revisionHash: string): Promise<V1OutcomeResult> {
    if (!validRun(runId) || !validHash(manifestHash) || !validParent(expectedHead) || !validHash(revisionHash)) {
      return { status: 'NOT_STORED', reason: 'INVALID_INPUT', stage: 'INPUT' };
    }
    let stage = 'REGISTRY_READ';
    try {
      const state = await this.deps.registry.read(runId);
      if (!state || state.manifestHash !== manifestHash) return { status: 'NOT_STORED', reason: 'MANIFEST_MISMATCH', stage };
      stage = 'ARCHIVE';
      const artifacts = snapshot(await this.deps.archive.load(revisionHash));
      const expectedBinding = binding(runId, manifestHash, expectedHead);
      const storedBinding = artifacts.find(artifact => artifact.name === BINDING);
      if (artifacts.length < 2 || !storedBinding || storedBinding.type !== expectedBinding.type
        || !Buffer.from(storedBinding.bytes).equals(Buffer.from(expectedBinding.bytes))
        || artifacts.some(artifact => artifact.type !== 'outcome' && artifact.type !== 'report')
        || manifest(artifacts).sha256 !== revisionHash) throw new Error('INVALID_OUTCOME');
      const stored = await verifiedSave(this.deps.archive, artifacts);
      if (stored.hash !== revisionHash) throw new Error('INVALID_OUTCOME');
      stage = 'APPEND';
      const result = await this.deps.registry.append(runId, expectedHead, revisionHash);
      return { status: result === 'APPENDED' ? 'STORED' : 'EXISTS', revisionHash };
    } catch (error) {
      const conflict = stage === 'APPEND' && error instanceof Error && ['HEAD_CONFLICT', 'REVISION_CONFLICT', 'INVALID_REVISION'].includes(error.message);
      if (stage === 'APPEND' && !conflict) return { status: 'COMMIT_UNCERTAIN', stage: 'APPEND' };
      return { status: 'NOT_STORED', reason: conflict ? 'CONFLICT' : stage === 'ARCHIVE' ? 'FAILED' : 'UNCERTAIN', stage };
    }
  }
}