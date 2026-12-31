import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { compactPresentation } from './nba-compact-presentation.mjs';

const source = process.argv[2];
const output = process.argv[3];
if (!source || realpathSync(source) !== source || !output?.startsWith('/private/tmp/')
  || realpathSync(path.dirname(output)) !== path.dirname(output)) throw new Error('NBA_COMPACT_PRIVATE_PATH_REQUIRED');
const start = performance.now();
const bytes = readFileSync(source);
const sourceSha = createHash('sha256').update(bytes).digest('hex');
const snapshot = JSON.parse(bytes.toString('utf8'));
if (!Array.isArray(snapshot.cards) || !Array.isArray(snapshot.presentation?.picks)
  || !/^[a-f0-9]{64}$/.test(snapshot.cardsSha256 ?? '')
  || createHash('sha256').update(JSON.stringify(snapshot.cards)).digest('hex') !== snapshot.cardsSha256
  || createHash('sha256').update(JSON.stringify(snapshot.presentation.picks)).digest('hex') !== snapshot.cardsSha256) {
  throw new Error('NBA_COMPACT_SOURCE_INTEGRITY_INVALID');
}
const compact = compactPresentation(snapshot, sourceSha);
if (process.argv[4] === '--reverse') compact.cards.reverse();
else if (process.argv[4]) throw new Error('NBA_COMPACT_OPTION_INVALID');
const compactBytes = Buffer.from(JSON.stringify(compact));
const sha = createHash('sha256').update(compactBytes).digest('hex');
const immutablePath = path.join(path.dirname(output), `nba-compact-${sha}.json`);
try { writeFileSync(immutablePath, compactBytes, { flag: 'wx', mode: 0o600 }); }
catch (error) {
  if (error.code !== 'EEXIST' || createHash('sha256').update(readFileSync(immutablePath)).digest('hex') !== sha) throw error;
}
const pointer = Buffer.from(JSON.stringify({ schema: 'deepside-nba-compact-pointer/1', sha256: sha,
  file: path.basename(immutablePath), slateDate: compact.slateDate, generatedAt: compact.generatedAt }));
const temp = `${output}.${randomUUID()}.tmp`;
writeFileSync(temp, pointer, { flag: 'wx', mode: 0o600 });
renameSync(temp, output);
console.log(JSON.stringify({ sourceBytes: bytes.length, compactBytes: compactBytes.length, pointerBytes: pointer.length,
  cards: compact.cards.length, explanations: Object.keys(compact.explanations).length,
  processingMs: Math.round(performance.now() - start), sourceSha256: sourceSha, compactSha256: sha, output }));