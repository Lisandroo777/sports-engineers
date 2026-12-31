import { nbaCronAuthorized } from '../../../../../lib/nba/prospectiveLedger/cronSecurity';
import { failV1FinderHandoff, runV1FullSlateWorkerStep } from '../../../../../lib/nba/prediction/v1FullSlateWorker';
import { runV1FullSlatePreparationWorkerStep } from '../../../../../lib/nba/prediction/v1FullSlatePreparationWorker';
import { runV1SlateWorkerTick } from '../../../../../lib/nba/prediction/v1WorkerTick';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const headers = { 'Cache-Control': 'private, no-store' };
const maxSteps = 8;
const startDeadlineMs = 60_000;

function handoffEnabled() {
  return process.env.NBA_V1_FINDER_WORKER_HANDOFF === 'true';
}

function enabled() {
  return process.env.VERCEL_ENV === 'preview' && process.env.NBA_V1_HOSTED_SLATE_WORKER_ENABLED === 'true'
    && process.env.NBA_V1_DURABLE_WORKER_SEARCH === 'true';
}

function failureCode(error: unknown) {
  if (!(error instanceof Error)) return 'WORKER_STEP_FAILED';
  if (error.message === 'V1_SLATE_WORKER_LEASE_LOST' || error.message === 'STALE_LEASE') return 'WORKER_LEASE_LOST';
  if (error.message === 'V1_ACQUISITION_CONSISTENCY_UNPROVEN') return 'WORKER_CONSISTENCY_UNPROVEN';
  if (error.message === 'V1_SLATE_WORKER_INVALID' || error.message === 'V1_SLATE_WORKER_QUEUE_INVALID'
    || error.message === 'V1_PREPARATION_WORKER_QUEUE_INVALID'
    || error.message === 'INVALID_STATE') return 'WORKER_STATE_INVALID';
  if (error.name === 'TimeoutError' || error.name === 'AbortError'
    || error instanceof TypeError && error.message === 'fetch failed'
    || /^Durable KV request failed \((?:408|429|500|502|503|504)\)$/.test(error.message)) return 'WORKER_TRANSPORT_FAILED';
  return 'WORKER_STEP_FAILED';
}

// A scheduler must independently invoke this endpoint. Enabling it does not
// create a schedule or authorize a new plan; the worker consumes signed jobs.
export async function GET(request: Request) {
  if (!nbaCronAuthorized(request.headers.get('authorization'))) {
    return Response.json({ error: 'Access denied.' }, { status: 401, headers });
  }
  if (new URL(request.url).search) {
    return Response.json({ error: 'Parameters are not accepted.' }, { status: 400, headers });
  }
  if (!enabled()) {
    return Response.json({ status: 'DISABLED' }, { status: 409, headers });
  }
  const handoff = handoffEnabled();
  if (handoff !== (request.headers.get('x-deepside-finder-handoff') === '1')) {
    return Response.json({ error: 'Worker handoff configuration mismatch.' }, { status: 409, headers });
  }
  try {
    const deadline = performance.now() + startDeadlineMs;
    let steps = 0;
    while (steps < maxSteps && performance.now() < deadline) {
      // Approved acquisitions have short-lived grants; do not delay them for preparation.
      const job = await runV1SlateWorkerTick(
        handoff ? () => runV1FullSlateWorkerStep(undefined, { finderHandoff: true }) : runV1FullSlateWorkerStep,
        runV1FullSlatePreparationWorkerStep);
      if (!job) break;
      steps++;
      if ('handoff' in job && job.handoff) {
        return Response.json({ status: 'STEPS_FINISHED', steps, handoff: job.handoff }, { headers });
      }
      if (job.status === 'QUEUED') break;
    }

    return Response.json({ status: steps ? 'STEPS_FINISHED' : 'IDLE', steps }, { headers });
  } catch (error) {
    console.error('[nba-slate-worker] dispatch failed', { code: failureCode(error) });
    return Response.json({ error: 'Worker step unavailable; inspect job status before retrying.' }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
    if (!nbaCronAuthorized(request.headers.get('authorization'))) {
      return Response.json({ error: 'Access denied.' }, { status: 401, headers });
    }
    if (!enabled() || !handoffEnabled() || request.headers.get('x-deepside-finder-handoff') !== '1') {
      return Response.json({ status: 'DISABLED' }, { status: 409, headers });
    }
    if (new URL(request.url).search || request.headers.get('content-type') !== 'application/json') {
      return Response.json({ error: 'Invalid request.' }, { status: 400, headers });
    }
    if (!request.body) return Response.json({ error: 'Invalid request.' }, { status: 400, headers });
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > 512) {
        await reader.cancel();
        return Response.json({ error: 'Invalid request.' }, { status: 400, headers });
      }
      chunks.push(value);
    }
    let value: unknown;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { return Response.json({ error: 'Invalid request.' }, { status: 400, headers }); }
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).sort().join(',') !== 'code,executionId,finderLease,runId'
      || !('executionId' in value) || typeof value.executionId !== 'string'
      || !('runId' in value) || typeof value.runId !== 'string'
      || !('code' in value) || typeof value.code !== 'string'
      || !('finderLease' in value) || !value.finderLease || typeof value.finderLease !== 'object'
      || Array.isArray(value.finderLease)
      || Object.keys(value.finderLease).sort().join(',') !== 'epoch,owner'
      || !('owner' in value.finderLease) || typeof value.finderLease.owner !== 'string'
      || !/^[a-f0-9]{64}$/.test(value.finderLease.owner)
      || !('epoch' in value.finderLease) || typeof value.finderLease.epoch !== 'number'
      || !Number.isSafeInteger(value.finderLease.epoch)
      || value.finderLease.epoch < 1) {
      return Response.json({ error: 'Invalid request.' }, { status: 400, headers });
    }
    try {
      await failV1FinderHandoff({ executionId: value.executionId, runId: value.runId, code: value.code,
        finderLease: { owner: value.finderLease.owner, epoch: value.finderLease.epoch } });
      return Response.json({ status: 'RECORDED' }, { headers });
    } catch (error) {
      console.error('[nba-slate-worker] handoff failure report rejected', { code: failureCode(error) });
      return Response.json({ error: 'Worker report unavailable; inspect job status.' }, { status: 503, headers });
  }
}
