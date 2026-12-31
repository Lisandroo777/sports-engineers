import { spawn } from 'node:child_process';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

const args = process.argv.slice(2);
if (!args.length || args[0] !== '--' || args.length < 2) {
  console.error(JSON.stringify({ status: 'USAGE', command: 'node scripts/run-with-preview-acquisition-ledger.mjs -- <command> [args...]' }));
  process.exit(2);
}
const command = args[1];
const childArgs = args.slice(2);
const endpointBinding = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const resolved = resolvePreviewLedgerCredentials(process.env, endpointBinding);
if (!resolved.ready) {
  console.error(JSON.stringify({ status: 'BLOCKED', code: 'PREVIEW_REDIS_AUTHORITY_NOT_CONFIGURED',
    endpointValid: resolved.validEndpoint, endpointMatchesExpected: resolved.actualFingerprint === endpointBinding,
    tokenState: resolved.tokenState, credentialSource: resolved.credentialSource,
    expectedEndpointSHA256: endpointBinding, actualEndpointSHA256: resolved.actualFingerprint }));
  process.exit(1);
}
const ledgerEnv = { ...process.env,
  DEEPSIDE_SHARED_ACQUISITION_LEDGER_ENDPOINT_SHA256: endpointBinding,
  DEEPSIDE_SHARED_ACQUISITION_LEDGER_NAMESPACE: 'deepside:odds:auto:v2:',
  DEEPSIDE_SHARED_ACQUISITION_PREVIEW_NAMESPACE: 'deepside-nba-research-v1',
  DEEPSIDE_SHARED_ACQUISITION_REDIS_URL: resolved.url,
  DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN: resolved.token,
};
const child = spawn(command, childArgs, { stdio: 'inherit', env: ledgerEnv });
child.once('error', () => {
  console.error(JSON.stringify({ status: 'FAILED', code: 'CHILD_START_FAILED' }));
  process.exitCode = 1;
});
child.once('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
