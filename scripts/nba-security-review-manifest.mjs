import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NBA_CREDIT_SAFETY_SOURCE_HASHES } from './nfl-validation/freeze.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const hash = source => createHash('sha256').update(source).digest('hex');
const additional = ['lib/odds/paidAuthorization.ts', 'lib/storage/kv.ts', 'lib/odds/budget.ts',
  'lib/nba/researchRunApproval.ts', 'lib/nba/fullSlateScope.ts', 'lib/ai/agent/runner.ts',
  'app/api/ai/chat/route.ts', 'app/api/nba/research/plan/route.ts', 'app/api/nba/research/rankings/route.ts',
  'app/api/nba/prospective-validation/collection/route.ts', 'app/api/nba/prospective-validation/cron/route.ts',
  'lib/nba/prediction/researchAcquisition.ts', 'lib/nba/prediction/researchPreflight.ts', 'lib/nba/publication.ts',
  'lib/nba/seasonalResearch.ts', 'lib/nba/researchRankings.ts', 'lib/nba/researchDelivery.ts',
  'lib/nba/prediction/gameLines/presentationBridge.ts', 'lib/ai/agent/session.ts', 'lib/ai/agent/tools.ts',
  'lib/nba/presentation/adapter.ts', 'lib/nba/presentation/types.ts', 'components/NBAPresentationCards.tsx'];
const paths = [...new Set([...Object.keys(NBA_CREDIT_SAFETY_SOURCE_HASHES), ...additional])];
const files = paths.map(path => {
  let headHash = null;
  try { headHash = hash(execFileSync('git', ['-C', root, 'show', `HEAD:${path}`], { stdio: ['ignore', 'pipe', 'ignore'] })); } catch {}
  return { path, currentSHA256: hash(readFileSync(new URL(path, `file://${root}`))),
    existingPin: NBA_CREDIT_SAFETY_SOURCE_HASHES[path]?.integrated ?? null,
    headSHA256: headHash, inExistingProtectedInventory: Object.hasOwn(NBA_CREDIT_SAFETY_SOURCE_HASHES, path) };
});
const report = { createdAt: new Date().toISOString(), status: 'PROPOSED_ONLY_NOT_APPROVED_NOT_APPLIED',
  baselineHEAD: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  provenance: 'Existing spending map is an uncommitted addition from an earlier session; pins are not proof of committed approval.',
  protectedHashesUpdated: false, files };
const date = process.argv.find(argument => /^--date=\d{4}-\d{2}-\d{2}$/.test(argument))?.slice(7) ?? '2026-10-30';
writeFileSync(new URL(`../reports/nba-v2/final-security-review-manifest-${date}.json`, import.meta.url), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ status: report.status, reviewedFiles: files.length, protectedHashesUpdated: false }));