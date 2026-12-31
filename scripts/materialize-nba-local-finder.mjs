import { constants, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const typescript = createRequire(import.meta.url)('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});

const [manifestPath, outputPath, mode] = process.argv.slice(2);
const localFile = value => {
  if (typeof value !== 'string' || !value.startsWith('/private/tmp/') || realpathSync(value) !== value) {
    throw new Error('FINDER_LOCAL_FILE_REQUIRED');
  }
  return value;
};
if ((process.argv.length !== 4 && !(process.argv.length === 5 && mode === '--official-https')) || !outputPath?.startsWith('/private/tmp/')
  || realpathSync(path.dirname(outputPath)) !== path.dirname(outputPath)) throw new Error('FINDER_LOCAL_OUTPUT_REQUIRED');
if (existsSync(outputPath)) throw new Error('FINDER_LOCAL_OUTPUT_EXISTS');
const manifest = JSON.parse(readFileSync(localFile(manifestPath), 'utf8'));
const readJson = value => JSON.parse(readFileSync(localFile(value), 'utf8'));
const { buildLocalReceiptFinderSnapshot, buildOfficialReceiptFinderSlate } = await import('../lib/nba/prediction/localReceiptFinder.ts');
const snapshot = mode === '--official-https' ? await buildOfficialReceiptFinderSlate({ plan: readJson(manifest.plan),
  sourceUrl: manifest.pdfUrl, identities: readJson(manifest.identities), games: manifest.games.map(entry => ({
    game: entry.game, receipt: readJson(entry.receipt),
    candidates: entry.candidates.map(candidate => ({ bytes: readFileSync(localFile(candidate.path)), sha256: candidate.sha256 })),
  })) }) : await buildLocalReceiptFinderSnapshot({ plan: readJson(manifest.plan), game: manifest.game,
  receipt: readJson(manifest.receipt), identities: readJson(manifest.identities),
  candidates: manifest.candidates.map(candidate => ({ bytes: readFileSync(localFile(candidate.path)), sha256: candidate.sha256 })),
  pdf: readFileSync(localFile(manifest.pdf)), pdfSha256: manifest.pdfSha256, pdfUrl: manifest.pdfUrl,
  evaluatedAt: new Date().toISOString() });
if (!snapshot.cards.length) throw new Error('FINDER_NO_PRICED_CARDS');
writeFileSync(outputPath, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, mode: 0o600 });
console.log(JSON.stringify({ status: 'SNAPSHOT_WRITTEN', outputPath, slateDate: snapshot.slateDate,
  cards: snapshot.cards.length, providerRequests: 0, officialHttpsRequests: mode === '--official-https' ? 1 : 0,
  sourceOrigin: mode === '--official-https' ? 'AUTHENTICATED_HTTPS_AT_FETCH' : 'NOT_AUTHENTICATED_OFFLINE',
  ...('coverage' in snapshot ? { coverage: snapshot.coverage } : {}) }));