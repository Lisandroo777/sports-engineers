import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './isolated-nba-test-safety.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode, directoryArg, runId] = process.argv.slice(2);
assert.equal(mode, '--offline');
assert.ok(directoryArg && /^[a-z0-9][a-z0-9-]{1,100}$/.test(runId ?? ''));
const directory = realpathSync(directoryArg);
assert.ok(directory.startsWith('/private/var/folders/') && directory.includes('/deepside-nba-isolated-'));
globalThis.fetch = async () => { throw new Error('OFFLINE_EXPORT_NETWORK_DENIED'); };
const load = name => JSON.parse(readFileSync(resolve(directory, `${name}.json`)));
const checkpoint = load('pre-dispatch-inputs');
assert.equal(sha256(JSON.stringify(checkpoint.snapshot)), checkpoint.sha256);
for (const receipt of checkpoint.snapshot.receipts) assert.equal(sha256(receipt.body), receipt.sha256);
const rawBytes = readFileSync(resolve(directory, 'original-response.json'));
const raw = JSON.parse(rawBytes);
const parent = load('parent-execution');
assert.equal(parent.paidRequests, 1);
assert.ok(Number.isInteger(parent.creditsCharged) && parent.creditsCharged >= 0 && parent.creditsCharged <= 2);
const lock = JSON.parse(readFileSync(resolve(root, `reports/.isolated-nba-test-locks/${raw.data.id}-${runId}.json`)));
assert.equal(lock.runId, runId);
assert.equal(lock.status, 'DISPATCH_CLAIMED_NO_RETRY');
assert.equal(lock.manifestSHA256, checkpoint.snapshot.inputs.manifestSHA256);
const hook = installLocalTypeScriptLoader();
try {
  const { buildHistoricalNBAExecution } = await import('../lib/nba/historicalExecution.ts');
  const results = load('research-results');
  const session = load('research-session');
  const availability = load('availability-evidence');
  const artifact = buildHistoricalNBAExecution({ runId, date: session.date,
  capturedAt: session.generatedAt, observedAt: raw.observedAt,
  rawResponseSHA256: sha256(rawBytes), checkpointSHA256: checkpoint.sha256, results,
  evidenceSummary: { historyEligiblePlayers: availability.historyEligiblePlayers,
    eightGameCoveragePlayers: availability.eightGameCoveragePlayers,
    confirmedAvailablePlayers: availability.confirmedAvailablePlayers,
    modelEvidenceReadyPlayers: availability.modelEvidenceReadyPlayers } });
  const output = resolve(root, 'data/nba/verified-execution.json');
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify(artifact, null, 2) + '\n');
  console.log(JSON.stringify({ status: 'EXPORTED_HISTORICAL_ONLY', runId, output,
    cards: artifact.modes.BEST.exactTotal, artifactSHA256: sha256(readFileSync(output)), paidRequests: 0 }));
} finally { hook.deregister(); }