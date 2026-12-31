import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { installLocalTypeScriptLoader } from '../../../scripts/verify-nba-seasonal-research.mjs';

const [cli, socket, serialized] = process.argv.slice(2);
const execFileAsync = promisify(execFile);
globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };
const hook = installLocalTypeScriptLoader();
const { produceV1DiscoveryEvidence } = await import('./v1DiscoveryProducer.ts');
let dispatches = 0;
try {
  await produceV1DiscoveryEvidence(JSON.parse(serialized), {
    operatorSecret: 'fixture-operator-secret-never-a-real-credential',
    evidenceSecret: 'fixture-evidence-secret-never-a-real-credential',
    apiKey: 'fixtureKeyNotReal123456789',
    redis: { async execute(script, keys, args) {
      const { stdout } = await execFileAsync(cli, ['-s', socket, '--json', 'EVAL', script, String(keys.length), ...keys, ...args]);
      return JSON.parse(stdout);
    } },
    archive: { save: async () => { throw new Error('UNEXPECTED'); }, read: async () => null },
    dispatch: async () => { dispatches += 1; throw new Error('UNEXPECTED_DISPATCH'); },
  });
  process.stdout.write(JSON.stringify({ result: 'unexpected', dispatches }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: error.message, noRetry: error.noRetry, dispatches }));
} finally { hook.deregister(); }