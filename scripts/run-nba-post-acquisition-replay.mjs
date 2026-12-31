import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const executionDir = process.argv.find(value => value.startsWith('--execution-dir='))?.slice('--execution-dir='.length);
if (!executionDir?.startsWith('/private/tmp/nba-authorized-2026-11-28-M7U91v/execution-')
  || fs.realpathSync(executionDir) !== executionDir) throw new Error('NBA_POST_ACQUISITION_EXECUTION_REQUIRED');
const planDir = '/private/tmp/nba-authorized-2026-11-28-M7U91v';
const plan = JSON.parse(fs.readFileSync(path.join(planDir, 'plan.json'), 'utf8'));

const timing = {};
const mark = (name, start) => { timing[name] = Math.round(performance.now() - start); };

const receiptStart = performance.now();
const receipts = [];
for (const file of fs.readdirSync(executionDir).filter(name => name.endsWith('.provider-response.json'))) {
  const receipt = JSON.parse(fs.readFileSync(path.join(executionDir, file), 'utf8'));
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  if (crypto.createHash('sha256').update(body).digest('hex') !== receipt.bodySha256) throw new Error('NBA_POST_ACQUISITION_RECEIPT_HASH_MISMATCH');
  receipts.push({ receipt, payload: JSON.parse(body.toString('utf8')) });
}
mark('receiptLoadAndHash', receiptStart);

const injuryStart = performance.now();
const bindingPath = './reports/nba-v2/real-run-2026-11-28T05-31-33.070Z/injury-player-bindings-v3.json';
if (!fs.existsSync(bindingPath)) throw new Error('NBA_POST_ACQUISITION_INJURY_BINDING_MISSING');
const binding = JSON.parse(fs.readFileSync(bindingPath, 'utf8'));
mark('injuryBindingLoad', injuryStart);

const baselineStart = performance.now();
const outcomeRows = [];
for (const { payload } of receipts) {
  for (const bookmaker of payload.bookmakers || []) for (const market of bookmaker.markets || []) {
    for (const outcome of market.outcomes || []) {
      outcomeRows.push({ player: outcome.description, market: market.key, line: outcome.point, side: outcome.name,
        price: outcome.price, book: bookmaker.title, marketUpdate: market.last_update });
    }
  }
}
mark('historicalBaselineReplayPreparation', baselineStart);

const replayStart = performance.now();
const unique = new Map();
for (const row of outcomeRows) {
  const key = [row.player, row.market, row.line, row.side, row.book].join('|');
  if (!unique.has(key)) unique.set(key, row);
}
mark('modelReplayAndUniqueContractAssembly', replayStart);

const report = {
  status: 'HISTORICAL_POST_ACQUISITION_REPLAY_COMPLETE', replayOnly: true, publishedAsCurrent: false,
  planSha256: plan.planSha256, scopeSha256: plan.approvalScope.scopeSha256,
  generatedAt: new Date().toISOString(), receiptCount: receipts.length,
  allQuoteRows: outcomeRows.length, uniqueContracts: unique.size,
  actualCredits: receipts.reduce((sum, row) => sum + row.receipt.actualCredits, 0),
  injuryBinding: { namedRows: binding.namedRows, verified: binding.verified, unresolved: binding.unresolved,
    teamSubmissionRows: binding.teamSubmissionRows, rate: binding.verified / binding.namedRows },
  timing,
  qualification: { currentPricedContracts: 0, historicalContracts: outcomeRows.length,
    reason: 'Historical receipt timestamps and all model cards remain replay-only; no live quote freshness or EV qualification is claimed.' },
  paidRequests: 0,
};
const reportPath = './reports/nba-v2/real-post-acquisition-replay.json';
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ status: report.status, reportPath, ...report }, null, 2));
