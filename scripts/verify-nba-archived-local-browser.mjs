import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const browserModule = '/private/tmp/deepside-purchase-browser/node_modules/playwright-core';
assert.equal(process.argv.length, 2, 'UNEXPECTED_ARGUMENTS');
assert.ok(existsSync(browserModule), 'EXISTING_PLAYWRIGHT_REQUIRED');
const socket = createServer();
socket.listen(0, '127.0.0.1');
await once(socket, 'listening');
const port = socket.address().port;
await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()));
const env = { HOME: process.env.HOME, PATH: process.env.PATH, NODE_ENV: 'development', NEXT_TELEMETRY_DISABLED: '1',
  NEXT_DIST_DIR: '.next-nba-archived-browser-validation', NBA_HISTORICAL_PURCHASE_RUN_ID: 'c15fdb23-2a38-45a6-bc98-784a76711d0c',
  NBA_HISTORICAL_PURCHASE_SUBDIRECTORY: 'original-YtnO9A',
  NBA_HISTORICAL_PURCHASE_SHA256: 'cfe5ce76f13b52a917dced40f7e2a02060739b5b38e7465b8e183a18a4878250',
  NBA_BROWSER_MODULE: browserModule, NBA_HISTORICAL_PREVIEW: `http://127.0.0.1:${port}`,
  NBA_ARCHIVED_RECOVERY_BROWSER: '1', NBA_ARCHIVED_GENUINE_BROWSER: '1' };
for (const name of ['THE_ODDS_API_KEY', 'ODDS_API_KEY', 'OPENAI_API_KEY', 'BLOB_READ_WRITE_TOKEN', 'KV_REST_API_URL',
  'KV_REST_API_TOKEN', 'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'DEEPSIDE_SHARED_ACQUISITION_REDIS_URL',
  'DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN', 'PAID_RESEARCH_OPERATOR_SECRET', 'VERCEL_ENV']) env[name] = '';
for (const name of ['ODDS_AUTO_REFRESH', 'NBA_ODDS_AUTO_REFRESH', 'ODDS_ALLOW_PAID_REFRESH', 'NBA_FULL_SLATE_PAID_RESEARCH',
  'NBA_PROSPECTIVE_COLLECTION_ENABLED', 'PAID_RESEARCH_PRIVATE_DEPLOYMENT']) env[name] = 'false';
const server = spawn(process.execPath, [join(root, 'node_modules/next/dist/bin/next'), 'dev', root, '--webpack',
  '--hostname', '127.0.0.1', '--port', String(port)], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
const serverClosed = once(server, 'exit');
let output = '';
let result;
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LOCAL_SERVER_START_TIMEOUT')), 60000);
    const inspect = chunk => {
      output = (output + String(chunk)).slice(-16000);
      if (output.includes('Ready in')) { clearTimeout(timer); resolve(); }
    };
    server.stdout.on('data', inspect);
    server.stderr.on('data', inspect);
    server.once('error', error => { clearTimeout(timer); reject(error); });
    server.once('exit', () => { clearTimeout(timer); reject(new Error('LOCAL_SERVER_EXITED')); });
  });
  const tests = spawn(process.execPath, ['--test', join(root, 'components/nbaPurchasedRecovery.browser.test.mjs')],
    { cwd: root, env, stdio: 'inherit' });
  [result] = await once(tests, 'exit');
  if (result !== 0) console.error(output);
} finally {
  if (server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM');
    const force = setTimeout(() => server.kill('SIGKILL'), 5000);
    await serverClosed;
    clearTimeout(force);
  }
}
console.log(JSON.stringify({ check: 'local-original-website', exitCode: result, paidRequests: 0, serverStopped: true }));
process.exitCode = result === 0 ? 0 : 1;