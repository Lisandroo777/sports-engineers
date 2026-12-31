import { randomBytes, createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createDeepside2PrivateArtifactStore,
  DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES,
  DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX,
} from './privateArtifacts.ts';

const HASH = /^[a-f0-9]{64}$/;

function assertSignal(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('DEEPSIDE2_ARTIFACT_ABORTED');
  }
}

async function validateLocalRoot(rootDir: string): Promise<string> {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.VERCEL) {
    throw new Error('DEEPSIDE2_LOCAL_DEVELOPMENT_ONLY');
  }
  const configured = process.env.DEEPSIDE2_LOCAL_DATA_DIR;
  if (!configured || !isAbsolute(configured) || !isAbsolute(rootDir)) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_REQUIRED');
  }
  const configuredStat = await lstat(configured);
  const suppliedStat = await lstat(rootDir);
  if (!configuredStat.isDirectory() || configuredStat.isSymbolicLink()
    || !suppliedStat.isDirectory() || suppliedStat.isSymbolicLink()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }
  const root = await realpath(rootDir);
  if (root !== await realpath(configured)) throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }

  let directory = dirname(fileURLToPath(import.meta.url));
  while (true) {
    try {
      const gitPath = join(directory, '.git');
      const gitStat = await lstat(gitPath);
      if (gitStat.isDirectory() || gitStat.isFile()) break;
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(directory);
    if (parent === directory) throw new Error('DEEPSIDE2_LOCAL_REPOSITORY_NOT_FOUND');
    directory = parent;
  }
  const repository = await realpath(directory);
  const fromRepository = relative(repository, root);
  if (!fromRepository || (!fromRepository.startsWith(`..${sep}`)
    && fromRepository !== '..' && !isAbsolute(fromRepository))) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INSIDE_REPOSITORY');
  }
  if ((rootStat.mode & 0o077) !== 0
    || typeof process.getuid === 'function' && rootStat.uid !== process.getuid()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }
  return root;
}

function artifactHash(pathname: string): string {
  if (!pathname.startsWith(DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX)) {
    throw new Error('DEEPSIDE2_ARTIFACT_PATH_INVALID');
  }
  const hash = pathname.slice(DEEPSIDE2_PRIVATE_ARTIFACT_PREFIX.length);
  if (!HASH.test(hash)) throw new Error('DEEPSIDE2_ARTIFACT_PATH_INVALID');
  return hash;
}

async function readFileBounded(path: string, signal: AbortSignal): Promise<Uint8Array | null> {
  assertSignal(signal);
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1
      || stat.size > DEEPSIDE2_PRIVATE_ARTIFACT_MAX_BYTES) {
      throw new Error('DEEPSIDE2_ARTIFACT_FILE_INVALID');
    }
    assertSignal(signal);
    const bytes = await file.readFile();
    assertSignal(signal);
    if (bytes.byteLength !== stat.size) throw new Error('DEEPSIDE2_ARTIFACT_FILE_CHANGED');
    return new Uint8Array(bytes);
  } finally {
    await file.close();
  }
}

export async function createDeepside2LocalArtifactStore({ rootDir }: { rootDir: string }) {
  const root = await validateLocalRoot(rootDir);
  const directory = join(root, 'artifacts', 'sha256');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryStat = await lstat(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()
    || (directoryStat.mode & 0o077) !== 0
    || typeof process.getuid === 'function' && directoryStat.uid !== process.getuid()) {
    throw new Error('DEEPSIDE2_ARTIFACT_DIRECTORY_INVALID');
  }
  const directoryPath = await realpath(directory);
  if (directoryPath !== directory) throw new Error('DEEPSIDE2_ARTIFACT_DIRECTORY_INVALID');

  return createDeepside2PrivateArtifactStore({
    async read(pathname, signal) {
      const digest = artifactHash(pathname);
      const bytes = await readFileBounded(join(directoryPath, digest), signal);
      if (!bytes) return null;
      return {
        size: bytes.byteLength,
        stream: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
      };
    },
    async write(pathname, bytes, signal) {
      const digest = artifactHash(pathname);
      assertSignal(signal);
      const expected = createHash('sha256').update(bytes).digest('hex');
      if (expected !== digest) throw new Error('DEEPSIDE2_ARTIFACT_HASH_MISMATCH');
      const target = join(directoryPath, digest);
      const temporary = join(directoryPath, `.tmp-${randomBytes(16).toString('hex')}`);
      const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        assertSignal(signal);
        await link(temporary, target);
        const directoryHandle = await open(directoryPath, constants.O_RDONLY);
        try {
          await directoryHandle.sync();
        } finally {
          await directoryHandle.close();
        }
      } finally {
        await unlink(temporary);
      }
    },
  });
}
