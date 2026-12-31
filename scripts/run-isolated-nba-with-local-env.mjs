import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sha256, verifyManifest } from './isolated-nba-test-safety.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);

try {
  const bytes = readFileSync(`${root}reports/AGENT_3A_ISOLATED_EXECUTION_MANIFEST.json`);
  const digest = sha256(bytes);
  const checking = args.length === 1 && args[0] === '--check';
  const diagnosing = args.length === 1 && args[0] === '--diagnose';
  const executing = args.length === 2 && args.includes('--execute') && args.includes(`--manifest-sha256=${digest}`);
  assert.ok(checking || diagnosing || executing, 'EXPLICIT_CHECK_DIAGNOSE_OR_MANIFEST_BOUND_EXECUTION_REQUIRED');
  verifyManifest(root, JSON.parse(bytes), { execution: true });
  const { loadEnvConfig } = require('@next/env');
  loadEnvConfig(root, true, { info() {}, error() {} }, true);
  const key = process.env.THE_ODDS_API_KEY?.trim();
  assert.ok(key && !/[\s\[\]]/.test(key), 'LOCAL_PROVIDER_CREDENTIAL_UNAVAILABLE');
  const environment = { PATH: process.env.PATH ?? '/usr/bin:/bin',
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
    THE_ODDS_API_KEY: key };
  const output = execFileSync(process.execPath, [`${root}scripts/run-isolated-nba-points-test.mjs`, ...args], {
    cwd: root, env: environment, encoding: 'utf8', timeout: 660000, maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = output.trim().split('\n').findLast(value => value.startsWith('{'));
  const report = JSON.parse(line);
  if (checking) {
    assert.equal(report.status, 'OFFLINE_READY_NO_SPEND');
    assert.equal(report.paidRequests, 0);
    assert.equal(report.productionWrites, 0);
  }
  console.log(JSON.stringify({ ...report, temporaryLocalCredentialLoaded: true,
    credentialValueDisplayed: false, environmentFilesModified: false }));
} catch (error) {
  try {
    const line = typeof error.stdout === 'string' ? error.stdout.trim().split('\n').findLast(value => value.startsWith('{')) : null;
    const result = line ? JSON.parse(line) : null;
    if (result?.status === 'ISOLATED_CHILD_FAILED_STOP_NO_RETRY') console.log(JSON.stringify(result));
  } catch {}
  console.error('LOCAL_ENV_LAUNCH_BLOCKED_NO_SECRET_OUTPUT_NO_AUTOMATIC_RETRY');
  process.exitCode = 1;
}