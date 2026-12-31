import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, NO_COLOR: '1' };
const run = (args, stdio = 'inherit') => execFileSync(process.execPath, args, { cwd: root, env, stdio, encoding: 'utf8' });
run([`${root}node_modules/vitest/vitest.mjs`, 'run', 'scripts/nba-injury-local.test.ts', 'lib/nba/intelligence/refresh.test.ts', 'lib/nba/intelligence/adapters/officialInjuries.test.ts']);
run([`${root}node_modules/eslint/bin/eslint.js`, 'scripts/nba-injury-local.ts', 'scripts/nba-injury-local.cli.ts', 'scripts/nba-injury-local.test.ts', 'scripts/collect-nba-injuries-local.mjs', 'scripts/verify-nba-injury-local.mjs']);
run([`${root}node_modules/typescript/bin/tsc`, '--noEmit']);
const receipt = JSON.parse(run([`${root}scripts/collect-nba-injuries-local.mjs`, `${root}scripts/nba-injury-local.unapproved.json`], 'pipe'));
assert.equal(receipt.storageWrites, 0);
assert.equal(receipt.productionWrites, 0);
assert.equal(receipt.networkRequests, 0);
assert.equal(receipt.paidRequests, 0);
assert.equal(receipt.clearance, false);
assert.deepEqual(receipt.targets.map(target => target.gameId), ['401909907', '401909908']);
console.log(JSON.stringify({ verification: 'PASS', receipt }, null, 2));