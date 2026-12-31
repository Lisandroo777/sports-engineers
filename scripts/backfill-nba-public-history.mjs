import fs from 'node:fs';
import crypto from 'node:crypto';

const seasons = ['2025', '2026'];
const outputDir = 'reports/nba-v2/public-history-backfill';
fs.mkdirSync(outputDir, { recursive: true });
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const events = [];
for (const season of seasons) {
  const dir = `data/nba-v2/historical/${season}`;
  for (const name of fs.readdirSync(dir).filter(value => /^espn-\d+\.json$/.test(value))) {
    const espnId = name.slice(5, -5);
    const odds = JSON.parse(fs.readFileSync(`${dir}/${name}`, 'utf8'));
    events.push({ season: Number(season), espnId, odds, oddsSha256: sha(fs.readFileSync(`${dir}/${name}`)) });
  }
}

const report = { schema: 'deepside-nba-public-history-backfill/1', generatedAt: new Date().toISOString(),
  source: 'ESPN public game summaries', networkRequestsAllowed: true, providerRequests: 0,
  discoveredOddsFiles: events.length, summaryFiles: [], failures: [], sample: [] };

for (const event of events) {
  try {
    const req = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${event.espnId}`, {
      headers: { accept: 'application/json', 'user-agent': 'DeepSide-Research/1.0' }, redirect: 'error', signal: AbortSignal.timeout(20000),
    });
    if (!req.ok) throw new Error(`ESPN_${req.status}`);
    const bytes = new Uint8Array(await req.arrayBuffer());
    const summary = JSON.parse(new TextDecoder().decode(bytes));
    const competition = summary.header?.competitions?.[0];
    const status = competition?.status?.type;
    const commence = event.odds.data?.commence_time;
    if (status?.completed !== true || status?.state !== 'post' || status?.name !== 'STATUS_FINAL') throw new Error('NOT_FINAL');
    const actualTipoff = competition?.date;
    if (!actualTipoff || !commence) throw new Error('TIPOFF_MISSING');
    const tipoffDeltaMs = Math.abs(Date.parse(actualTipoff) - Date.parse(commence));
    if (tipoffDeltaMs > 15 * 60 * 1000) throw new Error(`TIPOFF_MISMATCH:${tipoffDeltaMs}`);
    const path = `${outputDir}/espn-${event.espnId}.summary.json`;
    fs.writeFileSync(path, JSON.stringify(summary, null, 2) + '\n', { mode: 0o600 });
    report.summaryFiles.push({ espnId: event.espnId, season: event.season, sha256: sha(bytes), tipoff: actualTipoff, oddsSha256: event.oddsSha256, path });
    if (report.sample.length < 3) report.sample.push({ espnId: event.espnId, tipoff: actualTipoff, athletes: (summary.boxscore?.players?.length ?? 0) });
  } catch (error) {
    report.failures.push({ espnId: event.espnId, reason: error instanceof Error ? error.message : 'UNKNOWN' });
  }
}
const reportPath = `${outputDir}/report.json`;
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ reportPath, oddsFiles: events.length, summaries: report.summaryFiles.length, failures: report.failures.length, providerRequests: 0, publicESPNRequests: report.summaryFiles.length + report.failures.length }, null, 2));
