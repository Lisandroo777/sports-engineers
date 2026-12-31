import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifestPath = resolve(root, 'lib/nba/prediction/playerModelRevisionManifest.ts');
const roots = [
  'lib/nba/prediction/engine.ts',
  'lib/nba/prediction/validation.ts',
  'lib/nba/prediction/playerProjectionEvidence.ts',
  'lib/nba/provisionalEstimates.ts',
];
const visited = new Map();

function visit(path) {
  if (path === manifestPath) return;
  const key = relative(root, path).split(sep).join('/');
  if (key.startsWith('../') || realpathSync(path) !== path) throw new Error('PLAYER_MODEL_SOURCE_SCOPE');
  if (visited.has(key)) return;
  const bytes = readFileSync(path);
  visited.set(key, createHash('sha256').update(bytes).digest('hex'));
  const tree = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest, true);
  function walk(node) {
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      throw new Error('PLAYER_MODEL_DYNAMIC_DEPENDENCY');
    }
    ts.forEachChild(node, walk);
  }
  walk(tree);
  for (const statement of tree.statements) {
    if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!specifier || !ts.isStringLiteral(specifier)) continue;
    const name = specifier.text;
    const typeOnly = ts.isImportDeclaration(statement) ? statement.importClause?.isTypeOnly : statement.isTypeOnly;
    if (!name.startsWith('.')) {
      if (!typeOnly && name !== 'typescript' && !builtinModules.includes(name.replace(/^node:/, ''))) {
        throw new Error('PLAYER_MODEL_UNFROZEN_DEPENDENCY');
      }
      continue;
    }
    const base = resolve(dirname(path), name);
    const found = [base, `${base}.ts`, resolve(base, 'index.ts')]
      .find(candidate => existsSync(candidate) && lstatSync(candidate).isFile());
    if (!found) throw new Error('PLAYER_MODEL_SOURCE_UNAVAILABLE');
    visit(found);
  }
}

for (const path of roots) visit(resolve(root, path));
const sourceHash = createHash('sha256')
  .update(JSON.stringify([...visited].sort(([a], [b]) => a.localeCompare(b))))
  .digest('hex');
const contents = readFileSync(manifestPath, 'utf8');
const files = [...visited].sort(([a], [b]) => a.localeCompare(b)).map(([path, sha256]) => ({ path, sha256 }));
const expected = `export const NBA_PLAYER_MODEL_SOURCE_FILES = ${JSON.stringify(files, null, 2)} as const;\n\n`
  + `export const NBA_PLAYER_MODEL_SOURCE_HASH = '${sourceHash}';\n`;
if (process.argv.includes('--write')) {
  writeFileSync(manifestPath, expected);
  console.log(`Updated NBA player model source manifest: ${sourceHash}`);
} else if (contents !== expected) {
  console.error(`NBA player model source manifest mismatch: expected ${sourceHash}`);
  process.exitCode = 1;
} else {
  console.log(`NBA player model source manifest verified: ${sourceHash}`);
}
