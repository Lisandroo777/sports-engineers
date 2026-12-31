import { NBA_FULL_SLATE_MARKETS } from '../../../../../lib/nba/fullSlateScope';
import { readNBAOperatorSession } from '../../../../../lib/nba/operatorSession';
import { readNBAOperatorPasskeyTestAuthorization } from '../../../../../lib/nba/operatorPasskey';
import { verifyNBASlateBatchGrant } from '../../../../../lib/nba/operatorGrant';
import { readV1FullSlateReceiptRuns } from '../../../../../lib/nba/prediction/v1FullSlateExecutionCoordinator';
import { withV1HostedCoordinator } from '../../../../../lib/nba/prediction/v1AcquisitionConsistencyGate';
import { enqueueV1FullSlateJob, readV1FullSlateJob } from '../../../../../lib/nba/prediction/v1FullSlateWorker';
import { isValidSlateDate } from '../../../../../lib/dateModel';
import { coordinatorBridgeEnabled, coordinatorRequiresBridge, forwardToNBACoordinator } from '../../../../../lib/nba/coordinatorBridge';
import { ensureV1WorkerResultSession } from '../../../../../lib/nba/prediction/v1WorkerResultSession';
import { getResearchSession } from '../../../../../lib/ai/agent/sessionStore';
import { savedResearchReadCookie } from '../../../../../lib/nba/savedResearchAccess';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const gameIdPattern = /^[A-Za-z0-9_-]{1,80}$/;
const safeFailures = new Set(['V1_ACQUISITION_CONSISTENCY_UNPROVEN', 'V1_SLATE_WORKER_INVALID',
  'V1_SLATE_WORKER_QUEUE_INVALID', 'V1_SLATE_EXECUTION_AUTHORIZATION_INVALID',
  'V1_SLATE_EXECUTION_AUTHORIZATION_EXPIRED', 'V1_SLATE_EXECUTION_SEARCH_SCOPE_CHANGED',
  'HOSTED_ACQUISITION_QUEUE_UNAVAILABLE']);
function safeFailure(error: unknown) {
  return error instanceof Error && safeFailures.has(error.message) ? error.message : 'HOSTED_ACQUISITION_UNAVAILABLE';
}

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return Response.json({ code: 'PREVIEW_ONLY' }, { status: 403, headers });
  if (coordinatorRequiresBridge()) return Response.json({ code: 'OPERATOR_REQUIRED' }, { status: 403, headers });
  if (!await readNBAOperatorSession(request)) return Response.json({ code: 'OPERATOR_REQUIRED' }, { status: 403, headers });
  if (coordinatorBridgeEnabled()) {
    try { return await forwardToNBACoordinator(request); }
    catch {
      console.error('[nba-hosted-acquisition] coordinator bridge unavailable');
      return Response.json({ code: 'HOSTED_ACQUISITION_UNAVAILABLE' }, { status: 503, headers });
    }
  }
  let input: unknown;
  try {
    const body = await request.text();
    if (Buffer.byteLength(body) > 2048) throw new Error('BODY_TOO_LARGE');
    input = JSON.parse(body);
  } catch {
    return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).sort().join(',') !== 'date,executionId,gameId'
    || !('executionId' in input) || typeof input.executionId !== 'string' || !uuid.test(input.executionId)
    || !('date' in input) || typeof input.date !== 'string' || !isValidSlateDate(input.date)
    || !('gameId' in input) || typeof input.gameId !== 'string' || !gameIdPattern.test(input.gameId)) {
    return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  }
  const { executionId, date, gameId } = input;
  const token = request.headers.get('x-deepside-nba-operator-grant');
  const grant = verifyNBASlateBatchGrant(token, process.env.PAID_RESEARCH_OPERATOR_SECRET, { date });
  if (!grant?.testAuthorization?.id || !token) {
    return Response.json({ code: 'EXACT_PASSKEY_GRANT_REQUIRED' }, { status: 403, headers });
  }
  try {
    const authorization = await readNBAOperatorPasskeyTestAuthorization(request);
    if (authorization.authorization?.id !== grant.testAuthorization.id) {
      return Response.json({ code: 'TEST_AUTHORIZATION_MISMATCH' }, { status: 403, headers });
    }
    const runs = await readV1FullSlateReceiptRuns(executionId, date);
    if (runs.length !== 1 || runs[0].gameId !== gameId) {
      return Response.json({ code: 'PLAN_SCOPE_MISMATCH' }, { status: 403, headers });
    }
    const scope = { executionId, date, query: 'NBA full slate', markets: [...NBA_FULL_SLATE_MARKETS],
      selectedGameIds: [gameId] };
    const job = await withV1HostedCoordinator(runs[0].eventId, () => enqueueV1FullSlateJob(scope, token));
    if (!job) throw new Error('HOSTED_ACQUISITION_QUEUE_UNAVAILABLE');
    return Response.json({ status: job.status, executionId }, { status: 202, headers });
  } catch (error) {
    console.error('[nba-hosted-acquisition] queue failed', { code: safeFailure(error) });
    return Response.json({ code: 'HOSTED_ACQUISITION_UNAVAILABLE', executionId }, { status: 503, headers });
  }
}

export async function GET(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return Response.json({ code: 'PREVIEW_ONLY' }, { status: 403, headers });
  if (coordinatorRequiresBridge()) return Response.json({ code: 'OPERATOR_REQUIRED' }, { status: 403, headers });
  if (!await readNBAOperatorSession(request)) return Response.json({ code: 'OPERATOR_REQUIRED' }, { status: 403, headers });
  if (coordinatorBridgeEnabled()) {
    try { return await forwardToNBACoordinator(request); }
    catch {
      console.error('[nba-hosted-acquisition] coordinator bridge unavailable');
      return Response.json({ code: 'HOSTED_ACQUISITION_STATUS_UNAVAILABLE' }, { status: 503, headers });
    }
  }
  const params = new URL(request.url).searchParams;
  const id = params.get('executionId');
  if (params.size !== 1 || !id || !uuid.test(id)) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers });
  try {
    const job = await readV1FullSlateJob(id);
    if (!job) return Response.json({ code: 'NOT_FOUND' }, { status: 404, headers });
    let responseHeaders: Record<string, string> = headers;
    let researchSessionId: string | undefined;
    if (job.status === 'COMPLETED') {
      let session = await getResearchSession(id);
      if (!session) {
        await ensureV1WorkerResultSession(job.scope);
        session = await getResearchSession(id);
      }
      if (!session || session.sport !== 'nba' || session.date !== job.scope.date
        || session.nbaV1Discovery?.snapshotOnly !== true) throw new Error('V1_RESULT_SESSION_UNAVAILABLE');
      researchSessionId = id;
      responseHeaders = { ...headers, 'Set-Cookie': savedResearchReadCookie(id, job.scope.date) };
    }
    return Response.json({ executionId: id, status: job.status, progress: job.progress,
      failures: job.failures, error: job.error, ...(researchSessionId ? { researchSessionId } : {}) },
    { headers: responseHeaders });
  } catch (error) {
    console.error('[nba-hosted-acquisition] status failed', { code: safeFailure(error) });
    return Response.json({ code: 'HOSTED_ACQUISITION_STATUS_UNAVAILABLE' }, { status: 503, headers });
  }
}
