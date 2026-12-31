import { execFile, spawn } from 'node:child_process';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const endpointHash = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const recoveryScript = fileURLToPath(new URL('./recover-nba-purchased-readonly.mjs', import.meta.url));

function validValue(value) {
  return typeof value === 'string' && value.length > 0 && value === value.trim()
    && !/[\s\x00-\x1f\x7f"']/.test(value) && value !== '[SENSITIVE]' && value !== '[REDACTED]'
    && !/^Bearer\s/i.test(value);
}

function readKeychain(service, account, home, execFileImpl) {
  return new Promise((resolve, reject) => {
    const swift = `import Foundation
import Security
let attrs: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "deepside-preview-blob-token", kSecAttrAccount as String: CommandLine.arguments[1], kSecReturnData as String: true, kSecUseAuthenticationUI as String: kSecUseAuthenticationUIFail]
var value: CFTypeRef?
let result = SecItemCopyMatching(attrs as CFDictionary, &value)
if result == errSecSuccess, let bytes = value as? Data { FileHandle.standardOutput.write(bytes) } else { exit(2) }`;
    const binary = service === 'deepside-preview-blob-token' ? '/usr/bin/swift' : '/usr/bin/security';
    const args = service === 'deepside-preview-blob-token' ? ['-e', swift, account]
      : ['find-generic-password', '-a', account, '-s', service, '-w'];
    execFileImpl(binary, args,
      { encoding: 'utf8', timeout: 15000, maxBuffer: 8192, env: { HOME: home, USER: account, PATH: '/usr/bin:/bin' } },
      (error, stdout) => {
        if (error || typeof stdout !== 'string') return reject(new Error('KEYCHAIN_READ_FAILED'));
        const raw = stdout.replace(/\r?\n$/, '');
        const value = service === 'deepside-preview-ledger-url' && ['"', "'"].includes(raw[0]) && raw.at(-1) === raw[0]
          ? raw.slice(1, -1) : raw;
        if (!validValue(value)) return reject(new Error('KEYCHAIN_VALUE_INVALID'));
        resolve(value);
      });
  });
}

export async function launchRecovery({ env = process.env, args = process.argv.slice(2),
  execFileImpl = execFile, spawnImpl = spawn, resolver = resolvePreviewLedgerCredentials,
  account = userInfo().username, node = process.execPath } = {}) {
  if (args.length) return { status: 'BLOCKED', code: 'UNEXPECTED_ARGUMENTS' };
  if (env.BLOB_READ_WRITE_TOKEN && !validValue(env.BLOB_READ_WRITE_TOKEN)) return { status: 'BLOCKED', code: 'BLOB_CREDENTIAL_UNAVAILABLE' };
  if (!account || !env.HOME) return { status: 'BLOCKED', code: 'KEYCHAIN_CONTEXT_UNAVAILABLE' };
  try {
    const blobToken = env.BLOB_READ_WRITE_TOKEN || await readKeychain('deepside-preview-blob-token', account, env.HOME, execFileImpl);
    const url = await readKeychain('deepside-preview-ledger-url', account, env.HOME, execFileImpl);
    const token = await readKeychain('deepside-preview-ledger-token', account, env.HOME, execFileImpl);
    const credentials = resolver({ DEEPSIDE_SHARED_ACQUISITION_REDIS_URL: url,
      DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN: token }, endpointHash);
    if (!credentials.ready || credentials.credentialSource !== 'DEDICATED') {
      return { status: 'BLOCKED', code: 'PREVIEW_REDIS_CREDENTIALS_INVALID' };
    }
    return await new Promise(resolve => {
      const child = spawnImpl(node, [recoveryScript], { shell: false, stdio: ['ignore', 'pipe', 'ignore'],
        env: { DEEPSIDE_SHARED_ACQUISITION_REDIS_URL: credentials.url,
          DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN: credentials.token, BLOB_READ_WRITE_TOKEN: blobToken } });
      let output = '';
      let tooLarge = false;
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (output.length + chunk.length > 65536) tooLarge = true;
        else if (!tooLarge) output += chunk;
      });
      child.once('error', () => resolve({ status: 'BLOCKED', code: 'RECOVERY_START_FAILED' }));
      child.once('close', code => {
        if (code !== 0 || tooLarge) return resolve({ status: 'BLOCKED', code: 'RECOVERY_FAILED' });
        try {
          const result = JSON.parse(output);
          const serialized = JSON.stringify(result);
          if (!result || typeof result !== 'object' || Array.isArray(result)
            || [url, token, blobToken].some(secret => serialized.includes(secret))) throw new Error();
          resolve({ status: 'COMPLETED', result });
        } catch {
          resolve({ status: 'BLOCKED', code: 'RECOVERY_OUTPUT_INVALID' });
        }
      });
    });
  } catch {
    return { status: 'BLOCKED', code: 'KEYCHAIN_OR_CONFIGURATION_FAILED' };
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await launchRecovery();
  console.log(JSON.stringify(result));
  if (result.status !== 'COMPLETED') process.exitCode = 1;
}