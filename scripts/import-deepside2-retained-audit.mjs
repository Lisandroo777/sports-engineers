import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const RUN_ID = '6b116832-5186-498a-bc04-e3c612adccd9';
const AUDIT_SHA256 = 'b843eb61b7142098b5a6bfa80a1dd5bac0b8ceba23b2e442e2fb24c122ab1d86';
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_COMPRESSED_BYTES = 8 * 1024 * 1024;
const archiveName = `retained-nba-audit-${RUN_ID}.json.gz`;
const sourcePath = process.argv[2];
const rootPath = process.env.DEEPSIDE2_LOCAL_DATA_DIR;
const fail = code => { throw new Error(code); };
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

if (process.env.NODE_ENV === 'production' || process.env.VERCEL
  || !sourcePath || !rootPath || !isAbsolute(rootPath)) fail('LOCAL_IMPORT_CONFIGURATION_INVALID');

let repoPath = dirname(fileURLToPath(import.meta.url));
while (true) {
  try {
    const marker = await lstat(join(repoPath, '.git'));
    if (marker.isDirectory() || marker.isFile()) break;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const parent = dirname(repoPath);
  if (parent === repoPath) fail('REPOSITORY_ROOT_NOT_FOUND');
  repoPath = parent;
}

const root = await realpath(rootPath);
const rootStat = await lstat(root);
const relativeRoot = relative(await realpath(repoPath), root);
if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (rootStat.mode & 0o077) !== 0
  || typeof process.getuid === 'function' && rootStat.uid !== process.getuid()
  || !relativeRoot || (!relativeRoot.startsWith(`..${sep}`) && relativeRoot !== '..')) {
  fail('LOCAL_DATA_DIRECTORY_INVALID');
}

const source = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
let sourceBytes;
try {
  const info = await source.stat();
  if (!info.isFile() || info.size < 1 || info.size > MAX_SOURCE_BYTES) fail('SOURCE_SIZE_INVALID');
  sourceBytes = await source.readFile();
} finally {
  await source.close();
}
if (hash(sourceBytes) !== AUDIT_SHA256) fail('SOURCE_HASH_MISMATCH');

let audit;
try { audit = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(sourceBytes)); }
catch { fail('SOURCE_JSON_INVALID'); }
if (audit?.schema !== 'deepside-captured-statistical-audit/1'
  || audit.runId !== RUN_ID || audit.date !== '2026-12-08' || audit.rows?.length !== 575
  || audit.validatedModel !== false || audit.prospectiveCohort !== false
  || audit.sportsbookSettlement !== 'UNVERIFIED') fail('SOURCE_SCOPE_INVALID');

const compressed = gzipSync(sourceBytes, { level: 9, mtime: 0 });
if (compressed.byteLength > MAX_COMPRESSED_BYTES) fail('COMPRESSED_SOURCE_TOO_LARGE');
const archives = join(root, 'archives');
await mkdir(archives, { recursive: true, mode: 0o700 });
const archivesStat = await lstat(archives);
if (!archivesStat.isDirectory() || archivesStat.isSymbolicLink() || (archivesStat.mode & 0o077) !== 0) {
  fail('ARCHIVE_DIRECTORY_INVALID');
}
const archiveDirectory = await realpath(archives);
if (archiveDirectory !== archives) fail('ARCHIVE_DIRECTORY_INVALID');

const target = join(archiveDirectory, archiveName);
const temporary = join(archiveDirectory, `.tmp-${createHash('sha256').update(String(process.pid)).digest('hex')}`);
const tempFile = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
try {
  await tempFile.writeFile(compressed);
  await tempFile.sync();
} finally {
  await tempFile.close();
}
try {
  try {
    await link(temporary, target);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    const existing = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await existing.stat();
      const bytes = await existing.readFile();
      if (!info.isFile() || info.nlink !== 1 || !bytes.equals(compressed)) fail('ARCHIVE_ALREADY_CONFLICTS');
    } finally {
      await existing.close();
    }
  }
  const directory = await open(archiveDirectory, constants.O_RDONLY);
  try { await directory.sync(); } finally { await directory.close(); }
} finally {
  await unlink(temporary);
}

console.log(JSON.stringify({
  status: 'IMPORTED',
  archive: archiveName,
  sourceSha256: AUDIT_SHA256,
  compressedSha256: hash(compressed),
  sourceBytes: sourceBytes.byteLength,
  compressedBytes: compressed.byteLength,
  candidateCount: audit.rows.length,
}));
