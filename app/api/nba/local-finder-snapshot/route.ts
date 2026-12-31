import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const response = (body: object, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store' },
});
const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
  && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const file = process.env.NBA_LOCAL_FINDER_SNAPSHOT_PATH;
  if (process.env.NODE_ENV !== 'development' || !file || !path.isAbsolute(file)
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    return response({ status: 'disabled' }, 404);
  }
  const date = url.searchParams.get('date');
  if (!date || !validDate(date)) return response({ status: 'invalid_date' }, 400);
  try {
    const bytes = await readFile(file);
    if (bytes.length > 10 * 1024 * 1024) return response({ status: 'corrupt' }, 422);
    const snapshot = JSON.parse(bytes.toString('utf8'));
    if (snapshot?.version !== 1 || snapshot.snapshotStatus !== 'ACTIVE_SNAPSHOT'
      || typeof snapshot.slateDate !== 'string' || !validDate(snapshot.slateDate)
      || typeof snapshot.generatedAt !== 'string' || !Number.isFinite(Date.parse(snapshot.generatedAt))
      || !Array.isArray(snapshot.cards) || !/^[a-f0-9]{64}$/.test(snapshot.cardsSha256 ?? '')
      || createHash('sha256').update(JSON.stringify(snapshot.cards)).digest('hex') !== snapshot.cardsSha256
      || snapshot.cards.some((card: unknown) => !card || typeof card !== 'object' || Array.isArray(card))) {
      return response({ status: 'corrupt' }, 422);
    }
    if (snapshot.slateDate !== date) return response({ status: 'wrong_date', slateDate: snapshot.slateDate }, 409);
    return response({ status: 'available', slateDate: snapshot.slateDate, generatedAt: snapshot.generatedAt, cards: snapshot.cards });
  } catch (error) {
    return response({ status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'corrupt' }, 422);
  }
}