import { mkdirSync, realpathSync, writeFileSync, existsSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { auditHistoricalArtifacts, discoverHistoricalArtifacts } from '../../lib/nba/prediction/v2/historicalArtifactAudit.ts';
import { evaluateLocalHistoricalFile } from '../../lib/nba/prediction/v2/historicalValidationFiles.ts';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node scripts/nba-v2/auditHistoricalArtifacts.mjs [--output scripts/nba-v2/audit-output] [saved-directory ...]');
  console.log('Offline, current workspace only. Writes a new output directory; never overwrites an existing audit.');
  console.log('Default scan: data/nba-v2, data/nba-v2_1, reports/nba-v2, reports/nba-v2_1, .cache.');
  console.log('Exit 1 means blocked or insufficient evaluator evidence; exit 2 means invalid CLI arguments.');
} else {
  try {
    const root = realpathSync(process.cwd());
    const outputIndex = args.indexOf('--output');
    if (outputIndex >= 0 && (!args[outputIndex + 1] || args[outputIndex + 1].startsWith('--'))) throw new Error('--output requires a relative directory');
    const output = outputIndex >= 0 ? args[outputIndex + 1] : 'scripts/nba-v2/audit-output';
    const directories = args.filter((argument, index) => index !== outputIndex && (outputIndex < 0 || index !== outputIndex + 1));
    if (directories.some(argument => argument.startsWith('--'))) throw new Error('Unknown option');
    if (isAbsolute(output) || relative(root, resolve(root, output)).startsWith('..')) throw new Error('Output must remain inside the workspace');
    const destination = resolve(root, output);
    if (existsSync(destination)) throw new Error('Output already exists; choose a fresh --output directory');
    const parent = realpathSync(resolve(destination, '..'));
    if (relative(root, parent).startsWith('..')) throw new Error('Output parent must remain inside the workspace');
    const discovery = discoverHistoricalArtifacts(root, directories.length ? directories
      : ['data/nba-v2', 'data/nba-v2_1', 'reports/nba-v2', 'reports/nba-v2_1', '.cache']);
    const audit = auditHistoricalArtifacts(root, discovery.files);
    mkdirSync(destination);
    const save = (name, value) => writeFileSync(resolve(destination, name), `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
    save('normalized.json', audit.normalized);
    const evaluation = evaluateLocalHistoricalFile(`${output}/normalized.json`, root);
    const { normalized, artifacts, ...metadata } = audit;
    void normalized;
    save('inventory.json', { ...metadata, unavailable: discovery.unavailable,
      artifacts: artifacts.map(({ rows, ...artifact }) => ({ ...artifact, reviewRows: rows.length })) });
    const review = artifacts.flatMap(artifact => artifact.rows.map(row => ({ source: { path: artifact.path, sha256: artifact.sha256 }, ...row })));
    writeFileSync(resolve(destination, 'review-rows.ndjson'), review.map(row => JSON.stringify(row)).join('\n') + (review.length ? '\n' : ''), { flag: 'wx' });
    save('evaluation.json', { ...evaluation, normalizationAudit: {
      ...audit.summary,
      admissionStatus: audit.summary.eligibleContracts ? 'SUPPLIED_RETAINED_RECORDS_REQUIRE_REVIEW' : 'NO_ELIGIBLE_HISTORICAL_ROWS',
      explanation: 'No registration or prediction timestamps are invented. An empty normalization has null registration and is intentionally blocked by the existing evaluator.',
      inventory: `${output}/inventory.json`, reviewRows: `${output}/review-rows.ndjson`,
    } });
    console.log(JSON.stringify({ output, ...audit.summary, unavailableDirectories: discovery.unavailable,
      evaluatorStatus: evaluation.status, evaluatorFailures: evaluation.failures,
      publishable: false, independentReviewRequired: true }, null, 2));
    if (evaluation.status !== 'PASSED_OFFLINE_CHECKS') process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Offline audit failed');
    process.exitCode = 2;
  }
}