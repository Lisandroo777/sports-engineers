import { getResearchSession } from '../../../../../lib/ai/agent/sessionStore';
import { auditSavedNBASession } from '../../../../../lib/nba/savedSessionAudit';
import { savedResearchReadAuthorized } from '../../../../../lib/nba/savedResearchAccess';
import { withCachedOddsOnly } from '../../../../../lib/odds/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const sessionId = '3c77e69f-8d25-44ed-8fb6-3df88248faad';
const date = '2026-11-07';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };

export async function POST(request: Request) {
  if (process.env.VERCEL_ENV !== 'preview') return Response.json({ error: 'Unavailable.' }, { status: 404, headers });
  if (!savedResearchReadAuthorized(request, sessionId, date)) {
    return Response.json({ error: 'Access denied.' }, { status: 403, headers });
  }
  try {
    return await withCachedOddsOnly(async () => {
      const session = await getResearchSession(sessionId);
      if (!session || session.sport !== 'nba' || session.date !== date) {
        return Response.json({ error: 'Saved session unavailable.' }, { status: 404, headers });
      }
      const result = auditSavedNBASession(session);
      return Response.json({ sessionId, date, evaluatedAt: result.evaluatedAt, counts: result.counts,
        stageCounts: result.stageCounts, countMeaning: result.countMeaning, stagePolicy: result.stagePolicy,
        paidRequests: 0, storageWrites: 0 }, { headers });
    });
  } catch {
    return Response.json({ error: 'Session diagnostic unavailable.' }, { status: 503, headers });
  }
}