import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { claimV1AcquisitionDispatch } from './v1AcquisitionDispatchClaim.ts';

const [cli, socket, serialized] = process.argv.slice(2);
const execFileAsync = promisify(execFile);
const redis = { async execute(script, keys, args) {
  const { stdout } = await execFileAsync(cli, ['-s', socket, '--json', 'EVAL', script, String(keys.length), ...keys, ...args]);
  return JSON.parse(stdout);
} };
let dispatches = 0;
try {
  await claimV1AcquisitionDispatch(redis, JSON.parse(serialized));
  dispatches += 1;
  console.log(JSON.stringify({ error: null, dispatches }));
} catch (error) {
  console.log(JSON.stringify({ error: error.message, dispatches }));
}