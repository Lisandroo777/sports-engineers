import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gradeNBAV1StatisticalOutcome } from '../lib/nba/prediction/v1StatisticalGrade.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const reportBytes = readFileSync('/private/tmp/deepside-fc5b06e0-replay-Qf2sGD/historical-replay.json');
const sourceBytes = readFileSync('/private/tmp/deepside-pilot-public-i5C9Y6/sources.json');
if (sha(reportBytes) !== 'c60967fb2cd634fee678d560cd7bf14728d0dc088b578c9ba6cd3a9be5656fe5'
  || sha(sourceBytes) !== '37708c86e600ac9e56c08b324ca86bbd712ba029d9eb436b98efddf25197fbb1') throw new Error('HISTORICAL_COMPARISON_HASH_MISMATCH');
const report = JSON.parse(reportBytes);
const sources = JSON.parse(sourceBytes);
if (report.current !== false || report.prospectivePrediction !== false || report.status !== 'UNVALIDATED') throw new Error('HISTORICAL_COMPARISON_SCOPE_INVALID');
const gameId = sources.gameId;
const captured = sources.records.find(source => source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`);
if (!captured) throw new Error('HISTORICAL_FINAL_SOURCE_UNAVAILABLE');
const summaryBytes = Buffer.from(captured.bodyBase64, 'base64');
if (sha(summaryBytes) !== captured.sha256) throw new Error('HISTORICAL_FINAL_SOURCE_HASH_MISMATCH');
const summary = JSON.parse(summaryBytes);
const scheduledStart = summary.header?.competitions?.[0]?.date;
if (Math.abs(Date.parse(scheduledStart) - Date.parse(report.event.commenceTime)) > 900000) throw new Error('HISTORICAL_GAME_TIME_MISMATCH');
const eventId = '8710b631f69438db26a552b01d05929e';
const game = { gameId, eventId, scheduledStart, home: report.event.homeTeam, away: report.event.awayTeam };
const rows = report.historicalCandidates.map(candidate => {
  try {
    return { candidateId: candidate.id, ...gradeNBAV1StatisticalOutcome({ candidate: { ...candidate, eventId }, game,
      summaryBytes, observedAt: captured.observedAt }) };
  } catch { return { candidateId: candidate.id, status: 'UNGRADABLE', reason: 'FINAL_IDENTITY_OR_PARTICIPATION_UNVERIFIED' }; }
});
const output = { schema: 'deepside-historical-statistical-comparison/1', runId: report.runId,
  prospectiveValidation: false, originalPredictionRecorded: false, sportsbookSettlement: 'UNVERIFIED',
  historicalReportSha256: sha(reportBytes), sourceSha256: captured.sha256, observedAt: captured.observedAt, rows };
const directory = mkdtempSync('/private/tmp/deepside-historical-comparison-');
const file = `${directory}/statistical-comparison.json`;
writeFileSync(file, JSON.stringify(output), { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ status: 'HISTORICAL_STATISTICAL_COMPARISON_ONLY', output: file,
  considered: rows.length, graded: rows.filter(row => row.status === 'GRADED').length,
  ungradable: rows.filter(row => row.status !== 'GRADED').length, prospectiveValidation: false,
  sportsbookSettlement: 'UNVERIFIED', paidRequests: 0 }));