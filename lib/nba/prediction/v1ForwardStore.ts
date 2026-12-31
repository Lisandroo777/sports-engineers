import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { builtinModules } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { prepareV1Admission, type V1AdmissionArtifact, type V1AdmissionVerification } from './v1Admission';
import { evaluateV1Acceptance, type V1AcceptanceInput } from './v1Acceptance';
import { exact, forwardDiagnostics, forwardHash, insist, prepareForwardPrediction, prepareForwardSettlement, timestamp,
  validateRegistration, verifyForwardPrediction, type ForwardPrediction, type ForwardRef, type ForwardRegistration } from './v1Forward';

const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const roots = ['lib/nba/prediction/engine.ts', 'lib/nba/prediction/types.ts', 'lib/nba/prediction/validation.ts',
  'lib/nba/prediction/v1Forward.ts', 'lib/nba/prediction/v1ForwardStore.ts',
  'scripts/nba-v1-forward.mjs', 'scripts/nba-v1-forward-loader.mjs'];
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function directory(path: string, create = false) {
  const absolute = resolve(path);
  let current: string = sep;
  for (const part of absolute.split(sep).filter(Boolean)) {
    current = join(current, part);
    if (create && !existsSync(current)) mkdirSync(current);
    insist(lstatSync(current).isDirectory() && !lstatSync(current).isSymbolicLink(), 'Symlink/non-directory denied');
  }
  return absolute;
}

function local(root: string, path: string) {
  insist(typeof path === 'string' && path.length > 0 && !isAbsolute(path)
    && !path.split('/').some(part => part === '..' || part === '' || part === '.') && !path.includes('\\'), 'Relative local path required');
  const target = resolve(root, path);
  insist(!relative(root, target).startsWith('..'), 'Path escape denied');
  directory(dirname(target));
  return target;
}

function readBytes(root: string, path: string) {
  const target = local(root, path);
  const descriptor = openSync(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(descriptor);
    insist(stat.isFile() && stat.nlink === 1 && stat.size <= 16 * 1024 * 1024, 'Only bounded regular unlinked-source files allowed');
    return readFileSync(descriptor);
  } finally { closeSync(descriptor); }
}

function exclusive(root: string, path: string, bytes: Buffer) {
  directory(dirname(resolve(root, path)), true);
  const target = local(root, path);
  const descriptor = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
  try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); } finally { closeSync(descriptor); }
}

export function readForwardJSON(root: string, path: string): unknown {
  return JSON.parse(readBytes(directory(root), path).toString('utf8'));
}

export function forwardSourceClosure() {
  const visited = new Map<string, Buffer>();
  function visit(path: string) {
    if (visited.has(path)) return;
    const bytes = readBytes(sourceRoot, path);
    visited.set(path, bytes);
    const tree = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
    for (const statement of tree.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier)) continue;
      const name = specifier.text;
      const typeOnly = ts.isImportDeclaration(statement) ? statement.importClause?.isTypeOnly : statement.isTypeOnly;
      if (!name.startsWith('.')) {
        insist(typeOnly || name === 'typescript' || builtinModules.includes(name.replace(/^node:/, '')), `Unfrozen external runtime dependency: ${name}`);
        continue;
      }
      const base = resolve(sourceRoot, dirname(path), name);
      const found = [base, `${base}.ts`, join(base, 'index.ts')].find(candidate => existsSync(candidate) && lstatSync(candidate).isFile());
      insist(found, `Unresolved model dependency: ${name}`);
      visit(relative(sourceRoot, found).split(sep).join('/'));
    }
  }
  roots.forEach(visit);
  return [...visited].sort(([first], [second]) => first.localeCompare(second))
    .map(([path, bytes]) => ({ path, sha256: sha(bytes), bytes }));
}

interface Manifest {
  schemaVersion: 1; createdAt: string; registration: ForwardRegistration;
  runtime: { node: string; typescript: string }; sources: { path: string; sha256: string }[];
}

export type V1ForwardAdmissionConfig = Omit<V1AdmissionVerification, 'readReceiptBytes'>;
export type V1ForwardAdmissionRequest = Pick<V1AdmissionArtifact, 'settlementHash' | 'registration' | 'review' | 'sources' | 'twoSidedQuote'>
  & { predictionHash: string };
export type V1ForwardEvaluationOptions = Pick<V1AcceptanceInput, 'coverage' | 'modelHash' | 'calibratorHash' | 'selectionPolicyHash' | 'datasetKind'>;

function externalAdmissionConfig(config: V1ForwardAdmissionConfig) {
  exact(config, ['trust', 'operator']);
  insist(Array.isArray(config.trust), 'External reviewer trust configuration required');
  exact(config.operator, ['id', 'publicKeys']);
  insist(typeof config.operator.id === 'string' && config.operator.id.trim().length > 0
    && Array.isArray(config.operator.publicKeys) && config.operator.publicKeys.length > 0
    && config.operator.publicKeys.every(key => typeof key === 'string' && key.length > 0), 'External operator identity and public keys required');
}

export class V1ForwardStore {
  private store: string;
  private receiptRoot: string;

  constructor(store: string, receiptRoot: string) {
    this.store = resolve(store);
    this.receiptRoot = directory(receiptRoot);
  }

  freeze(raw: unknown) {
    const now = Date.now();
    const registration = validateRegistration(raw);
    insist(now < timestamp(registration.windowStart), 'Freeze must precede the collection window');
    const closure = forwardSourceClosure();
    const manifest: Manifest = { schemaVersion: 1, createdAt: new Date(now).toISOString(), registration,
      runtime: { node: process.versions.node, typescript: ts.version },
      sources: closure.map(({ path, sha256 }) => ({ path, sha256 })) };
    const hash = forwardHash(manifest);
    for (const entry of closure) this.blob(entry.bytes);
    insist(Date.now() < timestamp(registration.windowStart), 'Freeze became late');
    exclusive(this.store, `freezes/${hash}/manifest.json`, Buffer.from(JSON.stringify(manifest)));
    return { manifestHash: hash, manifest, admission: 'NOT_ADMITTED', approval: 'EXTERNAL_PENDING' };
  }

  manifest(hash: string): Manifest {
    insist(validHash(hash), 'Invalid manifest hash');
    const bytes = readBytes(this.store, `freezes/${hash}/manifest.json`);
    insist(sha(bytes) === hash, 'Manifest bytes hash mismatch');
    const manifest = JSON.parse(bytes.toString('utf8')) as Manifest;
    exact(manifest, ['schemaVersion', 'createdAt', 'registration', 'runtime', 'sources']);
    insist(manifest.schemaVersion === 1, 'Invalid manifest schema');
    validateRegistration(manifest.registration);
    insist(timestamp(manifest.createdAt) < timestamp(manifest.registration.windowStart), 'Freeze does not precede window');
    insist(forwardHash(manifest.runtime) === forwardHash({ node: process.versions.node, typescript: ts.version }), 'Runtime drift');
    const current = forwardSourceClosure();
    insist(forwardHash(manifest.sources) === forwardHash(current.map(({ path, sha256 }) => ({ path, sha256 }))), 'Source closure drift or omission');
    for (const source of manifest.sources) this.savedBlob(source.sha256);
    return manifest;
  }

  private blob(bytes: Buffer) {
    const hash = sha(bytes);
    const path = `blobs/${hash}`;
    if (existsSync(resolve(this.store, path))) insist(sha(readBytes(this.store, path)) === hash, 'Existing blob corrupted');
    else exclusive(this.store, path, bytes);
    return hash;
  }

  private savedBlob(hash: string) {
    insist(validHash(hash), 'Invalid blob hash');
    const bytes = readBytes(this.store, `blobs/${hash}`);
    insist(sha(bytes) === hash, 'Saved source bytes hash mismatch');
    return bytes;
  }

  private reader(pending: Map<string, Buffer>) {
    return (ref: ForwardRef) => {
      const bytes = readBytes(this.receiptRoot, ref.path);
      insist(sha(bytes) === ref.sha256, 'Local receipt bytes hash mismatch');
      pending.set(ref.sha256, bytes);
      return JSON.parse(bytes.toString('utf8'));
    };
  }

  check(raw: unknown) {
    exact(raw, ['schemaVersion', 'manifestHash', 'input', 'contract', 'receipts']);
    insist(validHash(raw.manifestHash), 'Manifest hash required');
    const manifest = this.manifest(raw.manifestHash);
    const pending = new Map<string, Buffer>();
    const prediction = prepareForwardPrediction(raw, manifest.registration, this.reader(pending));
    insist(!existsSync(join(this.store, `decisions/${prediction.decisionKey}`)), 'Duplicate contract decision');
    return prediction;
  }

  capture(raw: unknown) {
    exact(raw, ['schemaVersion', 'manifestHash', 'input', 'contract', 'receipts']);
    insist(validHash(raw.manifestHash), 'Manifest hash required');
    const manifest = this.manifest(raw.manifestHash);
    const pending = new Map<string, Buffer>();
    const prediction = prepareForwardPrediction(raw, manifest.registration, this.reader(pending));
    insist(Date.now() < timestamp(prediction.original.input.targetTipoff), 'Capture became late');
    const hash = forwardHash(prediction);
    exclusive(this.store, `decisions/${prediction.decisionKey}`, Buffer.from(hash));
    for (const bytes of pending.values()) this.blob(bytes);
    insist(Date.now() < timestamp(prediction.original.input.targetTipoff), 'Capture became late');
    exclusive(this.store, `predictions/${hash}/prediction.json`, Buffer.from(JSON.stringify(prediction)));
    return { predictionHash: hash, prediction };
  }

  prediction(hash: string) {
    insist(validHash(hash), 'Invalid prediction hash');
    const bytes = readBytes(this.store, `predictions/${hash}/prediction.json`);
    insist(sha(bytes) === hash, 'Prediction bytes hash mismatch');
    const prediction = JSON.parse(bytes.toString('utf8')) as ForwardPrediction;
    insist(validHash(prediction.decisionKey), 'Invalid decision key');
    insist(readBytes(this.store, `decisions/${prediction.decisionKey}`).toString('utf8') === hash, 'Decision reservation mismatch');
    const manifest = this.manifest(prediction.manifestHash);
    insist(timestamp(prediction.predictedAt) >= timestamp(manifest.registration.windowStart)
      && timestamp(prediction.predictedAt) <= Date.now(), 'Prediction outside clock/window');
    return verifyForwardPrediction(prediction, manifest.registration, ref => JSON.parse(this.savedBlob(ref.sha256).toString('utf8')));
  }

  settle(raw: unknown) {
    exact(raw, ['schemaVersion', 'predictionHash', 'receipt']);
    insist(validHash(raw.predictionHash), 'Invalid prediction hash');
    const prediction = this.prediction(raw.predictionHash);
    const pending = new Map<string, Buffer>();
    const settlement = prepareForwardSettlement(raw, prediction, raw.predictionHash, this.reader(pending));
    const hash = forwardHash(settlement);
    exclusive(this.store, `settlement-decisions/${raw.predictionHash}`, Buffer.from(hash));
    for (const bytes of pending.values()) this.blob(bytes);
    exclusive(this.store, `settlements/${hash}/settlement.json`, Buffer.from(JSON.stringify(settlement)));
    return { settlementHash: hash, settlement };
  }

  private settlement(predictionHash: string, settlementHash: string, prediction: ForwardPrediction) {
    insist(validHash(settlementHash), 'Invalid settlement hash');
    insist(readBytes(this.store, `settlement-decisions/${predictionHash}`).toString('utf8') === settlementHash,
      'Settlement reservation mismatch');
    const bytes = readBytes(this.store, `settlements/${settlementHash}/settlement.json`);
    insist(sha(bytes) === settlementHash, 'Settlement bytes hash mismatch');
    const settlement = JSON.parse(bytes.toString('utf8')) as ReturnType<typeof prepareForwardSettlement>;
    insist(settlement.predictionHash === predictionHash && timestamp(settlement.settledAt) <= Date.now(), 'Settlement linkage/clock mismatch');
    const replay = prepareForwardSettlement(settlement.original, prediction, predictionHash,
      ref => JSON.parse(this.savedBlob(ref.sha256).toString('utf8')));
    insist(forwardHash({ ...replay, settledAt: settlement.settledAt }) === settlementHash, 'Settlement replay mismatch');
    insist(timestamp(settlement.finalReceipt.knownAt) <= timestamp(settlement.settledAt), 'Settlement preceded original knowledge');
    return settlement;
  }

  private admissionOriginals(predictionHash: string, settlementHash: string) {
    const prediction = this.prediction(predictionHash);
    const settlement = this.settlement(predictionHash, settlementHash, prediction);
    const originalRegistration = this.manifest(prediction.manifestHash).registration;
    return { prediction, settlement, originalRegistration };
  }

  admit(raw: unknown, config: V1ForwardAdmissionConfig) {
    externalAdmissionConfig(config);
    insist(raw !== null && typeof raw === 'object', 'Admission request required');
    const full = 'prediction' in raw;
    exact(raw, full ? ['prediction', 'settlement', 'settlementHash', 'originalRegistration', 'registration', 'review', 'sources', 'twoSidedQuote']
      : ['predictionHash', 'settlementHash', 'registration', 'review', 'sources', 'twoSidedQuote']);
    const request = raw as unknown as V1ForwardAdmissionRequest & V1AdmissionArtifact;
    const predictionHash = full ? forwardHash(request.prediction) : request.predictionHash;
    const originals = this.admissionOriginals(predictionHash, request.settlementHash);
    if (full) insist(forwardHash({ prediction: request.prediction, settlement: request.settlement,
      originalRegistration: request.originalRegistration }) === forwardHash(originals), 'Admission originals mismatch');
    const originalRefs = [...Object.values(originals.prediction.original.receipts), originals.settlement.original.receipt as ForwardRef];
    const pending = new Map<string, Buffer>();
    const prepared = prepareV1Admission({ ...originals, settlementHash: request.settlementHash,
      registration: request.registration, review: request.review, sources: request.sources, twoSidedQuote: request.twoSidedQuote,
      trust: config.trust, operator: config.operator, readReceiptBytes: ref => {
        const bytes = originalRefs.some(original => forwardHash(original) === forwardHash(ref))
          ? this.savedBlob(ref.sha256) : readBytes(this.receiptRoot, ref.path);
        insist(sha(bytes) === ref.sha256, 'Local receipt bytes hash mismatch');
        pending.set(ref.sha256, bytes);
        return bytes;
      } });
    const artifactBytes = Buffer.from(JSON.stringify(prepared.artifact));
    const rowBytes = Buffer.from(JSON.stringify(prepared.row));
    const record = { predictionHash, artifactHash: sha(artifactBytes), rowHash: sha(rowBytes) };
    const admissionHash = forwardHash(record);
    exclusive(this.store, `admission-decisions/${predictionHash}`, Buffer.from(admissionHash));
    for (const bytes of pending.values()) this.blob(bytes);
    this.blob(artifactBytes); this.blob(rowBytes);
    exclusive(this.store, `admissions/${admissionHash}/admission.json`, Buffer.from(JSON.stringify(record)));
    return { admissionHash, ...prepared };
  }

  admissions(config: V1ForwardAdmissionConfig) {
    externalAdmissionConfig(config);
    const path = join(this.store, 'admission-decisions');
    const hashes = existsSync(path) ? readdirSync(directory(path)).sort() : [];
    return hashes.map(predictionHash => {
      insist(validHash(predictionHash), 'Invalid admission prediction hash');
      const admissionHash = readBytes(this.store, `admission-decisions/${predictionHash}`).toString('utf8');
      insist(validHash(admissionHash), 'Invalid admission hash');
      const bytes = readBytes(this.store, `admissions/${admissionHash}/admission.json`);
      insist(sha(bytes) === admissionHash, 'Admission record bytes hash mismatch');
      const record = JSON.parse(bytes.toString('utf8'));
      exact(record, ['predictionHash', 'artifactHash', 'rowHash']);
      insist(record.predictionHash === predictionHash, 'Admission reservation mismatch');
      insist(validHash(record.artifactHash) && validHash(record.rowHash), 'Invalid admission artifact/row hash');
      const artifact = JSON.parse(this.savedBlob(record.artifactHash).toString('utf8')) as V1AdmissionArtifact;
      exact(artifact, ['prediction', 'settlement', 'settlementHash', 'originalRegistration', 'registration', 'review', 'sources', 'twoSidedQuote']);
      const originals = this.admissionOriginals(predictionHash, artifact.settlementHash);
      insist(forwardHash({ prediction: artifact.prediction, settlement: artifact.settlement,
        originalRegistration: artifact.originalRegistration }) === forwardHash(originals), 'Admission originals mismatch');
      const prepared = prepareV1Admission({ ...artifact, trust: config.trust, operator: config.operator,
        readReceiptBytes: ref => this.savedBlob(ref.sha256) });
      insist(this.savedBlob(record.rowHash).equals(Buffer.from(JSON.stringify(prepared.row))), 'Admission row replay mismatch');
      return { admissionHash, ...prepared };
    });
  }

  evaluate(config: V1ForwardAdmissionConfig, options: V1ForwardEvaluationOptions) {
    exact(options, ['coverage', 'modelHash', 'calibratorHash', 'selectionPolicyHash', 'datasetKind']);
    const verified = this.admissions(config);
    const rows = verified.map(entry => entry.row);
    return evaluateV1Acceptance({ coverage: options.coverage, modelHash: options.modelHash, calibratorHash: options.calibratorHash,
      selectionPolicyHash: options.selectionPolicyHash, datasetKind: options.datasetKind, rows,
      verifyAdmission: candidate => rows.some(row => row === candidate) });
  }

  diagnostics() {
    const hashes = existsSync(join(this.store, 'predictions')) ? readdirSync(directory(join(this.store, 'predictions'))) : [];
    const predictions = hashes.map(hash => this.prediction(hash));
    const settlements: ReturnType<typeof prepareForwardSettlement>[] = [];
    for (const hash of hashes) {
      const path = `settlement-decisions/${hash}`;
      if (!existsSync(join(this.store, path))) continue;
      const settlementHash = readBytes(this.store, path).toString('utf8');
      const prediction = predictions.find(entry => forwardHash(entry) === hash)!;
      settlements.push(this.settlement(hash, settlementHash, prediction));
    }
    return forwardDiagnostics(predictions, settlements);
  }
}