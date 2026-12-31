import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { rankCompactResearch, type CompactRankableCard, type CompactRankingMode } from '../../../../lib/nba/compactRankings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const respond = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (process.env.NODE_ENV !== 'development'
    || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return respond({ status: 'disabled' }, 404);
  let pointerPath = process.env.NBA_LOCAL_COMPACT_POINTER_PATH;
  if (!pointerPath) {
    const configPath = process.env.NBA_LOCAL_COORDINATOR_CONFIG;
    if (!configPath?.startsWith('/private/tmp/')) return respond({ status: 'disabled' }, 404);
    try {
      if (await realpath(configPath) !== configPath) throw new Error('CONFIG_INVALID');
      const config = JSON.parse(await readFile(configPath, 'utf8'));
      if (typeof config.outputDir !== 'string' || !config.outputDir.startsWith('/private/tmp/')
        || await realpath(config.outputDir) !== config.outputDir) throw new Error('CONFIG_INVALID');
      pointerPath = path.join(config.outputDir, 'finder-compact-pointer.json');
    } catch { return respond({ status: 'disabled' }, 404); }
  }
  if (!path.isAbsolute(pointerPath)) return respond({ status: 'disabled' }, 404);
  const date = url.searchParams.get('date');
  const page = Number(url.searchParams.get('page') ?? '1');
  const mode = url.searchParams.get('mode') ?? 'saved';
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isSafeInteger(page) || page < 1
    || !['saved', 'probability', 'value'].includes(mode)) return respond({ status: 'invalid_request' }, 400);
  try {
    const pointer = JSON.parse(await readFile(pointerPath, 'utf8'));
    if (pointer.schema !== 'deepside-nba-compact-pointer/1' || !/^[a-f0-9]{64}$/.test(pointer.sha256 ?? '')
      || pointer.file !== `nba-compact-${pointer.sha256}.json`) return respond({ status: 'corrupt' }, 422);
    if (pointer.slateDate !== date) return respond({ status: 'wrong_date', slateDate: pointer.slateDate }, 409);
    const file = path.join(path.dirname(pointerPath), pointer.file);
    if ((await stat(file)).size > 16 * 1024 * 1024) return respond({ status: 'corrupt' }, 422);
    const bytes = await readFile(file);
    if (bytes.length > 16 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== pointer.sha256) return respond({ status: 'corrupt' }, 422);
    const compact = JSON.parse(bytes.toString('utf8'));
    if (compact.schema !== 'deepside-nba-compact-research/1' || compact.slateDate !== date
      || compact.generatedAt !== pointer.generatedAt || !Array.isArray(compact.cards)
      || !compact.explanations || typeof compact.explanations !== 'object') return respond({ status: 'corrupt' }, 422);
    const ranked = rankCompactResearch(compact.cards as Array<CompactRankableCard & { explanationRef: string }>, mode as CompactRankingMode, Date.now());
    const cards = ranked.slice((page - 1) * 10, page * 10);
    const explanations = Object.fromEntries(cards.map((card: { explanationRef: string }) => [card.explanationRef, compact.explanations[card.explanationRef]]));
    return respond({ status: 'available', schema: compact.schema, slateDate: date, generatedAt: compact.generatedAt,
      snapshotSha256: pointer.sha256, page, mode, total: ranked.length, cards, explanations });
  } catch (error) {
    return respond({ status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'corrupt' }, 422);
  }
}