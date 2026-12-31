import { NextResponse } from 'next/server';
import {
  readDeepside2HistoricalSearch,
  listDeepside2SavedPricingSnapshots,
  readDeepside2SavedPricingSnapshot,
  refreshDeepside2LiveResearchPricing,
  submitDeepside2LiveResearchSearch,
  DEEPSIDE2_WEBSITE_MAX_RESPONSE_BYTES,
} from '../../../../../lib/nba/deepside2Website';
import { isDeepside2SameOriginRequest } from '../../../../../lib/nba/deepside2RequestSecurity';
import {
  inspectNBAOperatorSession,
  NBAOperatorSessionError,
} from '../../../../../lib/nba/operatorSession';

export const runtime = 'nodejs';
export const maxDuration = 30;

const noStore = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie, Origin' };

function streamedJob(job: object) {
  let serialized: string | null = JSON.stringify(job);
  if (Buffer.byteLength(serialized, 'utf8') > DEEPSIDE2_WEBSITE_MAX_RESPONSE_BYTES) {
    throw new Error('DEEPSIDE2_RESPONSE_TOO_LARGE');
  }
  let offset = 0;
  const encoder = new TextEncoder();
  const body: ReadableStream<Uint8Array<ArrayBuffer>> = new ReadableStream({
    pull(controller) {
      if (serialized === null || offset >= serialized.length) {
        serialized = null;
        controller.close();
        return;
      }
      let end = Math.min(offset + 64 * 1024, serialized.length);
      const last = serialized.charCodeAt(end - 1);
      if (end < serialized.length && last >= 0xd800 && last <= 0xdbff) end--;
      controller.enqueue(encoder.encode(serialized.slice(offset, end)));
      offset = end;
    },
    cancel() { serialized = null; },
  });
  const headers: Record<string, string> = {
    ...noStore,
    'Content-Type': 'application/json; charset=utf-8',
    Vary: 'Cookie, Origin, Accept-Encoding',
  };
  return new NextResponse(body, { status: 200, headers });
}

function safeCode(error: unknown): string {
  if (error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)) return error.message;
  return 'DEEPSIDE2_RESEARCH_UNAVAILABLE';
}

function errorResponse(error: unknown) {
  const code = safeCode(error);
  const status = ['DEEPSIDE2_QUERY_INVALID', 'DEEPSIDE2_JOB_ID_INVALID', 'DEEPSIDE2_TARGET_DATE_INVALID',
    'DEEPSIDE2_PRICING_OFFSET_INVALID'].includes(code) ? 400
    : ['DEEPSIDE2_LOCAL_HISTORICAL_RUNTIME_UNAVAILABLE', 'DEEPSIDE2_PREVIEW_RUNTIME_UNAVAILABLE',
      'DEEPSIDE2_RESPONSE_TOO_LARGE'].includes(code) ? 503
      : 500;
  console.error('[deepside2-research]', code);
  return NextResponse.json({
    error: code === 'DEEPSIDE2_RESPONSE_TOO_LARGE'
      ? 'The research response exceeds the supported size limit.'
      : status === 503
      ? 'DeepSide 2 live research is not enabled in this environment.'
      : code === 'DEEPSIDE2_TARGET_DATE_INVALID' ? 'Select today or an upcoming date in Eastern Time.'
        : status === 400 ? 'The research request is invalid.' : 'DeepSide 2 could not complete this request.',
    code,
  }, { status, headers: noStore });
}

async function previewAuthorization(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return null;
  try {
    if (await inspectNBAOperatorSession(request)) return null;
  } catch (error) {
    const status = error instanceof NBAOperatorSessionError ? error.status : 503;
    return NextResponse.json({
      error: status === 403 ? 'Request origin was rejected.' : 'Research authentication is unavailable.',
      code: status === 403 ? 'ORIGIN_REJECTED' : 'OPERATOR_AUTH_UNAVAILABLE',
    }, { status, headers: noStore });
  }
  return NextResponse.json({ error: 'Sign in with your research passkey to continue.', code: 'OPERATOR_AUTH_REQUIRED' },
    { status: 401, headers: noStore });
}

export async function POST(request: Request) {
  if (!isDeepside2SameOriginRequest(request)) {
    return NextResponse.json({ error: 'Request origin was rejected.', code: 'ORIGIN_REJECTED' },
      { status: 403, headers: noStore });
  }
  const authorization = await previewAuthorization(request);
  if (authorization) return authorization;
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > 4096) {
    return NextResponse.json({ error: 'Research request is too large.', code: 'REQUEST_TOO_LARGE' },
      { status: 413, headers: noStore });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.', code: 'INVALID_JSON' },
      { status: 400, headers: noStore });
  }
  if (body && typeof body === 'object' && !Array.isArray(body)
    && Object.keys(body).join(',') === 'refreshJobId'
    && typeof (body as { refreshJobId?: unknown }).refreshJobId === 'string') {
    try {
      const job = await refreshDeepside2LiveResearchPricing((body as { refreshJobId: string }).refreshJobId);
      if (!job) return NextResponse.json({ error: 'Research session not found.', code: 'JOB_NOT_FOUND' },
        { status: 404, headers: noStore });
      return streamedJob(job);
    } catch (error) {
      return errorResponse(error);
    }
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !['query', 'query,targetDate'].includes(Object.keys(body).sort().join(','))
    || typeof (body as { query?: unknown }).query !== 'string'
    || 'targetDate' in body && typeof body.targetDate !== 'string') {
    return NextResponse.json({ error: 'A natural-language NBA research query is required.', code: 'INVALID_REQUEST' },
      { status: 400, headers: noStore });
  }
  try {
    const { query, targetDate } = body as { query: string; targetDate?: string };
    const job = targetDate === undefined
      ? await submitDeepside2LiveResearchSearch(query)
      : await submitDeepside2LiveResearchSearch(query, targetDate);
    return NextResponse.json(job, {
      status: job.status === 'COMPLETED' ? 200 : 202,
      headers: noStore,
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function GET(request: Request) {
  const authorization = await previewAuthorization(request);
  if (authorization) return authorization;
  const url = new URL(request.url);
  const jobId = url.searchParams.get('jobId');
  const keys = [...url.searchParams.keys()].sort().join(',');
  if (!jobId || !['jobId', 'jobId,pricingSnapshotJobId', 'jobId,pricingSnapshotsOffset'].includes(keys)) {
    return NextResponse.json({ error: 'A stored research session is required.', code: 'INVALID_JOB_REQUEST' },
      { status: 400, headers: noStore });
  }
  try {
    const snapshotJobId = url.searchParams.get('pricingSnapshotJobId');
    const offset = url.searchParams.get('pricingSnapshotsOffset');
    if (offset !== null && !/^(0|[1-9]\d{0,6})$/.test(offset)) {
      throw new Error('DEEPSIDE2_PRICING_OFFSET_INVALID');
    }
    const job = snapshotJobId !== null ? await readDeepside2SavedPricingSnapshot(jobId, snapshotJobId)
      : offset !== null ? await listDeepside2SavedPricingSnapshots(jobId, Number(offset))
        : await readDeepside2HistoricalSearch(jobId);
    if (!job) return NextResponse.json({ error: 'Research session not found.', code: 'JOB_NOT_FOUND' },
      { status: 404, headers: noStore });
    return streamedJob(job);
  } catch (error) {
    return errorResponse(error);
  }
}
