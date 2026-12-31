import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isHistoricalNBAExecution } from '../../../../../lib/nba/historicalExecution';

export async function GET() {
  try {
    const bytes = await readFile(join(process.cwd(), 'data', 'nba', 'verified-execution.json'));
    const artifact: unknown = JSON.parse(bytes.toString('utf8'));
    if (!isHistoricalNBAExecution(artifact)) throw new Error('INVALID_HISTORICAL_EXECUTION');
    return Response.json(artifact, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'Historical execution unavailable' }, { status: 503,
      headers: { 'Cache-Control': 'no-store' } });
  }
}