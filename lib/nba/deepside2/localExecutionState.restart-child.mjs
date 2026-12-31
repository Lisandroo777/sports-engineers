import { createDeepside2LocalExecutionStateStore } from './localExecutionState.ts';

const [rootDir, jobId, owner, mode] = process.argv.slice(2);
globalThis.fetch = () => { throw new Error('NETWORK_FORBIDDEN'); };
const store = createDeepside2LocalExecutionStateStore({ rootDir });
if (mode === 'worker-first' || mode === 'worker-resume') {
  const { createDeepside2LocalArtifactStore } = await import('./localArtifacts.ts');
  const { runDeepside2HistoricalBatch } = await import('./historicalWorker.ts');
  const artifacts = await createDeepside2LocalArtifactStore({ rootDir });
  const encoder = new TextEncoder();
  const operations = {
    inputsVerified() {
      if (mode === 'worker-resume') throw new Error('CHECKPOINT_REPROCESSED');
      return encoder.encode('verified');
    },
    async computed({ artifacts: inputs }) {
      if (new TextDecoder().decode(inputs.inputsVerified) !== 'verified') throw new Error('CHECKPOINT_MISSING');
      if (mode === 'worker-first') {
        process.stdout.write('CHECKPOINT_READY\n');
        await new Promise(() => {});
      }
      return encoder.encode('computed');
    },
    reconciled() { return encoder.encode('reconciled'); },
  };
  const results = await runDeepside2HistoricalBatch({ state: store, artifacts, operations }, owner, 1, 1500);
  if (results.length !== 1 || results[0].jobId !== jobId || results[0].outcome !== 'COMPLETED') {
    throw new Error('CHILD_WORKER_FAILED');
  }
  process.stdout.write(JSON.stringify({ outcome: results[0].outcome, phase: results[0].snapshot.record.phase }));
} else {
  const [claim] = await store.discover(owner, 1, mode === 'race' ? 30000 : 1500);
  if (mode === 'race') {
    process.stdout.write(JSON.stringify({ claimed: Boolean(claim) }));
    process.exit(0);
  }
  if (!claim || claim.snapshot.record.jobId !== jobId) throw new Error('CHILD_CLAIM_FAILED');
  const phase = mode === 'first' ? 'INPUTS_VERIFIED' : 'COMPUTED';
  const hash = (mode === 'first' ? 'b' : 'c').repeat(64);
  const checkpoint = await store.advance(jobId, claim.ownership, claim.snapshot.record.revision, phase, hash);
  process.stdout.write(JSON.stringify({
    phase: checkpoint.record.phase,
    epoch: checkpoint.record.leaseEpoch,
    owner: claim.ownership.owner,
  }));
}
