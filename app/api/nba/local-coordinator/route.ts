import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const exec = promisify(execFile);
const response = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: Request) {
  const url = new URL(request.url);
  const configPath = process.env.NBA_LOCAL_COORDINATOR_CONFIG;
  const host = request.headers.get('host');
  let hostUrl: URL;
  try { hostUrl = new URL(`${url.protocol}//${host}`); } catch { return response({ status: 'denied' }, 403); }
  if (process.env.NODE_ENV !== 'development' || !configPath?.startsWith('/private/tmp/')
    || !['localhost', '127.0.0.1', '[::1]'].includes(hostUrl.hostname) || hostUrl.host !== host) return response({ status: 'disabled' }, 404);
  if (request.headers.get('origin') !== hostUrl.origin || !request.headers.get('content-type')?.startsWith('application/json')) {
    return response({ status: 'denied' }, 403);
  }
  let date: unknown;
  try { ({ date } = await request.json()); } catch { return response({ status: 'invalid' }, 400); }
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return response({ status: 'invalid' }, 400);
  try {
    if (await realpath(configPath) !== configPath) throw new Error('CONFIG_INVALID');
    const config = JSON.parse(await readFile(configPath, 'utf8')) as Record<string, unknown>;
    const fields = config.finderOnly === true ? ['planDir', 'executionDir', 'outputDir'] as const
      : ['planDir', 'executionDir', 'candidateDir', 'injuryOverlay', 'injuryPdf', 'outputDir'] as const;
    if (fields.some(field => typeof config[field] !== 'string' || !(config[field] as string).startsWith('/private/tmp/'))) throw new Error('CONFIG_INVALID');
    if (config.preparedHistory !== undefined && (typeof config.preparedHistory !== 'string'
      || !config.preparedHistory.startsWith('/private/tmp/'))) throw new Error('CONFIG_INVALID');
    const plan = JSON.parse(await readFile(path.join(config.planDir as string, 'plan.json'), 'utf8'));
    if (plan.slateDate !== date) return response({ status: 'wrong_date' }, 409);
    const args = [`--plan-dir=${config.planDir}`, `--execution-dir=${config.executionDir}`, `--output-dir=${config.outputDir}`];
    if (config.finderOnly === true) args.push('--finder-only');
    else args.push(`--candidate-dir=${config.candidateDir}`, `--injury-overlay=${config.injuryOverlay}`, `--injury-pdf=${config.injuryPdf}`);
    if (typeof config.preparedHistory === 'string') args.push(`--prepared-history=${config.preparedHistory}`);
    const result = await exec(process.execPath, [path.join(process.cwd(), 'scripts/run-nba-local-daily-orchestrator.mjs'), ...args], {
      cwd: process.cwd(), timeout: 300000, maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH ?? '', NODE_ENV: 'development', ODDS_AUTO_REFRESH: 'false',
        ...(process.env.NBA_V1_DURABLE_CAPTURE_DIR ? { NBA_V1_DURABLE_CAPTURE_DIR: process.env.NBA_V1_DURABLE_CAPTURE_DIR } : {}),
        NBA_ODDS_AUTO_REFRESH: 'false', ODDS_ALLOW_PAID_REFRESH: 'false', NBA_FULL_SLATE_PAID_RESEARCH: 'false',
        NBA_PROSPECTIVE_COLLECTION_ENABLED: 'false', PAID_RESEARCH_PRIVATE_DEPLOYMENT: 'false' },
    });
    const summary = JSON.parse(result.stdout);
    if (summary.paidRequests !== 0 || !Array.isArray(summary.stages)) throw new Error('RESULT_INVALID');
    return response({ status: 'completed', workflowStatus: summary.status, cards: summary.cards,
      finder: summary.stages.find((stage: { stage: string }) => stage.stage === 'REFRESH_FINDER') ?? null,
      paidRequests: 0 });
  } catch { return response({ status: 'unavailable' }, 503); }
}