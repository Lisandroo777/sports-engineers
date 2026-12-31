import { spawn } from 'node:child_process';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

if (process.env.VERCEL) throw new Error('DEEPSIDE2_LOCAL_DEVELOPMENT_ONLY');
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor < 22 || nodeMajor === 22 && nodeMinor < 13) {
  throw new Error('DEEPSIDE2_LOCAL_RUNTIME_REQUIRES_NODE_22_13');
}
const {
  createDeepside2LocalExecutionStateStore,
  initializeDeepside2LocalExecutionStateStore,
} = await import('../lib/nba/deepside2/localExecutionState.ts');

const requestedRoot = process.env.DEEPSIDE2_LOCAL_DATA_DIR
  ?? join(homedir(), '.deepside-local-state', 'deepside2');
if (!isAbsolute(requestedRoot)) throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_REQUIRED');
await mkdir(requestedRoot, { recursive: true, mode: 0o700 });
const requestedRootStat = await lstat(requestedRoot);
if (!requestedRootStat.isDirectory() || requestedRootStat.isSymbolicLink()) {
  throw new Error('DEEPSIDE2_LOCAL_DATA_DIRECTORY_UNSAFE');
}
const rootDir = await realpath(requestedRoot);
const rootStat = await lstat(rootDir);
if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (rootStat.mode & 0o077) !== 0
  || typeof process.getuid === 'function' && rootStat.uid !== process.getuid()) {
  throw new Error('DEEPSIDE2_LOCAL_DATA_DIRECTORY_UNSAFE');
}

process.env.DEEPSIDE2_LOCAL_DATA_DIR = rootDir;
process.env.NODE_ENV = 'development';

try {
  createDeepside2LocalExecutionStateStore({ rootDir });
} catch (error) {
  if (!(error instanceof Error) || error.message !== 'DEEPSIDE2_LOCAL_INITIALIZATION_REQUIRED') throw error;
  try {
    initializeDeepside2LocalExecutionStateStore({ rootDir });
  } catch (initializeError) {
    if (!(initializeError instanceof Error) || !('code' in initializeError)
      || initializeError.code !== 'EEXIST') throw initializeError;
  }
  createDeepside2LocalExecutionStateStore({ rootDir });
}

const environment = { ...process.env, DEEPSIDE2_LOCAL_DATA_DIR: rootDir, NODE_ENV: 'development' };
const next = spawn(process.execPath, [
  'node_modules/next/dist/bin/next',
  'dev',
  ...process.argv.slice(2),
], { cwd: process.cwd(), env: environment, stdio: 'inherit' });
const worker = spawn(process.execPath, [
  '--experimental-transform-types',
  'scripts/deepside2-local-worker.mjs',
], { cwd: process.cwd(), env: environment, stdio: 'inherit' });
const children = [next, worker];
let stopping = false;

function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => stop(0));
}
for (const child of children) {
  child.once('error', error => {
    console.error('[deepside2-local-dev]', error.message);
    stop(1);
  });
  child.once('exit', (code, signal) => {
    if (!stopping) stop(code ?? (signal ? 1 : 0));
  });
}
