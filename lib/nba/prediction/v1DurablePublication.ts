import { createHash } from 'node:crypto';
import { decodeFinderArchive } from './finderArchiveCodec';
import { visitFinderCandidateFrames, type FinderCandidateFrameDescriptor } from './finderCandidateFrames';
import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NBACandidate } from '../../finder/nbaEngine';
import type { V1HostedArchive, V1HostedArtifact } from './v1HostedCoordinator';
import type { V1HostedRegistry, V1RegistryRedis } from './v1HostedRegistry';
import { v1RunLeaseGuardLua, v1RunLeaseKey, type V1RunLeaseOwnership } from './v1RunLease';

const RUN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TYPES = new Set(['records', 'sources', 'receipts', 'plan', 'outcome', 'report']);
const MAX_TIME = 253402300799999;
const CHUNK = 4 * 1024 * 1024;
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type V1PublicationApproval = {
  candidateName: string;
  quoteExpiresAtMs: number;
  scheduledTipoffMs: number;
  pregameCutoffMs: number;
};

export type V1PublicationBinding = V1PublicationApproval & {
  version: 1;
  runId: string;
  manifestHash: string;
  candidateHash: string;
  deadlineMs: number;
};

export type V1PublicationRevision = {
  version: 1;
  rootManifestHash: string;
  previousRevisionHash: string | null;
  receiptHash: string;
  evidenceHash: string;
  createdAt: number;
};

export type V1PublicationDependencies = {
  redis: V1RegistryRedis;
  archive: Pick<V1HostedArchive, 'load'>;
  approveArtifacts: (input: { runId: string; manifestHash: string; artifacts: V1HostedArtifact[] }) => Promise<V1PublicationApproval>;
  now?: () => number;
};

export type V1PublicationStreamArtifact = { type: V1HostedArtifact['type']; name: string; size: number; sha256: string;
  bytes: () => AsyncIterable<Uint8Array> };
export type V1FramedApprovalVisitor = (visit: (candidate: NBACandidate) => Promise<void> | void) => Promise<void>;
const framedApprovalVisitors = new WeakMap<V1FramedApprovalVisitor, {
  artifacts: V1PublicationStreamArtifact[]; descriptor: FinderCandidateFrameDescriptor;
}>();
export function isV1FramedApprovalVisitor(visitor: V1FramedApprovalVisitor, artifacts: V1PublicationStreamArtifact[],
  descriptor: FinderCandidateFrameDescriptor): boolean {
  const bound = framedApprovalVisitors.get(visitor);
  return Boolean(bound && bound.artifacts === artifacts && bound.descriptor.count === descriptor.count
    && bound.descriptor.digest === descriptor.digest && bound.descriptor.size === descriptor.size
    && bound.descriptor.sha256 === descriptor.sha256);
}
export type V1StreamingArchiveManifest = { version: 1; artifacts: Array<{ type: V1HostedArtifact['type']; name: string;
  size: number; sha256: string; chunks: Array<{ sha256: string; size: number }> }> };
export interface V1StreamingPublicationArchive {
  loadManifest(sha256: string): Promise<V1StreamingArchiveManifest>;
  readArtifactUnverifiedUntilComplete(manifest: V1StreamingArchiveManifest, name: string): AsyncIterable<Uint8Array>;
}
export type V1StreamingPublicationDependencies<Readback = never> = Omit<V1PublicationDependencies, 'archive' | 'approveArtifacts'> & {
  archive: V1StreamingPublicationArchive;
  registry?: Pick<V1HostedRegistry, 'append' | 'read' | 'readRevisionParent'>;
  approveArtifacts: (input: { runId: string; manifestHash: string; artifacts: V1PublicationStreamArtifact[];
    visitFramedCandidates?: V1FramedApprovalVisitor }) =>
    Promise<V1PublicationApproval & { readback?: Readback }>;
  maxTotalBytes?: number;
};

const common = `
local manifest = redis.call('HGET', KEYS[1], 'manifest')
local head = redis.call('HGET', KEYS[1], 'head')
local function valid_hash(value)
  return value and #value == 64 and not string.find(value, '[^0-9a-f]')
end
if not valid_hash(manifest) or manifest ~= ARGV[1] then return 'REGISTRY_MISMATCH' end
if head then
  local parent = redis.call('HGET', KEYS[1], 'revision:' .. head)
  if not valid_hash(head) or not parent or (parent ~= 'ROOT' and not valid_hash(parent)) or parent == head then
    return 'INVALID_REGISTRY'
  end
end
local time = redis.call('TIME')
local seconds = tonumber(time[1])
local micros = tonumber(time[2])
if not seconds or not micros or seconds < 0 or micros < 0 or micros >= 1000000 or seconds > 253402300799 then return 'INVALID_TIME' end
local deadline = tonumber(ARGV[3])
if ARGV[4] == '1' then deadline = tonumber(ARGV[5]) end
if not deadline or seconds * 1000000 + micros > deadline * 1000 then return 'STALE' end
local stored = redis.call('GET', KEYS[2])
if stored and (redis.call('PTTL', KEYS[2]) ~= -1 or stored ~= ARGV[2]) then return 'PUBLICATION_CONFLICT' end
`;

export const V1_DURABLE_PUBLICATION_SCRIPTS = {
  publish: `-- nba-v1-durable-publication:publish
${common}
if stored then return 'EXISTS' end
redis.call('SET', KEYS[2], ARGV[2])
return 'PUBLISHED'`,
  publishFenced: `-- nba-v1-durable-publication:publish-fenced
${v1RunLeaseGuardLua(3, 4, 5)}
${common}
if stored then return 'EXISTS' end
redis.call('SET', KEYS[2], ARGV[2])
return 'PUBLISHED'`,
  read: `-- nba-v1-durable-publication:read
${common}
if not stored then return 'NOT_FOUND' end
return 'VALID'`,
  get: `-- nba-v1-durable-publication:get
local value = redis.call('GET', KEYS[1])
if not value then return 'NOT_FOUND' end
if redis.call('PTTL', KEYS[1]) ~= -1 then return 'INVALID_STATE' end
return value`,
} as const;

function validTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_TIME;
}

function freshnessFailure(binding: Pick<V1PublicationBinding, 'quoteExpiresAtMs' | 'scheduledTipoffMs'
  | 'pregameCutoffMs'>, now: number): string {
  if (!validTime(now)) return 'STALE';
  if (now >= binding.scheduledTipoffMs) return 'V1_PUBLICATION_GAME_UNAVAILABLE';
  if (now >= binding.quoteExpiresAtMs) return 'V1_RECEIPT_QUOTES_EXPIRED';
  if (now > binding.pregameCutoffMs) return 'EVIDENCE_STALE';
  return 'STALE';
}

function rejectExpiredStoredBinding(value: unknown, runId: string, now: number, allowExpiredEvidence = false): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_STATE');
  const binding = value as Partial<V1PublicationBinding>;
  if (binding.version !== 1 || binding.runId !== runId || typeof binding.manifestHash !== 'string'
    || !HASH.test(binding.manifestHash) || typeof binding.candidateHash !== 'string' || !HASH.test(binding.candidateHash)
    || typeof binding.candidateName !== 'string' || !NAME.test(binding.candidateName)
    || !validTime(binding.quoteExpiresAtMs) || !validTime(binding.scheduledTipoffMs)
    || !validTime(binding.pregameCutoffMs) || !validTime(binding.deadlineMs)
    || binding.pregameCutoffMs > binding.scheduledTipoffMs
    || binding.deadlineMs !== Math.min(binding.pregameCutoffMs, binding.quoteExpiresAtMs - 1, binding.scheduledTipoffMs - 1)
    || !validTime(now)) throw new Error('INVALID_STATE');
  const deadlineMs = allowExpiredEvidence
    ? Math.min(binding.quoteExpiresAtMs - 1, binding.scheduledTipoffMs - 1)
    : binding.deadlineMs;
  if (now > deadlineMs) throw new Error(freshnessFailure(binding as V1PublicationBinding, now));
}

function keys(runId: string): [string, string] {
  if (typeof runId !== 'string' || !RUN.test(runId)) throw new Error('INVALID_RUN_ID');
  return [`nba:prediction:v1:hosted-registry:run:${runId}`, `nba:prediction:v1:durable-publication:run:${runId}`];
}

function verifiedArtifacts(input: V1HostedArtifact[], expectedHash: string): V1HostedArtifact[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 64) throw new Error('INVALID_ARCHIVE');
  const names = new Set<string>();
  let total = 0;
  const artifacts = input.map(item => {
    if (!item || !TYPES.has(item.type) || typeof item.name !== 'string' || !NAME.test(item.name)
      || names.has(item.name) || !(item.bytes instanceof Uint8Array)) throw new Error('INVALID_ARCHIVE');
    names.add(item.name);
    total += item.bytes.byteLength;
    if (total > 64 * 1024 * 1024) throw new Error('INVALID_ARCHIVE');
    return { type: item.type, name: item.name, bytes: Uint8Array.from(item.bytes) };
  });
  const entries = artifacts.map(item => {
    const chunks = [];
    for (let offset = 0; offset < item.bytes.length; offset += CHUNK) {
      const bytes = item.bytes.subarray(offset, offset + CHUNK);
      chunks.push({ sha256: sha(bytes), size: bytes.length });
    }
    return { type: item.type, name: item.name, size: item.bytes.length, sha256: sha(item.bytes), chunks };
  });
  const manifest = Buffer.from(JSON.stringify({ version: 1, artifacts: entries }));
  if (manifest.length > 128 * 1024 || sha(manifest) !== expectedHash) throw new Error('ARCHIVE_MISMATCH');
  return artifacts;
}

export class V1DurablePublication {
  constructor(private readonly deps: V1PublicationDependencies) {}

  private async identity(runId: string, manifestHash: string): Promise<V1PublicationBinding> {
    keys(runId);
    if (typeof manifestHash !== 'string' || !HASH.test(manifestHash)) throw new Error('INVALID_HASH');
    const artifacts = verifiedArtifacts(await this.deps.archive.load(manifestHash), manifestHash);
    const approval = await this.deps.approveArtifacts({ runId, manifestHash, artifacts: artifacts.map(item => ({
      ...item, bytes: Uint8Array.from(item.bytes),
    })) });
    if (!approval || typeof approval.candidateName !== 'string' || !NAME.test(approval.candidateName)
      || !validTime(approval.quoteExpiresAtMs) || !validTime(approval.scheduledTipoffMs)
      || !validTime(approval.pregameCutoffMs) || approval.pregameCutoffMs > approval.scheduledTipoffMs) {
      throw new Error('INVALID_APPROVAL');
    }
    const candidate = artifacts.find(item => item.name === approval.candidateName);
    if (!candidate) throw new Error('CANDIDATE_MISSING');
    const deadlineMs = Math.min(approval.pregameCutoffMs, approval.quoteExpiresAtMs - 1, approval.scheduledTipoffMs - 1);
    if (!validTime(deadlineMs)) throw new Error('INVALID_APPROVAL');
    return { version: 1, runId, manifestHash, candidateName: approval.candidateName, candidateHash: sha(candidate.bytes),
      quoteExpiresAtMs: approval.quoteExpiresAtMs, scheduledTipoffMs: approval.scheduledTipoffMs,
      pregameCutoffMs: approval.pregameCutoffMs, deadlineMs };
  }

  private assertFresh(binding: V1PublicationBinding): void {
    const now = (this.deps.now ?? Date.now)();
    if (!validTime(now) || now > binding.deadlineMs) throw new Error(freshnessFailure(binding, now));
  }

  async publish(runId: string, manifestHash: string): Promise<'PUBLISHED' | 'EXISTS'> {
    const binding = await this.identity(runId, manifestHash);
    this.assertFresh(binding);
    const result = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.publish, keys(runId),
      [manifestHash, JSON.stringify(binding), binding.deadlineMs]);
    if (result === 'PUBLISHED' || result === 'EXISTS') return result;
    if (result === 'STALE') throw new Error(freshnessFailure(binding, (this.deps.now ?? Date.now)()));
    if (typeof result === 'string') throw new Error(result);
    throw new Error('INVALID_REDIS_RESULT');
  }

  async read(runId: string): Promise<V1PublicationBinding | null> {
    const key = keys(runId)[1];
    const raw = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.get, [key], []);
    if (raw === 'NOT_FOUND') return null;
    if (typeof raw !== 'string' || raw === 'INVALID_STATE') throw new Error('INVALID_STATE');
    let stored: unknown;
    try { stored = JSON.parse(raw); } catch { throw new Error('INVALID_STATE'); }
    rejectExpiredStoredBinding(stored, runId, (this.deps.now ?? Date.now)());
    if (!stored || typeof stored !== 'object' || !('manifestHash' in stored)
      || typeof stored.manifestHash !== 'string' || !HASH.test(stored.manifestHash)) throw new Error('INVALID_STATE');
    const binding = await this.identity(runId, stored.manifestHash);
    if (JSON.stringify(binding) !== raw) throw new Error('INVALID_STATE');
    this.assertFresh(binding);
    const result = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.read, keys(runId),
      [binding.manifestHash, raw, binding.deadlineMs]);
    if (result !== 'VALID') throw new Error(typeof result === 'string' ? result : 'INVALID_REDIS_RESULT');
    this.assertFresh(binding);
    return binding;
  }
}

async function verifiedStreamingSpool(archive: V1StreamingPublicationArchive, manifestHash: string, maximumBytes: number) {
  if (!HASH.test(manifestHash) || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 1024 * 1024 * 1024) {
    throw new Error('INVALID_ARCHIVE');
  }
  const manifest = await archive.loadManifest(manifestHash);
  const bytes = Buffer.from(JSON.stringify(manifest));
  if (bytes.length > 128 * 1024 || sha(bytes) !== manifestHash || manifest.version !== 1
    || !Array.isArray(manifest.artifacts) || !manifest.artifacts.length || manifest.artifacts.length > 64) throw new Error('ARCHIVE_MISMATCH');
  const names = new Set<string>();
  let total = 0;
  for (const artifact of manifest.artifacts) {
    if (!TYPES.has(artifact.type) || !NAME.test(artifact.name) || names.has(artifact.name)
      || !Number.isSafeInteger(artifact.size) || artifact.size < 0 || !HASH.test(artifact.sha256)
      || !Array.isArray(artifact.chunks) || artifact.chunks.length !== Math.ceil(artifact.size / CHUNK)) throw new Error('ARCHIVE_MISMATCH');
    names.add(artifact.name);
    total += artifact.size;
    if (total > maximumBytes) throw new Error('ARCHIVE_LIMIT');
    for (const [index, chunk] of artifact.chunks.entries()) if (!HASH.test(chunk.sha256)
      || chunk.size !== Math.min(CHUNK, artifact.size - index * CHUNK)) throw new Error('ARCHIVE_MISMATCH');
  }
  const directory = await mkdtemp(join(tmpdir(), 'v1-publication-'));
  let active = true;
  try {
    const artifacts: V1PublicationStreamArtifact[] = [];
    for (const [index, entry] of manifest.artifacts.entries()) {
      const path = join(directory, String(index));
      const file = await open(path, 'wx', 0o600);
      const wholeHash = createHash('sha256');
      let totalWritten = 0;
      let chunkIndex = 0;
      let chunkHash = createHash('sha256');
      let chunkWritten = 0;
      try {
        for await (const source of archive.readArtifactUnverifiedUntilComplete(manifest, entry.name)) {
          if (!(source instanceof Uint8Array) || source.byteLength < 1 || source.byteLength > CHUNK
            || source.byteLength > entry.size - totalWritten) throw new Error('ARCHIVE_MISMATCH');
          const value = Buffer.from(source);
          await file.writeFile(value);
          wholeHash.update(value);
          totalWritten += value.length;
          for (let offset = 0; offset < value.length;) {
            const part = value.subarray(offset, offset + Math.min(CHUNK - chunkWritten, value.length - offset));
            chunkHash.update(part);
            chunkWritten += part.length;
            offset += part.length;
            if (chunkWritten === CHUNK || totalWritten === entry.size && offset === value.length) {
              const expected = entry.chunks[chunkIndex++];
              if (!expected || expected.size !== chunkWritten || expected.sha256 !== chunkHash.digest('hex')) throw new Error('ARCHIVE_MISMATCH');
              chunkHash = createHash('sha256');
              chunkWritten = 0;
            }
          }
        }
        if (totalWritten !== entry.size || chunkIndex !== entry.chunks.length || wholeHash.digest('hex') !== entry.sha256) {
          throw new Error('ARCHIVE_MISMATCH');
        }
      } finally { await file.close(); }
      artifacts.push({ type: entry.type, name: entry.name, size: entry.size, sha256: entry.sha256,
        bytes: async function* () {
          if (!active) throw new Error('PUBLICATION_SPOOL_CLOSED');
          const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
          try {
            for (const expected of entry.chunks) {
              const chunk = Buffer.alloc(expected.size);
              let offset = 0;
              while (offset < chunk.length) {
                const result = await handle.read(chunk, offset, chunk.length - offset, null);
                if (!result.bytesRead) throw new Error('PUBLICATION_SPOOL_CORRUPT');
                offset += result.bytesRead;
              }
              if (!active || sha(chunk) !== expected.sha256) throw new Error('PUBLICATION_SPOOL_CORRUPT');
              yield chunk;
            }
          } finally { await handle.close(); }
        } });
    }
    return { artifacts, close: async () => { active = false; await rm(directory, { recursive: true, force: true }); } };
  } catch (error) {
    active = false;
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export class V1DurableStreamingPublication<Readback = never> {
  constructor(private readonly deps: V1StreamingPublicationDependencies<Readback>) {}

  private assertFresh(binding: V1PublicationBinding): void {
    const now = (this.deps.now ?? Date.now)();
    if (!validTime(now) || now > binding.deadlineMs) throw new Error(freshnessFailure(binding, now));
  }

  private assertRootQuoteFresh(binding: V1PublicationBinding): void {
    const now = (this.deps.now ?? Date.now)();
    if (!validTime(now) || now > Math.min(binding.quoteExpiresAtMs - 1, binding.scheduledTipoffMs - 1)) {
      throw new Error(freshnessFailure(binding, now));
    }
  }

  private async identity(runId: string, manifestHash: string) {
    if (!RUN.test(runId)) throw new Error('INVALID_RUN_ID');
    const spool = await verifiedStreamingSpool(this.deps.archive, manifestHash, this.deps.maxTotalBytes ?? 1024 * 1024 * 1024);
    try {
      const parts: Array<{ name: string; bytes: Uint8Array }> = [];
      for (const artifact of spool.artifacts) {
        if (artifact.name !== 'candidate.json' && artifact.name !== 'finder.json') continue;
        if (artifact.size > 32 * 1024 * 1024) throw new Error('CANDIDATE_LIMIT');
        const chunks: Buffer[] = [];
        for await (const chunk of artifact.bytes()) chunks.push(Buffer.from(chunk));
        parts.push({ name: artifact.name, bytes: Buffer.concat(chunks) });
      }
      if (parts.length !== 1) throw new Error('CANDIDATE_MISSING');
      const content = parts[0].bytes;
      if (content.length > 32 * 1024 * 1024) throw new Error('CANDIDATE_LIMIT');
      const revisionEntry = spool.artifacts.find(item => item.name === 'publication-revision.json');
      let revision: V1PublicationRevision | undefined;
      if (revisionEntry) {
        if (revisionEntry.type !== 'report' || revisionEntry.size > 4096) throw new Error('INVALID_REVISION');
        const revisionParts: Buffer[] = [];
        for await (const chunk of revisionEntry.bytes()) revisionParts.push(Buffer.from(chunk));
        const revisionBytes = Buffer.concat(revisionParts);
        if (revisionBytes.length !== revisionEntry.size || sha(revisionBytes) !== revisionEntry.sha256) {
          throw new Error('INVALID_REVISION');
        }
        let value: unknown;
        try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(revisionBytes)); }
        catch { throw new Error('INVALID_REVISION'); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_REVISION');
        const record = value as Partial<V1PublicationRevision>;
        const receipt = spool.artifacts.find(item => item.name === 'receipt.json');
        const refreshedEntry = spool.artifacts.find(item => item.name === 'refreshed-evidence.json');
        if (record.version !== 1 || typeof record.rootManifestHash !== 'string' || !HASH.test(record.rootManifestHash)
          || record.rootManifestHash === manifestHash
          || record.previousRevisionHash !== null && (typeof record.previousRevisionHash !== 'string'
            || !HASH.test(record.previousRevisionHash) || record.previousRevisionHash === manifestHash)
          || typeof record.receiptHash !== 'string' || !HASH.test(record.receiptHash) || record.receiptHash !== receipt?.sha256
          || typeof record.evidenceHash !== 'string' || !HASH.test(record.evidenceHash) || !refreshedEntry
          || typeof record.createdAt !== 'number' || !Number.isSafeInteger(record.createdAt)
          || record.createdAt > (this.deps.now ?? Date.now)()) {
          throw new Error('INVALID_REVISION');
        }
        if (refreshedEntry.size > 64 * 1024 * 1024) throw new Error('INVALID_REVISION');
        const refreshParts: Buffer[] = [];
        for await (const chunk of refreshedEntry.bytes()) refreshParts.push(Buffer.from(chunk));
        const refreshBytes = Buffer.concat(refreshParts);
        if (refreshBytes.length !== refreshedEntry.size || sha(refreshBytes) !== refreshedEntry.sha256) {
          throw new Error('INVALID_REVISION');
        }
        let refresh: unknown;
        try { refresh = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(refreshBytes)); }
        catch { throw new Error('INVALID_REVISION'); }
        if (!refresh || typeof refresh !== 'object' || Array.isArray(refresh)
          || (refresh as { evidenceKey?: unknown }).evidenceKey !== record.evidenceHash) throw new Error('INVALID_REVISION');
        revision = record as V1PublicationRevision;
      }
      const value = decodeFinderArchive(content) as {
        version?: string; candidateFrames?: FinderCandidateFrameDescriptor & { name?: string };
        classification?: string; validation?: string; candidate?: { id?: string; nbaPrediction?: { modelVersion?: string; probabilities?: Record<string, number>; expectedValuePercent?: number } };
        nbaCandidates?: Array<{ id?: string; nbaPrediction?: { modelVersion?: string; probabilities?: Record<string, number>; expectedValuePercent?: number } }>;
        result?: { nbaCandidates?: Array<{ id?: string; nbaPrediction?: { modelVersion?: string; probabilities?: Record<string, number>; expectedValuePercent?: number } }> };
      };
      let pricedCandidates = 0;
      const verifyCandidate = (candidate: { id?: string; nbaPrediction?: {
        modelVersion?: string; probabilities?: Record<string, number> | null; expectedValuePercent?: number | null } | null }) => {
        const prediction = candidate.nbaPrediction;
        if (typeof candidate.id !== 'string' || !prediction || prediction.modelVersion !== 'NBA_MODEL_V1') throw new Error('CANDIDATE_INVALID');
        if (parts[0].name === 'finder.json' && prediction.probabilities === null && prediction.expectedValuePercent === null) return;
        if (!prediction.probabilities || Object.values(prediction.probabilities).some(probability =>
          !Number.isFinite(probability) || probability < 0 || probability > 1)
          || !Number.isFinite(prediction.expectedValuePercent)) throw new Error('CANDIDATE_INVALID');
        pricedCandidates += 1;
      };
      if (value.classification !== 'RESEARCH_ONLY' || value.validation !== 'UNVALIDATED') throw new Error('CANDIDATE_CLASSIFICATION_INVALID');
      let sharedVisit: V1FramedApprovalVisitor | undefined;
      let flight: Promise<void> | undefined;
      let acceptingVisits = true;
      let framedSource: { frames: V1PublicationStreamArtifact; descriptor: FinderCandidateFrameDescriptor } | undefined;
      if (value.version === 'finder-framed-v1') {
        const descriptor = value.candidateFrames;
        const frames = spool.artifacts.find(item => item.name === 'finder-candidates.bin');
        if (parts[0].name !== 'finder.json' || !descriptor || descriptor.name !== 'finder-candidates.bin'
          || !frames || frames.type !== 'records' || frames.size !== descriptor.size || frames.sha256 !== descriptor.sha256
          || !Array.isArray(value.result?.nbaCandidates) || value.result.nbaCandidates.length) throw new Error('CANDIDATE_INVALID');
        framedSource = { frames, descriptor: { ...descriptor } };
        sharedVisit = visit => {
          if (!acceptingVisits || flight || typeof visit !== 'function') throw new Error('CANDIDATE_VISITOR_INVALID');
          flight = visitFinderCandidateFrames(frames.bytes(), framedSource!.descriptor, async candidate => {
            verifyCandidate(candidate);
            await visit(candidate);
          });
          // Approval may fail without awaiting its visitor; still drain it before closing the spool.
          void flight.catch(() => {});
          return flight;
        };
        framedApprovalVisitors.set(sharedVisit, { artifacts: spool.artifacts, descriptor: framedSource.descriptor });
      } else {
        const candidates = value.candidate ? [value.candidate] : value.nbaCandidates ?? value.result?.nbaCandidates;
        if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > 10000) throw new Error('CANDIDATE_INVALID');
        for (const candidate of candidates) verifyCandidate(candidate);
      }
      let approval: V1PublicationApproval & { readback?: Readback };
      try {
        approval = await this.deps.approveArtifacts({ runId, manifestHash, artifacts: spool.artifacts,
          ...(sharedVisit ? { visitFramedCandidates: sharedVisit } : {}) });
      } catch (error) {
        acceptingVisits = false;
        if (flight) await (flight as Promise<void>).catch(() => {});
        throw error;
      }
      acceptingVisits = false;
      if (flight) await (flight as Promise<void>);
      else if (framedSource) await visitFinderCandidateFrames(framedSource.frames.bytes(), framedSource.descriptor, verifyCandidate);
      if (!pricedCandidates) throw new Error('CANDIDATE_INVALID');
      if (!approval || typeof approval.candidateName !== 'string' || !NAME.test(approval.candidateName)
        || !validTime(approval.quoteExpiresAtMs) || !validTime(approval.scheduledTipoffMs) || !validTime(approval.pregameCutoffMs)
        || approval.candidateName !== parts[0].name || approval.pregameCutoffMs > approval.scheduledTipoffMs) throw new Error('INVALID_APPROVAL');
      const deadlineMs = Math.min(approval.pregameCutoffMs, approval.quoteExpiresAtMs - 1, approval.scheduledTipoffMs - 1);
      if (!validTime(deadlineMs)) throw new Error('INVALID_APPROVAL');
      return { binding: { version: 1 as const, runId, manifestHash, candidateName: parts[0].name,
        candidateHash: sha(content), quoteExpiresAtMs: approval.quoteExpiresAtMs, scheduledTipoffMs: approval.scheduledTipoffMs,
        pregameCutoffMs: approval.pregameCutoffMs, deadlineMs }, spool, readback: approval.readback, revision };
    } catch (error) { await spool.close(); throw error; }
  }

  async publish(runId: string, manifestHash: string, lease?: V1RunLeaseOwnership): Promise<'PUBLISHED' | 'EXISTS'> {
    const { binding, spool, revision } = await this.identity(runId, manifestHash);
    try {
      if (revision) throw new Error('REVISION_REQUIRES_APPEND');
      const now = (this.deps.now ?? Date.now)();
      if (!validTime(now) || now > binding.deadlineMs) throw new Error(freshnessFailure(binding, now));
      const result = await this.deps.redis.execute(lease ? V1_DURABLE_PUBLICATION_SCRIPTS.publishFenced : V1_DURABLE_PUBLICATION_SCRIPTS.publish,
        lease ? [...keys(runId), v1RunLeaseKey(runId)] : keys(runId),
        lease ? [manifestHash, JSON.stringify(binding), binding.deadlineMs, lease.owner, lease.epoch]
          : [manifestHash, JSON.stringify(binding), binding.deadlineMs]);
      if (result === 'PUBLISHED' || result === 'EXISTS') return result;
      if (result === 'STALE') throw new Error(freshnessFailure(binding, (this.deps.now ?? Date.now)()));
      throw new Error(typeof result === 'string' ? result : 'INVALID_REDIS_RESULT');
    } finally { await spool.close(); }
  }

  async publishRevision(runId: string, manifestHash: string, lease: V1RunLeaseOwnership): Promise<'APPENDED' | 'EXISTS'> {
    if (!this.deps.registry) throw new Error('REVISION_UNAVAILABLE');
    const identity = await this.identity(runId, manifestHash);
    try {
      const revision = identity.revision;
      if (!revision) throw new Error('INVALID_REVISION');
      const raw = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.get, [keys(runId)[1]], []);
      if (typeof raw !== 'string' || raw === 'NOT_FOUND' || raw === 'INVALID_STATE') throw new Error('PUBLICATION_NOT_FOUND');
      let root: unknown;
      try { root = JSON.parse(raw); } catch { throw new Error('INVALID_STATE'); }
      rejectExpiredStoredBinding(root, runId, (this.deps.now ?? Date.now)(), true);
      const rootBinding = root as V1PublicationBinding;
      if (JSON.stringify(rootBinding) !== raw || rootBinding.manifestHash !== revision.rootManifestHash) {
        throw new Error('INVALID_REVISION');
      }
      const state = await this.deps.registry.read(runId);
      if (!state || state.manifestHash !== rootBinding.manifestHash) throw new Error('INVALID_STATE');
      if (state.headHash === manifestHash) {
        const parent = await this.deps.registry.readRevisionParent(runId, manifestHash);
        if (!parent || parent.manifestHash !== state.manifestHash || parent.headHash !== manifestHash
          || parent.parentHash !== revision.previousRevisionHash) throw new Error('INVALID_REVISION');
        this.assertFresh(identity.binding);
        return 'EXISTS';
      }
      if (revision.previousRevisionHash !== state.headHash) throw new Error('REVISION_CONFLICT');
      this.assertRootQuoteFresh(rootBinding);
      this.assertFresh(identity.binding);
      const result = await this.deps.registry.append(runId, state.headHash, manifestHash, lease);
      const confirmed = await this.deps.registry.read(runId);
      if (!confirmed || confirmed.manifestHash !== state.manifestHash || confirmed.headHash !== manifestHash) {
        throw new Error('REVISION_READBACK_FAILED');
      }
      return result;
    } finally { await identity.spool.close(); }
  }

  async read(runId: string): Promise<V1PublicationBinding | null> {
    return this.withVerifiedRead(runId, async binding => binding);
  }

  async withVerifiedRead<T>(runId: string,
    consume: (binding: V1PublicationBinding, artifacts: V1PublicationStreamArtifact[], readback: Readback | undefined,
      rootBinding: V1PublicationBinding) => Promise<T>): Promise<T | null> {
    const pubKey = keys(runId)[1];
    const raw = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.get, [pubKey], []);
    if (raw === 'NOT_FOUND') return null;
    if (typeof raw !== 'string' || raw === 'INVALID_STATE') throw new Error('INVALID_STATE');
    let existing: unknown;
    try { existing = JSON.parse(raw); } catch { throw new Error('INVALID_STATE'); }
    if (!existing || typeof existing !== 'object' || !('manifestHash' in existing)
      || typeof existing.manifestHash !== 'string') throw new Error('INVALID_STATE');
    const rootBinding = existing as V1PublicationBinding;
    let active: Awaited<ReturnType<typeof this.identity>>;
    let rootEvidenceExpiredAllowed = false;
    if (this.deps.registry) {
      const state = await this.deps.registry.read(runId);
      if (!state || state.manifestHash !== rootBinding.manifestHash) throw new Error('INVALID_STATE');
      if (state.headHash) {
        rejectExpiredStoredBinding(rootBinding, runId, (this.deps.now ?? Date.now)(), true);
        rootEvidenceExpiredAllowed = true;
        active = await this.identity(runId, state.headHash);
        const revision = active.revision;
        const parent = await this.deps.registry.readRevisionParent(runId, state.headHash);
        if (!revision || revision.rootManifestHash !== rootBinding.manifestHash || !parent
          || parent.manifestHash !== state.manifestHash || parent.headHash !== state.headHash
          || parent.parentHash !== revision.previousRevisionHash) {
          await active.spool.close();
          throw new Error('INVALID_REVISION');
        }
      } else {
        rejectExpiredStoredBinding(rootBinding, runId, (this.deps.now ?? Date.now)());
        try { active = await this.identity(runId, rootBinding.manifestHash); }
        catch (error) {
          if (error instanceof Error && error.message === 'NBA_PREPARED_CAPTURE_REQUIRED') {
            rejectExpiredStoredBinding(rootBinding, runId, (this.deps.now ?? Date.now)());
          }
          throw error;
        }
        if (active.revision || JSON.stringify(active.binding) !== raw) {
          await active.spool.close();
          throw new Error('INVALID_STATE');
        }
      }
    } else {
      rejectExpiredStoredBinding(rootBinding, runId, (this.deps.now ?? Date.now)());
      try { active = await this.identity(runId, rootBinding.manifestHash); }
      catch (error) {
        if (error instanceof Error && error.message === 'NBA_PREPARED_CAPTURE_REQUIRED') {
          rejectExpiredStoredBinding(rootBinding, runId, (this.deps.now ?? Date.now)());
        }
        throw error;
      }
      if (JSON.stringify(active.binding) !== raw || active.revision) {
        await active.spool.close();
        throw new Error('INVALID_STATE');
      }
    }
    const { binding, spool, readback } = active;
    try {
      const now = (this.deps.now ?? Date.now)();
      const rootDeadlineMs = rootEvidenceExpiredAllowed
        ? Math.min(rootBinding.quoteExpiresAtMs - 1, rootBinding.scheduledTipoffMs - 1) : rootBinding.deadlineMs;
      if (!validTime(now) || now > binding.deadlineMs) throw new Error(freshnessFailure(binding, now));
      if (now > rootDeadlineMs) throw new Error(freshnessFailure(rootBinding, now));
      const result = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.read, keys(runId),
        [rootBinding.manifestHash, raw, rootBinding.deadlineMs, rootEvidenceExpiredAllowed ? '1' : '0', rootDeadlineMs]);
      if (result !== 'VALID') throw new Error(typeof result === 'string' ? result : 'INVALID_REDIS_RESULT');
      const value = await consume({ ...binding }, spool.artifacts, readback, { ...rootBinding });
      const confirmed = await this.deps.redis.execute(V1_DURABLE_PUBLICATION_SCRIPTS.read, keys(runId),
        [rootBinding.manifestHash, raw, rootBinding.deadlineMs, rootEvidenceExpiredAllowed ? '1' : '0', rootDeadlineMs]);
      if (confirmed === 'STALE') throw new Error(freshnessFailure(rootBinding, (this.deps.now ?? Date.now)()));
      if (confirmed !== 'VALID') throw new Error(typeof confirmed === 'string' ? confirmed : 'INVALID_REDIS_RESULT');
      const completedAt = (this.deps.now ?? Date.now)();
      if (!validTime(completedAt) || completedAt > binding.deadlineMs) {
        throw new Error(freshnessFailure(binding, completedAt));
      }
      if (completedAt > rootDeadlineMs) throw new Error(freshnessFailure(rootBinding, completedAt));
      return value;
    } finally { await spool.close(); }
  }
}