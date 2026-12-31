import { spawnSync } from 'node:child_process';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./preview-operator-keychain.swift', import.meta.url));

function helper() {
  if (process.platform !== 'darwin') throw new Error('PREVIEW_OPERATOR_KEYCHAIN_REQUIRES_MACOS');
  const directory = join(homedir(), '.deepside', 'bin');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  for (const entry of [dirname(directory), directory]) {
    const info = lstatSync(entry);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid()
      || (info.mode & 0o077) !== 0) throw new Error('PREVIEW_OPERATOR_KEYCHAIN_DIRECTORY_UNSAFE');
  }
  const digest = createHash('sha256').update(readFileSync(source)).digest('hex').slice(0, 20);
  const executable = join(directory, `preview-operator-keychain-${digest}`);
  if (!existsSync(executable)) {
    const result = spawnSync('/usr/bin/swiftc', [source, '-o', executable], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error('PREVIEW_OPERATOR_KEYCHAIN_HELPER_UNAVAILABLE');
  }
  const info = lstatSync(executable);
  if (!info.isFile() || info.isSymbolicLink() || info.uid !== process.getuid() || (info.mode & 0o022) !== 0) {
    throw new Error('PREVIEW_OPERATOR_KEYCHAIN_HELPER_UNSAFE');
  }
  return executable;
}

export function previewOperatorKeychainCommand(executable, action, secret, execute = spawnSync) {
  if (!['read', 'store'].includes(action) || action === 'store'
    && (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{32,4096}$/.test(secret))) {
    throw new Error('PREVIEW_OPERATOR_KEYCHAIN_INPUT_INVALID');
  }
  const result = execute(executable, [action], { encoding: 'utf8', input: action === 'store' ? secret : undefined,
    timeout: 15000, maxBuffer: 16384, env: { PATH: '/usr/bin:/bin', HOME: homedir() } });
  if (result.status !== 0) throw new Error('PREVIEW_OPERATOR_KEYCHAIN_UNAVAILABLE');
  if (action === 'read') {
    if (typeof result.stdout !== 'string' || !/^[A-Za-z0-9_-]{32,4096}$/.test(result.stdout)) {
      throw new Error('PREVIEW_OPERATOR_KEYCHAIN_VALUE_INVALID');
    }
    return result.stdout;
  }
}

export function readPreviewOperatorSecret() {
  return previewOperatorKeychainCommand(helper(), 'read');
}

export function storePreviewOperatorSecret(secret) {
  const executable = helper();
  previewOperatorKeychainCommand(executable, 'store', secret);
  const stored = Buffer.from(previewOperatorKeychainCommand(executable, 'read'));
  const expected = Buffer.from(secret);
  if (stored.length !== expected.length || !timingSafeEqual(stored, expected)) {
    throw new Error('PREVIEW_OPERATOR_KEYCHAIN_READBACK_MISMATCH');
  }
}