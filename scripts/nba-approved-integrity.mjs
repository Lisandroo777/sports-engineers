import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APPROVED_NBA_RESEARCH_COUNT = 270;
export const LEGACY_NBA_MODEL_REVISION = 'nba-v2-legacy-v1';
export const CALIBRATED_NBA_MODEL_REVISION = 'nba-v2-calibrated-v2-75pct';
export const CALIBRATED_NBA_INVENTORY = 'reports/nba-v2/controlled-run-approval-2026-11-02/proposed-inventory-v4.json';
export const CALIBRATED_NBA_INVENTORY_SHA256 = '56bbbe9f9ae6aa214c05b6fb01358800130c65d75cf3ae94646c9e471e15d59f';
export const CALIBRATED_NBA_INVENTORY_FILES_SHA256 = 'a8acb145f85f407c0eea365545b7c734f545c5aed68e9c5bb806bf036d888ca8';
export const APPROVED_NBA_RESEARCH_FILES_SHA256 = '44a81189db11c0fc7f139bb3006919dd18906da2cfc20e51405a0522086a911f';
export const APPROVED_NBA_RESEARCH_INVENTORY = 'reports/nba-v2/controlled-run-approval-2026-11-02/proposed-inventory-v3.json';
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const digest = content => createHash('sha256').update(content).digest('hex');

export function assertApprovedNBAResearchInventory({ root = ROOT, inventoryPath = resolve(root, APPROVED_NBA_RESEARCH_INVENTORY), read = readFileSync } = {}) {
  const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'));
  if (!Array.isArray(inventory.files) || inventory.files.length !== APPROVED_NBA_RESEARCH_COUNT
    || new Set(inventory.files.map(entry => entry.path)).size !== APPROVED_NBA_RESEARCH_COUNT
    || digest(JSON.stringify(inventory.files)) !== APPROVED_NBA_RESEARCH_FILES_SHA256) {
    throw new Error('Approved NBA research inventory mismatch');
  }
  const failures = [];
  for (const entry of inventory.files) {
    try {
      const actual = digest(read(resolve(root, entry.path)));
      if (actual !== entry.currentSHA256) {
        failures.push(new Error(`Approved NBA research source mismatch: ${entry.path}; expected ${entry.currentSHA256}; actual ${actual}`));
      }
    } catch (cause) {
      failures.push(new Error(`Approved NBA research source unreadable: ${entry.path}`, { cause }));
    }
  }
  if (failures.length) throw new AggregateError(failures, `Approved NBA research integrity failed: ${failures.length}/${APPROVED_NBA_RESEARCH_COUNT} sources`);
  return { checked: APPROVED_NBA_RESEARCH_COUNT, matched: APPROVED_NBA_RESEARCH_COUNT, filesSHA256: APPROVED_NBA_RESEARCH_FILES_SHA256 };
}

export function assertCalibratedNBAResearchInventory({ root = ROOT, read = readFileSync } = {}) {
  const inventoryPath = resolve(root, CALIBRATED_NBA_INVENTORY);
  const inventoryBytes = read(inventoryPath);
  if (digest(inventoryBytes) !== CALIBRATED_NBA_INVENTORY_SHA256) {
    throw new Error(`Calibrated NBA inventory mismatch: ${CALIBRATED_NBA_INVENTORY_SHA256}; actual ${digest(inventoryBytes)}`);
  }
  const inventory = JSON.parse(inventoryBytes.toString('utf8'));
  if (inventory.status !== 'PROPOSED_REQUIRES_EXPLICIT_USER_APPROVAL'
    || inventory.revision !== 4 || inventory.modelRevision !== CALIBRATED_NBA_MODEL_REVISION
    || inventory.legacyModelRevision !== LEGACY_NBA_MODEL_REVISION
    || inventory.proposedCount !== inventory.files.length
    || inventory.proposedFilesSHA256 !== CALIBRATED_NBA_INVENTORY_FILES_SHA256
    || digest(JSON.stringify(inventory.files)) !== inventory.proposedFilesSHA256) {
    throw new Error('Calibrated NBA inventory seal mismatch');
  }
  const failures = [];
  for (const entry of inventory.files) {
    try {
      const actual = digest(read(resolve(root, entry.path)));
      if (actual !== entry.currentSHA256) failures.push(new Error(`Calibrated NBA source mismatch: ${entry.path}; expected ${entry.currentSHA256}; actual ${actual}`));
    } catch (cause) {
      failures.push(new Error(`Calibrated NBA source unreadable: ${entry.path}`, { cause }));
    }
  }
  if (failures.length) throw new AggregateError(failures, `Calibrated NBA inventory failed: ${failures.length}/${inventory.files.length}`);
  return { checked: inventory.files.length, matched: inventory.files.length,
    inventorySHA256: CALIBRATED_NBA_INVENTORY_SHA256, filesSHA256: CALIBRATED_NBA_INVENTORY_FILES_SHA256,
    modelRevision: inventory.modelRevision, legacyModelRevision: inventory.legacyModelRevision };
}

const historicalSources = new Map();
export function approvedNBAResearchParentSources(current, archive, baselineHEAD, { root = ROOT, read = readFileSync } = {}) {
  assertApprovedNBAResearchInventory({ root, read });
  if (baselineHEAD !== '813a394a3b10dc3d0d78215b66b94903a20dce14') throw new Error('Approved NBA research immutable baseline required');
  const git = args => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const baselinePaths = new Set(git(['ls-tree', '-r', '--name-only', baselineHEAD]).trim().split('\n'));
  const inventory = JSON.parse(readFileSync(resolve(root, APPROVED_NBA_RESEARCH_INVENTORY), 'utf8'));
  const inherited = { ...current };
  for (const entry of inventory.files) {
    if (!Object.hasOwn(current, entry.path)) continue;
    if (typeof current[entry.path] !== 'string' || digest(current[entry.path]) !== entry.currentSHA256) {
      throw new Error(`Approved NBA research captured source mismatch: ${entry.path}`);
    }
    if (entry.headSHA256 === null) {
      if (baselinePaths.has(entry.path) || Object.hasOwn(archive, entry.path)) throw new Error(`Unexpected approved NBA research parent: ${entry.path}`);
      delete inherited[entry.path];
      continue;
    }
    const cacheKey = `${root}:${entry.path}:${entry.headSHA256}`;
    if (!historicalSources.has(cacheKey)) {
      const commits = git(['log', '--all', '--format=%H', '--', entry.path]).trim().split('\n').filter(Boolean);
      for (const commit of commits) {
        if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('Approved NBA research immutable source commit required');
        const paths = new Set(git(['ls-tree', '-r', '--name-only', commit, '--', entry.path]).trim().split('\n'));
        if (!paths.has(entry.path)) continue;
        const source = git(['show', `${commit}:${entry.path}`]);
        if (digest(source) === entry.headSHA256) {
          historicalSources.set(cacheKey, source);
          break;
        }
      }
    }
    const source = historicalSources.get(cacheKey);
    if (typeof source !== 'string' || digest(source) !== entry.headSHA256) throw new Error(`Missing approved NBA research historical source: ${entry.path}; expected ${entry.headSHA256}`);
    inherited[entry.path] = source;
  }
  return inherited;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const revision = process.argv.find(arg => arg.startsWith('--model-revision='))?.split('=')[1]
      ?? CALIBRATED_NBA_MODEL_REVISION;
    console.log(JSON.stringify(revision === LEGACY_NBA_MODEL_REVISION
      ? assertApprovedNBAResearchInventory()
      : assertCalibratedNBAResearchInventory(), null, 2));
  } catch (error) {
    console.error(error.message);
    for (const failure of error.errors ?? []) console.error(failure.message);
    process.exitCode = 1;
  }
}