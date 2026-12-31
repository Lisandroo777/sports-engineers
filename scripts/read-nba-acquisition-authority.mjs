import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { resolvePreviewLedgerCredentials } from './preview-ledger-config.mjs';

let stage = 'LOCAL_CREDENTIAL_CONFIGURATION';
try {
  const credentials = resolvePreviewLedgerCredentials(process.env,
    '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b');
  if (!credentials.ready) throw new Error('AUTHORITY_CREDENTIALS_UNAVAILABLE');
  const origin = new URL(credentials.url).origin;
  const transport = globalThis.fetch;
  globalThis.fetch = async (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const command = JSON.parse(options?.body ?? 'null');
    const count = command?.[2];
    if (url.origin !== origin || !/^\/?$/.test(url.pathname) || url.search || url.hash
      || options?.method !== 'POST' || !Array.isArray(command) || command[0] !== 'EVAL'
      || typeof command[1] !== 'string' || !Number.isSafeInteger(count) || count < 1
      || command.slice(3, 3 + count).some(key => typeof key !== 'string' || !key.startsWith('deepside:odds:auto:v2:'))
      || /redis\.(?!call\b)/.test(command[1])
      || [...command[1].matchAll(/redis\.call\(['"]([^'"]+)['"]/g)].some(match => !['HGET', 'TIME'].includes(match[1]))) {
      throw new Error('AUTHORITY_READ_ONLY_BOUNDARY_REJECTED');
    }
    return transport(input, { ...options, redirect: 'error', signal: AbortSignal.timeout(10000) });
  };
  stage = 'LOCAL_MODULE_LOADING';
  installLocalTypeScriptLoader();
  const { readSharedNBAAcquisitionAuthority } = await import('../lib/odds/autoRefreshLedger.ts');
  stage = 'SHARED_LEDGER_READ';
  const snapshot = await readSharedNBAAcquisitionAuthority();
  console.log(JSON.stringify({ ...snapshot, environment: process.env.VERCEL_ENV ?? 'local', deploymentId: null }));
} catch (error) {
  const reason = error && typeof error === 'object' && typeof error.reason === 'string'
    && /^[A-Z_]+$/.test(error.reason) ? error.reason
    : error instanceof Error && /^AUTHORITY_[A-Z_]+$/.test(error.message) ? error.message : 'DETAILS_SUPPRESSED';
  console.error(JSON.stringify({ status: 'BLOCKED', code: 'READ_ONLY_AUTHORITY_UNAVAILABLE', stage, reason, paidRequests: 0 }));
  process.exitCode = 1;
}