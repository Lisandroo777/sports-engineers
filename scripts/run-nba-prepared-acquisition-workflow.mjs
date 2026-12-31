import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const planArg = process.argv.find(value => value.startsWith('--plan-dir='));
const planDir = planArg?.slice('--plan-dir='.length);
if (!planDir?.startsWith('/private/tmp/') || fs.realpathSync(planDir) !== planDir) {
  throw new Error('NBA_PREPARATION_PLAN_DIR_REQUIRED');
}
if (process.env.VERCEL || process.env.NODE_ENV === 'production') throw new Error('NBA_PREPARATION_PRODUCTION_DISABLED');

const timing = {};
const mark = (name, start) => { timing[name] = Math.round(performance.now() - start); };
const plan = JSON.parse(fs.readFileSync(path.join(planDir, 'plan.json'), 'utf8'));

const scheduleStart = performance.now();
const scoreboard = await fetch(`https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${plan.slateDate.replaceAll('-', '')}`, {
  headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000),
}).then(response => response.ok ? response.arrayBuffer() : Promise.reject(new Error('ESPN_SCOREBOARD_FAILED')));
mark('scheduleDiscovery', scheduleStart);

const injuryStart = performance.now();
const injuryIndex = await fetch('https://www.nba.com/players/injury-report', {
  headers: { accept: 'text/html' }, redirect: 'error', signal: AbortSignal.timeout(15000),
}).then(response => response.ok ? response.text() : Promise.reject(new Error('INJURY_INDEX_FAILED')));
mark('injuryDiscovery', injuryStart);

const rosterStart = performance.now();
const rosterRequests = [];
for (const team of [...new Set(plan.games.flatMap(game => [game.home, game.away]))]) {
  rosterRequests.push({ team, status: 'DISCOVERY_NOT_BOUND_TO_TEAM_ID', playerIdentity: 'UNVERIFIED' });
}
mark('rosterPreparation', rosterStart);

const baselineStart = performance.now();
const baseline = { status: 'PRE_ACQUISITION_BASELINE_NOT_READY', candidates: 0, reason: 'No one-time receipt or identity-bound player pool supplied' };
mark('baselinePreparation', baselineStart);

const report = {
  status: 'PRE_ACQUISITION_RESEARCH_READY_CHECK', planSha256: plan.planSha256,
  scopeSha256: plan.approvalScope.scopeSha256, expectedCredits: plan.expectedCredits,
  paidRequests: 0, retries: 0, timing,
  scheduleBytes: scoreboard.byteLength,
  injuryIndexBytes: Buffer.byteLength(injuryIndex),
  rosterPreparation: rosterRequests,
  baseline,
  readyForFreshAcquisition: false,
  blockers: ['Team IDs not independently bound', 'No current lineup identity bundle', 'No post-acquisition model timing instrumentation', 'No one-step post-acquisition snapshot path'],
};
console.log(JSON.stringify(report, null, 2));
