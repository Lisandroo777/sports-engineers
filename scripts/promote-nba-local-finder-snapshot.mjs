import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import path from 'node:path';

const fail = code => { throw new Error(code); };
if (process.env.NODE_ENV !== 'development' || process.env.VERCEL || process.argv.length !== 3) fail('NBA_FINDER_PROMOTION_DISABLED');
const sourcePath = process.argv[2];
const targetPath = process.env.NBA_LOCAL_FINDER_SNAPSHOT_PATH;
if (typeof targetPath !== 'string' || !path.isAbsolute(targetPath) || !sourcePath.startsWith('/private/tmp/')
  || !targetPath.startsWith('/private/tmp/')
  || !path.isAbsolute(sourcePath) || path.resolve(sourcePath) !== sourcePath || path.resolve(targetPath) !== targetPath) {
  fail('NBA_FINDER_PATH_INVALID');
}
const sourceStat = lstatSync(sourcePath);
if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || realpathSync(sourcePath) !== sourcePath || sourceStat.size > 10 * 1024 * 1024) {
  fail('NBA_FINDER_SOURCE_INVALID');
}
const targetParent = path.dirname(targetPath);
if (realpathSync(targetParent) !== targetParent) fail('NBA_FINDER_TARGET_PARENT_UNSAFE');
try {
  const targetStat = lstatSync(targetPath);
  if (targetStat.isSymbolicLink() || !targetStat.isFile() || realpathSync(targetPath) !== targetPath) fail('NBA_FINDER_TARGET_UNSAFE');
} catch (error) {
  if (error?.code !== 'ENOENT') throw error;
}

const bytes = readFileSync(sourcePath);
let snapshot;
try { snapshot = JSON.parse(bytes.toString('utf8')); } catch { fail('NBA_FINDER_SOURCE_INVALID'); }
const now = Date.now();
const generatedAt = Date.parse(snapshot?.generatedAt);
const cardsHash = typeof snapshot?.cardsSha256 === 'string'
  ? createHash('sha256').update(JSON.stringify(snapshot.cards)).digest('hex') : '';
if (snapshot?.version !== 1 || snapshot.snapshotStatus !== 'ACTIVE_SNAPSHOT'
  || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.slateDate ?? '') || !Array.isArray(snapshot.cards)
  || cardsHash !== snapshot.cardsSha256 || !Number.isFinite(generatedAt) || generatedAt > now
  || now - generatedAt > 15 * 60_000) fail('NBA_FINDER_SOURCE_STALE_OR_CORRUPT');

const temporaryPath = path.join(targetParent, `.${path.basename(targetPath)}.${randomUUID()}.tmp`);
let fd;
try {
  fd = openSync(temporaryPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) fail('NBA_FINDER_PROMOTION_WRITE_FAILED');
    offset += written;
  }
  fsyncSync(fd);
  closeSync(fd);
  fd = undefined;
  renameSync(temporaryPath, targetPath);
  const directoryFd = openSync(targetParent, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
} catch (error) {
  if (fd !== undefined) closeSync(fd);
  try { unlinkSync(temporaryPath); } catch {}
  throw error;
}
console.log(JSON.stringify({ status: 'LOCAL_SNAPSHOT_ATOMICALLY_PROMOTED', slateDate: snapshot.slateDate,
  generatedAt: snapshot.generatedAt, cards: snapshot.cards.length, paidRequests: 0, productionWrites: 0 }));