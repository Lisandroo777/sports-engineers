import { evaluateLocalHistoricalFile } from '../../lib/nba/prediction/v2/historicalValidationFiles.ts';

if (process.argv[2] === '--help') {
	console.log('Usage: node scripts/nba-v2/evaluateHistoricalOffline.mjs <saved-input.json>');
	console.log('Source paths resolve under the current directory. Reads local files only.');
	console.log('See scripts/nba-v2/OFFLINE_EVALUATION.md for the input contract.');
	console.log('Passing diagnostics never approve a model: publishable remains false; independent review is required.');
} else {
	const report = evaluateLocalHistoricalFile(process.argv[2], process.cwd());
	console.log(JSON.stringify(report, null, 2));
	if (report.status !== 'PASSED_OFFLINE_CHECKS') process.exitCode = 1;
}