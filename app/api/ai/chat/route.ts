import { NextResponse } from 'next/server';
import { submitDeepside2HistoricalSearch } from '../../../../lib/nba/deepside2Website';
import { isDeepside2SameOriginRequest } from '../../../../lib/nba/deepside2RequestSecurity';

export const runtime = 'nodejs';
export const maxDuration = 30;

const noStore = { 'Cache-Control': 'private, no-store, max-age=0' };

function extractQuery(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  if (Object.keys(body).length === 1 && typeof body.query === 'string') return body.query;
  if (Object.keys(body).length !== 1 || !Array.isArray(body.messages) || body.messages.length > 24) return null;
  for (const message of [...body.messages].reverse()) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) continue;
    const item = message as Record<string, unknown>;
    if (item.role === 'user' && typeof item.content === 'string') return item.content;
  }
  return null;
}

export async function POST(request: Request) {
  if (!isDeepside2SameOriginRequest(request)) {
    return NextResponse.json({ error: 'Request origin was rejected.', code: 'ORIGIN_REJECTED' },
      { status: 403, headers: noStore });
  }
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
  const query = extractQuery(body);
  if (!query) {
    return NextResponse.json({ error: 'A natural-language NBA research query is required.', code: 'INVALID_REQUEST' },
      { status: 400, headers: noStore });
  }
  try {
    const job = await submitDeepside2HistoricalSearch(query);
    return NextResponse.json(job, {
      status: job.status === 'COMPLETED' ? 200 : 202,
      headers: noStore,
    });
  } catch (error) {
    const code = error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)
      ? error.message
      : 'DEEPSIDE2_RESEARCH_UNAVAILABLE';
    const status = code === 'DEEPSIDE2_QUERY_INVALID' ? 400
      : code === 'DEEPSIDE2_LOCAL_HISTORICAL_RUNTIME_UNAVAILABLE' ? 503 : 500;
    console.error('[deepside2-chat]', code);
    return NextResponse.json({
      error: status === 503
        ? 'DeepSide 2 historical research is not enabled in this environment.'
        : status === 400 ? 'The research request is invalid.' : 'DeepSide 2 could not complete this request.',
      code,
    }, { status, headers: noStore });
  }
}
