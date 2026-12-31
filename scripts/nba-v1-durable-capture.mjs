import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, open, readFile, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const hashFile = async file => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
};
const sha = value => createHash('sha256').update(value).digest('hex');
const syncDirectory = async directory => {
  const handle = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
};
async function ensurePrivateDirectory(directory) {
  if (!path.isAbsolute(directory) || path.normalize(directory) !== directory) throw new Error('NBA_V1_CAPTURE_PATH_INVALID');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.()
    || (info.mode & 0o077) !== 0 || await realpath(directory) !== directory) throw new Error('NBA_V1_CAPTURE_PATH_UNSAFE');
}

export async function ensureNBAV1CaptureReady(directory) {
  if (typeof directory !== 'string' || !directory || directory.startsWith('/private/tmp/') || directory.startsWith('/tmp/')) {
    throw new Error('NBA_V1_DURABLE_CAPTURE_REQUIRED');
  }
  await ensurePrivateDirectory(directory);
  await syncDirectory(directory);
}

export async function captureNBAV1Run({ directory, planPath, executionDir, recordsPath, sourcesPath, recordsSha256, sourcesSha256 }) {
  await ensurePrivateDirectory(directory);
  if (!/^[a-f0-9]{64}$/.test(recordsSha256 ?? '') || !/^[a-f0-9]{64}$/.test(sourcesSha256 ?? '')) throw new Error('NBA_V1_CAPTURE_HASH_INVALID');
  const planBytes = await readFile(planPath);
  const plan = JSON.parse(planBytes.toString('utf8'));
  const { planSha256, ...unsigned } = plan;
  if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '') || sha(JSON.stringify(unsigned)) !== planSha256
    || !Array.isArray(plan.games) || !plan.games.length || new Set(plan.games.map(game => game.eventId)).size !== plan.games.length) {
    throw new Error('NBA_V1_CAPTURE_PLAN_INVALID');
  }
  const files = [{ name: 'plan.json', source: planPath, sha256: sha(planBytes) },
    { name: 'records.jsonl.gz', source: recordsPath, sha256: recordsSha256 },
    { name: 'public-sources.json', source: sourcesPath, sha256: sourcesSha256 }];
  for (const game of plan.games) {
    if (!/^[a-f0-9]{32}$/.test(game.eventId)) throw new Error('NBA_V1_CAPTURE_RECEIPT_INVALID');
    const source = path.join(executionDir, `${game.eventId}.provider-response.json`);
    const bytes = await readFile(source);
    const receipt = JSON.parse(bytes.toString('utf8'));
    const body = Buffer.from(receipt.bodyBase64 ?? '', 'base64');
    if (receipt.eventId !== game.eventId || receipt.planSha256 !== planSha256 || receipt.httpStatus !== 200
      || receipt.requestPath !== game.path || sha(body) !== receipt.bodySha256) throw new Error('NBA_V1_CAPTURE_RECEIPT_INVALID');
    files.push({ name: `${game.eventId}.receipt.json`, source, sha256: sha(bytes) });
  }
  const identity = sha(JSON.stringify([planSha256, recordsSha256, sourcesSha256, files.slice(3).map(file => file.sha256)]));
  const target = path.join(directory, `nba-v1-${identity}`);
  const manifest = { schema: 'deepside-nba-finder-run/1', model: 'NBA_MODEL_V1', validation: 'UNVALIDATED',
    classification: 'RESEARCH_ONLY_PROSPECTIVE_UNASSESSED', planSha256, recordsSha256, sourcesSha256,
    files: files.map(({ name, sha256 }) => ({ name, sha256 })) };
  const verify = async () => {
    const info = await lstat(target);
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(target) !== target) throw new Error('NBA_V1_CAPTURE_EXISTING_INVALID');
    const saved = JSON.parse(await readFile(path.join(target, 'manifest.json'), 'utf8'));
    const { capturedAt, ...rest } = saved;
    if (!Number.isFinite(Date.parse(capturedAt ?? '')) || JSON.stringify(rest) !== JSON.stringify(manifest)) throw new Error('NBA_V1_CAPTURE_EXISTING_INVALID');
    for (const file of manifest.files) if (await hashFile(path.join(target, file.name)) !== file.sha256) throw new Error('NBA_V1_CAPTURE_HASH_MISMATCH');
    return capturedAt;
  };
  const temporary = path.join(directory, `.pending-${randomUUID()}`);
  await mkdir(temporary, { mode: 0o700 });
  try {
    for (const file of files) {
      const sourceInfo = await lstat(file.source);
      if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink() || sourceInfo.nlink !== 1) throw new Error('NBA_V1_CAPTURE_SOURCE_UNSAFE');
      const destination = path.join(temporary, file.name);
      await copyFile(file.source, destination, constants.COPYFILE_EXCL);
      if (await hashFile(destination) !== file.sha256 || await hashFile(file.source) !== file.sha256) throw new Error('NBA_V1_CAPTURE_HASH_MISMATCH');
      const handle = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
      try { await handle.chmod(0o400); await handle.sync(); } finally { await handle.close(); }
    }
    const manifestFile = await open(path.join(temporary, 'manifest.json'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
    try { await manifestFile.writeFile(JSON.stringify({ ...manifest, capturedAt: new Date().toISOString() })); await manifestFile.sync(); } finally { await manifestFile.close(); }
    await syncDirectory(temporary);
    try { await rename(temporary, target); await syncDirectory(directory); }
    catch (error) { if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error; }
    const capturedAt = await verify();
    return { schema: manifest.schema, identity, directory: target, classification: manifest.classification,
      capturedAt, recordsSha256, sourcesSha256, receipts: plan.games.length };
  } finally { await rm(temporary, { recursive: true, force: true }); }
}