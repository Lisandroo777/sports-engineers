import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Deepside2ExecutionStateStore } from './executionStateCore.ts';

const execFileAsync = promisify(execFile);
const [redisCli, socket, jobId, owner, mode, verifiedHash, computedHash] = process.argv.slice(2);
if (![redisCli, socket, jobId, owner, mode, verifiedHash, computedHash].every(Boolean)) {
  throw new Error('CHILD_ARGUMENTS_INVALID');
}
globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };

const redis = {
  async execute(script, keys, args) {
    const { stdout } = await execFileAsync(redisCli,
      ['-s', socket, '--json', 'EVAL', script, String(keys.length), ...keys, ...args.map(String)],
      { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', NODE_ENV: 'test' }, timeout: 5000 });
    return JSON.parse(stdout.trim());
  },
};

const store = new Deepside2ExecutionStateStore(redis);
let output;
if (mode === 'claim-and-exit') {
  const [claimed] = await store.discover(owner, 1, 600);
  if (!claimed || claimed.snapshot.record.jobId !== jobId
    || claimed.snapshot.record.phase !== 'PLANNED') throw new Error('INITIAL_QUEUE_DISCOVERY_FAILED');
  const checkpoint = await store.advance(jobId, claimed.ownership, claimed.snapshot.record.revision,
    'INPUTS_VERIFIED', verifiedHash);
  output = {
    status: checkpoint.record.status, phase: checkpoint.record.phase,
    revision: checkpoint.record.revision, leaseEpoch: checkpoint.record.leaseEpoch,
  };
} else if (mode === 'resume-after-restart') {
  const before = await store.readRequired(jobId);
  if (before.record.status !== 'RUNNING' || before.lease.active
    || before.record.phase !== 'INPUTS_VERIFIED') throw new Error('RESTART_STATE_NOT_RESUMABLE');
  const [claimed] = await store.discover(owner, 1, 1000);
  if (!claimed || claimed.snapshot.record.jobId !== jobId
    || claimed.snapshot.record.leaseEpoch !== before.record.leaseEpoch + 1) {
    throw new Error('RESTART_QUEUE_DID_NOT_DISCOVER_JOB');
  }
  const advanced = await store.advance(jobId, claimed.ownership, claimed.snapshot.record.revision,
    'COMPUTED', computedHash);
  output = {
    status: advanced.record.status,
    phase: advanced.record.phase,
    revision: advanced.record.revision,
    leaseEpoch: advanced.record.leaseEpoch,
    paidAcquisition: advanced.record.paidAcquisition,
    publication: advanced.record.publication,
  };
} else {
  throw new Error('CHILD_MODE_INVALID');
}

process.stdout.write(JSON.stringify(output));
