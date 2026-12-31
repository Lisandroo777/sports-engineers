import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const fail = (): never => { throw new Error('NBA_LOCAL_GLOBAL_CLAIM_REJECTED'); };

export function assertSyntheticClaimOverride(apiKey: string) {
  if (process.env.NBA_LOCAL_GLOBAL_CLAIMS_TEST_DIR !== undefined
    && (process.env.NODE_ENV !== 'test' || apiKey !== 'synthetic_test_key'
      || (process.env.THE_ODDS_API_KEY !== undefined && process.env.THE_ODDS_API_KEY !== 'synthetic_test_key')
      || (process.env.ODDS_API_KEY !== undefined && process.env.ODDS_API_KEY !== ''))) return fail();
}

function registryDirectory(apiKey: string) {
  assertSyntheticClaimOverride(apiKey);
  const testDirectory = process.env.NBA_LOCAL_GLOBAL_CLAIMS_TEST_DIR;
  return testDirectory ? resolve(testDirectory) : join(userInfo().homedir, '.deepside', 'nba-acquisition-claims');
}

export function inspectGlobalSlateClaims(scopeSha256: string, eventIds: readonly string[], apiKey: string) {
  if (!/^[a-f0-9]{64}$/.test(scopeSha256) || !eventIds.length
    || eventIds.some(id => !/^[a-f0-9]{32}$/.test(id)) || new Set(eventIds).size !== eventIds.length) return fail();
  const directory = registryDirectory(apiKey);
  try {
    let info;
    try { info = lstatSync(directory); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { scopeClaimed: false, claimedEventIds: [] as string[] };
      return fail();
    }
    const processUid = typeof process.getuid === 'function' ? process.getuid() : -1;
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== processUid
      || (info.mode & 0o077) !== 0 || realpathSync(directory) !== directory) return fail();
    const claimed = (filename: string) => {
      try { lstatSync(join(directory, filename)); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; return fail(); }
    };
    return { scopeClaimed: claimed(`scope-${scopeSha256}.claim.json`),
      claimedEventIds: eventIds.filter(id => claimed(`${id}.claim.json`)) };
  } catch { return fail(); }
}

function claim(filename: string, record: Buffer, apiKey: string) {
  const directory = registryDirectory(apiKey);
  try { mkdirSync(directory, { recursive: true, mode: 0o700 }); } catch { return fail(); }
  let directoryStat;
  try {
    const processUid = typeof process.getuid === 'function' ? process.getuid() : -1;
    directoryStat = lstatSync(directory);
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() || directoryStat.uid !== processUid
      || (directoryStat.mode & 0o077) !== 0 || realpathSync(directory) !== directory) return fail();
  } catch { return fail(); }

  let current = directory;
  try {
    for (;;) {
      const directoryFd = openSync(current, constants.O_RDONLY | constants.O_DIRECTORY);
      try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  } catch { return fail(); }

  let fd: number;
  try {
    fd = openSync(join(directory, filename), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch { return fail(); }
  try {
    if (!fstatSync(fd).isFile()) return fail();
    let offset = 0;
    while (offset < record.length) {
      const written = writeSync(fd, record, offset, record.length - offset);
      if (written <= 0) return fail();
      offset += written;
    }
    fsyncSync(fd);
  } catch { return fail(); }
  finally { closeSync(fd); }
  let directoryFd: number;
  try { directoryFd = openSync(directory, constants.O_RDONLY | constants.O_DIRECTORY); }
  catch { return fail(); }
  try { fsyncSync(directoryFd); } catch { return fail(); }
  finally { closeSync(directoryFd); }
}

export function claimGlobalSlateEvent(eventId: string, planSha256: string, claimedAt: string, apiKey: string) {
  if (!/^[a-f0-9]{32}$/.test(eventId) || !/^[a-f0-9]{64}$/.test(planSha256) || !Number.isFinite(Date.parse(claimedAt))) return fail();
  const record = Buffer.from(JSON.stringify({ version: 1, eventId, planSha256, claimedAt,
    claimSha256: createHash('sha256').update(`${eventId}\n${planSha256}\n${claimedAt}`).digest('hex') }));
  claim(`${eventId}.claim.json`, record, apiKey);
}

export function claimGlobalSlateScope(scopeSha256: string, planSha256: string, claimedAt: string, apiKey: string) {
  if (!/^[a-f0-9]{64}$/.test(scopeSha256) || !/^[a-f0-9]{64}$/.test(planSha256)
    || !Number.isFinite(Date.parse(claimedAt))) return fail();
  const record = Buffer.from(JSON.stringify({ version: 1, scopeSha256, planSha256, claimedAt,
    claimSha256: createHash('sha256').update(`${scopeSha256}\n${planSha256}\n${claimedAt}`).digest('hex') }));
  claim(`scope-${scopeSha256}.claim.json`, record, apiKey);
}