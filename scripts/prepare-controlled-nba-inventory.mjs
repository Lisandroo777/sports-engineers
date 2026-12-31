import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { APPROVED_NBA_RESEARCH_FILES_SHA256, APPROVED_NBA_RESEARCH_INVENTORY } from './nba-approved-integrity.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const digest = value => createHash('sha256').update(value).digest('hex');
const guard = 'scripts/nba-approved-integrity.mjs';

export function collectLocalClosure(entries, workspace = root) {
  const queue = [...entries];
  const files = new Set();
  const externalImports = new Set();
  const unresolved = [];
  const resolveLocal = (from, specifier) => {
    const base = specifier.startsWith('@/') ? resolve(workspace, specifier.slice(2)) : resolve(workspace, dirname(from), specifier);
    const candidates = [base, ...['.ts', '.tsx', '.mjs', '.js', '.json'].map(extension => base + extension),
      ...['index.ts', 'index.tsx', 'index.mjs', 'index.js'].map(name => resolve(base, name))];
    if (/\.js$/.test(base)) candidates.push(base.slice(0, -3) + '.ts');
    const match = candidates.find(path => existsSync(path) && extname(path));
    if (!match) return null;
    const actual = realpathSync(match);
    const local = relative(realpathSync(workspace), actual);
    assert.ok(local && !local.startsWith('..') && !isAbsolute(local) && !local.split('/').includes('node_modules'), 'Local source path escaped workspace');
    return local;
  };
  while (queue.length) {
    const path = queue.shift();
    if (files.has(path) || path === guard) continue;
    const bytes = readFileSync(resolve(workspace, path));
    files.add(path);
    if (!/\.(?:[cm]?js|tsx?)$/.test(path)) continue;
    const source = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
    const add = specifier => {
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) { externalImports.add(specifier); return; }
      const local = resolveLocal(path, specifier);
      if (!local) unresolved.push({ path, specifier, kind: 'UNRESOLVED_LOCAL_IMPORT' });
      else if (local !== guard) queue.push(local);
    };
    const visit = node => {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier
        && ts.isStringLiteralLike(node.moduleSpecifier)) add(node.moduleSpecifier.text);
      if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
        if (node.arguments.length === 1 && ts.isStringLiteralLike(node.arguments[0])) add(node.arguments[0].text);
        else unresolved.push({ path, kind: 'COMPUTED_IMPORT_REQUIRES_MANUAL_REVIEW', expression: node.getText(source).slice(0, 200) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { paths: [...files].sort(), externalImports: [...externalImports].sort(), unresolved };
}

export async function prepareInventory(revision = 1) {
  assert.ok(Number.isSafeInteger(revision) && revision >= 1 && revision <= 100, 'Valid explicit proposal revision required');
  const oldBytes = readFileSync(resolve(root, APPROVED_NBA_RESEARCH_INVENTORY));
  const previous = JSON.parse(oldBytes);
  assert.equal(digest(JSON.stringify(previous.files)), APPROVED_NBA_RESEARCH_FILES_SHA256);
  const roots = [...previous.files.map(entry => entry.path), 'scripts/run-controlled-nba-research.mjs',
    'scripts/run-controlled-nba-research.test.mjs', 'scripts/verify-nba-seasonal-research.mjs',
    'app/ai/page.tsx', 'components/NBAPresentationCards.test.tsx', 'components/researchRecovery.test.ts',
    'components/nbaDeliveryPaging.browser.test.mjs', 'lib/nba/researchDelivery.test.ts',
    'lib/ai/agent/fullSlateBatching.test.ts', 'lib/nba/stats.missing.test.ts',
    'scripts/prepare-controlled-nba-inventory.mjs', 'scripts/prepare-controlled-nba-inventory.test.mjs',
    'scripts/nba-approved-integrity.mjs', 'scripts/nba-approved-integrity.test.mjs',
    'app/layout.tsx', 'app/globals.css', 'next-env.d.ts', 'postcss.config.mjs', 'eslint.config.mjs',
    'scripts/verify-nba-bridge-deployment-config.mjs', 'scripts/verify-nba-bridge-deployment-config.test.mjs',
    'scripts/verify-nba-player-model-manifest.mjs', 'scripts/nba-approved-integrity.mjs',
    'scripts/nba-approved-integrity.test.mjs', 'lib/nba/prospectiveLedger/modelRevision.ts',
    'lib/nba/prospectiveLedger/core.ts', 'lib/nba/prospectiveLedger/capture.ts',
    'lib/nba/prospectiveLedger/redisStore.ts', 'lib/nba/prospectiveLedger/statisticalGrading.ts',
    'lib/nba/prospectiveLedger/statisticalGradeProcess.ts', 'lib/nba/prospectiveLedger/coordinatorIntegration.ts',
    'reports/nba-v2/prospective-freeze-v2-calibrated-2026-12-30.json',
    'package.json', 'package-lock.json', 'next.config.ts'];
  const closure = collectLocalClosure(roots);
  if (!closure.paths.includes('scripts/nba-approved-integrity.mjs')) closure.paths.push('scripts/nba-approved-integrity.mjs');
  const priorByPath = new Map(previous.files.map(entry => [entry.path, entry]));
  for (const entry of previous.files) {
    if (entry.path === 'lib/nba/prediction/v2/earlySeason.ts') {
      assert.ok(entry.currentSHA256 === '7ef116fc0238897c9637b811f43103d71bb28cb1b4c6b4c4cdc3397da7d701f7'
        || entry.currentSHA256 === '7f18d333cd5ec38bab011c91790ccd5af892597950fa6078b8c0fd9f36f50aed',
      'Approved inventory model revision is neither legacy nor calibrated');
    }
  }
  const files = closure.paths.map(path => {
    const old = priorByPath.get(path);
    return { ...(old ?? { path, existingPin: null, headSHA256: null, inExistingProtectedInventory: false }),
      currentSHA256: digest(readFileSync(resolve(root, path))) };
  });
  const changes = files.filter(entry => priorByPath.has(entry.path)
    && priorByPath.get(entry.path).currentSHA256 !== entry.currentSHA256)
    .map(entry => ({ path: entry.path, previousApprovedSHA256: priorByPath.get(entry.path).currentSHA256,
      proposedSHA256: entry.currentSHA256 }));
  const calibratedFreezePath = 'reports/nba-v2/prospective-freeze-v2-calibrated-2026-12-30.json';
  const legacyFreezePath = 'reports/nba-v2/prospective-freeze-v1.json';
  const calibratedFreeze = JSON.parse(readFileSync(resolve(root, calibratedFreezePath), 'utf8'));
  const legacyFreeze = JSON.parse(readFileSync(resolve(root, legacyFreezePath), 'utf8'));
  assert.equal(calibratedFreeze.modelRevision, 'nba-v2-calibrated-v2-75pct');
  assert.equal(digest(readFileSync(resolve(root, calibratedFreeze.predictionLogic.file))), calibratedFreeze.predictionLogic.sha256);
  assert.equal(legacyFreeze.freezeVersion, 'nba-v2-prospective-freeze-v1');
  assert.equal(legacyFreeze.predictionLogic.sha256, '7ef116fc0238897c9637b811f43103d71bb28cb1b4c6b4c4cdc3397da7d701f7');
  assert.equal(legacyFreeze.freezeVersion, 'nba-v2-prospective-freeze-v1');
  const requiredBuildFiles = [
    'scripts/verify-nba-bridge-deployment-config.mjs',
    'scripts/verify-nba-player-model-manifest.mjs',
    'scripts/nba-approved-integrity.mjs',
    'package.json',
  ];
  for (const path of requiredBuildFiles) {
    if (!files.some(entry => entry.path === path)) throw new Error(`Deployment inventory missing required build file: ${path}`);
  }
  const proposalDirectory = 'reports/nba-v2/controlled-run-approval-2026-11-02';
  const snapshotRoot = `${proposalDirectory}/source-snapshots-v${revision}`;
  const manifest = { schemaVersion: 'nba-controlled-source-inventory-proposal/1', revision,
    status: 'PROPOSED_REQUIRES_EXPLICIT_USER_APPROVAL',
    modelRevision: 'nba-v2-calibrated-v2-75pct',
    legacyModelRevision: 'nba-v2-legacy-v1',
    freezeIdentity: calibratedFreezePath,
    createdAt: new Date().toISOString(), approved: false, executionAuthorized: false, publishable: false,
    canonicalWorkspace: root, previousInventory: { path: APPROVED_NBA_RESEARCH_INVENTORY,
      sha256: digest(oldBytes), filesSHA256: APPROVED_NBA_RESEARCH_FILES_SHA256, count: previous.files.length },
    proposedCount: files.length, proposedFilesSHA256: digest(JSON.stringify(files)), changes,
    additions: files.filter(entry => !priorByPath.has(entry.path)).map(entry => entry.path), files,
    sourceSnapshots: files.map(entry => ({ path: entry.path, sha256: entry.currentSHA256,
      snapshot: `${snapshotRoot}/${entry.path}.source` })),
    coverage: { method: 'TypeScript AST static local-import/export and literal dynamic-import closure from retained inventory, controlled launcher, loader and canonical integration test roots.',
      externalImports: closure.externalImports, unresolved: closure.unresolved,
      limitations: ['Source closure is not a complete security audit of dependencies or arbitrary runtime-generated module paths.',
        'External package versions/lockfile are pinned as local source artifacts; installed dependency bytes and Node/Vercel CLI binaries are not reproduced here.',
        'Five exact prior-approved current source snapshots were not recovered. Current-code review is not proof of byte-for-byte safeguard equivalence.'],
      bootstrapGate: { path: guard, currentSHA256: digest(readFileSync(resolve(root, guard))), includedInFiles: false,
        reason: 'Gate pins cannot include their own changed digest without a self-reference. Gate code stays unchanged now.',
        activationAfterApprovalOnly: 'Update only inventory-path/count/digest declarations to the explicitly approved proposed file list. Preserve guard logic, historical inventory bytes and model freeze; verify before any credential prompt. Any other gate logic change needs separate review.' } },
    review: { level: 'Same-agent code review and offline regressions; not independent model authorization',
      fixes: ['Canonical plan-hash consumption independent of copied proposal paths.',
        'No-follow output paths and directory/file identity checks; failed storage responses stop all subsequent requests.',
        'Approved selected-game scope filters cached presentation and saved research pools.',
        'Distinct actual supporting categories survive compaction/paging without ranking tie-order drift.',
        'Signed plusMinus retained while blank, malformed and negative counting stats remain rejected.'],
      safeguards: ['One game, at most one paid request and six credits, no retries or recurring refresh.',
        'Real production bearer authority, matching plan hash, unexpired scope and fresh preflight/ledger required.',
        'No publication authorization changes; research-only values never become validated probability or EV.',
        'Frozen model and publication policy hashes unchanged.'],
      residualLimits: ['Trusted local filesystem ownership required; path-based Node APIs cannot eliminate every malicious concurrent ancestor swap.',
        'No live paid acquisition was repeated in preparation. External provider and source availability remain runtime dependencies.'] },
    activation: { enabled: false, userApprovalRequired: true, paidApprovalSeparate: true, deploymentApproved: false } };
  const directory = resolve(root, proposalDirectory);
  await mkdir(directory, { recursive: true });
  const filename = revision === 1 ? 'proposed-inventory' : `proposed-inventory-v${revision}`;
  assert.ok(!existsSync(resolve(directory, `${filename}.json`)), 'Proposal revision already exists; choose a fresh revision');
  for (const entry of manifest.sourceSnapshots) {
    const snapshot = resolve(root, entry.snapshot);
    await mkdir(dirname(snapshot), { recursive: true });
    const bytes = readFileSync(resolve(root, entry.path));
    assert.equal(digest(bytes), entry.sha256, 'Source changed during proposal capture');
    await writeFile(snapshot, bytes, { flag: 'wx' });
  }
  const serialized = JSON.stringify(manifest, null, 2);
  await writeFile(resolve(directory, `${filename}.json`), serialized, { flag: 'wx' });
  await writeFile(resolve(directory, `${filename}.sha256`), digest(serialized) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ status: manifest.status, count: files.length, changes: changes.length,
    additions: manifest.additions.length, unresolved: closure.unresolved, filesSHA256: manifest.proposedFilesSHA256,
    inventorySHA256: digest(serialized), inventory: `${proposalDirectory}/${filename}.json`,
    approvedInventoryUnchanged: digest(readFileSync(resolve(root, APPROVED_NBA_RESEARCH_INVENTORY))) === digest(oldBytes) }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert.ok(args.length <= 1 && (!args.length || /^--revision=\d+$/.test(args[0])), 'Only an explicit revision is accepted');
  await prepareInventory(args.length ? Number(args[0].split('=')[1]) : 1);
}