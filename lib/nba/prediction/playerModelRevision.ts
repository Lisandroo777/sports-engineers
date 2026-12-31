import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { NBAProjectionInput, NBAProjectionResult } from './types';
import { NBA_PLAYER_MODEL_SOURCE_FILES, NBA_PLAYER_MODEL_SOURCE_HASH } from './playerModelRevisionManifest';
import { NBA_PLAYER_MODEL_REVISION } from './version';

// A family name is not a revision. Missing identity is LEGACY_UNSCOPED, never R2.
export { NBA_PLAYER_MODEL_REVISION } from './version';
// Explicit dependencies for the existing transitive freeze scanner (no runtime execution).
export type { NBAPlayerRevisionUsePurpose } from './playerProjectionEvidence';
export type { ProvisionalModelEstimate } from '../provisionalEstimates';
export interface NBAPlayerModelIdentity {
  revision: typeof NBA_PLAYER_MODEL_REVISION;
  sourceHash: string;
  runtimeHash: string;
}
export interface NBAPlayerModelBinding extends NBAPlayerModelIdentity {
  inputHash: string;
  outputHash: string;
}

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('PLAYER_MODEL_NONFINITE_BINDING');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`).join(',')}}`;
}
export function playerModelDigest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const sourceBytesByPath = new Map<string, { bytes: Buffer; hash: string }>();
const modelIdentityScope = new AsyncLocalStorage<NBAPlayerModelIdentity>();
let issuedIdentity: NBAPlayerModelIdentity | undefined;
let sourceManifestVerified = false;
// Read-only source closure: no caller-supplied path, manifest, or hash is trusted.
function readCurrentNBAPlayerModelIdentity(): NBAPlayerModelIdentity {
  const runtimeHash = playerModelDigest({ node: process.versions.node, v8: process.versions.v8 });
  if (process.env.NODE_ENV === 'production') {
    return { revision: NBA_PLAYER_MODEL_REVISION, sourceHash: NBA_PLAYER_MODEL_SOURCE_HASH, runtimeHash };
  }

  const visited: Array<[string, string]> = [];
  for (const source of NBA_PLAYER_MODEL_SOURCE_FILES) {
    const path = resolve(root, source.path);
    const key = relative(root, path).split(sep).join('/');
    if (key.startsWith('../') || realpathSync(path) !== path) throw new Error('PLAYER_MODEL_SOURCE_SCOPE');
    const bytes = readFileSync(path);
    // Always re-read and validate paths. Reuse a digest only after exact byte equality,
    // never from mtime/size, a timer, or a watcher (which could miss same-size drift).
    const previous = sourceBytesByPath.get(path);
    const hash = previous && bytes.equals(previous.bytes) ? previous.hash : createHash('sha256').update(bytes).digest('hex');
    sourceBytesByPath.set(path, { bytes, hash });
    if (hash !== source.sha256) visited.push([key, hash]);
    else visited.push([key, source.sha256]);
  }
  const sourceHash = playerModelDigest(visited.sort(([a], [b]) => a.localeCompare(b)));
  if (!sourceManifestVerified) {
    if (sourceHash !== NBA_PLAYER_MODEL_SOURCE_HASH) throw new Error('PLAYER_MODEL_SOURCE_MANIFEST_MISMATCH');
    sourceManifestVerified = true;
  }
  return { revision: NBA_PLAYER_MODEL_REVISION,
    sourceHash, runtimeHash };
}

export function currentNBAPlayerModelIdentity(): NBAPlayerModelIdentity {
  return modelIdentityScope.getStore() ?? readCurrentNBAPlayerModelIdentity();
}

export async function withNBAPlayerModelIdentityScope<T>(operation: () => Promise<T>): Promise<T> {
  if (modelIdentityScope.getStore()) return operation();
  const identity = readCurrentNBAPlayerModelIdentity();
  return modelIdentityScope.run(identity, async () => {
    const result = await operation();
    const verifiedIdentity = readCurrentNBAPlayerModelIdentity();
    if (playerModelDigest(verifiedIdentity) !== playerModelDigest(identity)) {
      throw new Error('PLAYER_MODEL_SOURCE_CHANGED_RESTART_REQUIRED');
    }
    return result;
  });
}

export function bindNBAPlayerProjection(input: NBAProjectionInput, output: NBAProjectionResult): NBAProjectionResult {
  const identity = currentNBAPlayerModelIdentity();
  if (issuedIdentity && playerModelDigest(identity) !== playerModelDigest(issuedIdentity)) {
    throw new Error('PLAYER_MODEL_SOURCE_CHANGED_RESTART_REQUIRED');
  }
  issuedIdentity ??= identity;
  const { modelBinding: _binding, ...payload } = output;
  void _binding;
  return { ...payload, modelBinding: { ...identity,
    // Bind the effective clock even when the caller omitted evaluatedAt.
    inputHash: playerModelDigest({ ...input, evaluatedAt: output.evaluatedAt }), outputHash: playerModelDigest(payload) } };
}

// Local consistency + exact revision/source/runtime scope, not signature authentication.
export function nbaPlayerProjectionBindingReasons(input: NBAProjectionInput, output: NBAProjectionResult): string[] {
  if (!output.modelBinding) return ['PLAYER_MODEL_LEGACY_UNSCOPED'];
  try {
    const current = currentNBAPlayerModelIdentity();
    const binding = output.modelBinding;
    const { modelBinding: _binding, ...payload } = output;
    void _binding;
    if (binding.revision !== current.revision || binding.sourceHash !== current.sourceHash
      || binding.runtimeHash !== current.runtimeHash) return ['PLAYER_MODEL_REVISION_OR_SOURCE_MISMATCH'];
    if (input.evaluatedAt != null && Date.parse(input.evaluatedAt) !== Date.parse(output.evaluatedAt ?? '')) {
      return ['PLAYER_MODEL_INPUT_OR_OUTPUT_MISMATCH'];
    }
    if (binding.inputHash !== playerModelDigest({ ...input, evaluatedAt: output.evaluatedAt })
      || binding.outputHash !== playerModelDigest(payload)) {
      return ['PLAYER_MODEL_INPUT_OR_OUTPUT_MISMATCH'];
    }
    return [];
  } catch {
    return ['PLAYER_MODEL_SOURCE_VERIFICATION_UNAVAILABLE'];
  }
}
