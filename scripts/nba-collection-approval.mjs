import { loadEnvFile } from 'node:process';
import { createServer } from 'vite';

const [confirmation, id, start, end] = process.argv.slice(2);
if (confirmation !== '--approved-provision' || !id || !start || !end || process.argv.length !== 7) {
  console.error('Requires explicit activation approval: node scripts/nba-collection-approval.mjs --approved-provision APPROVAL_ID START_UTC END_UTC');
  process.exitCode = 1;
} else {
  loadEnvFile('.env.local');
  process.env.ODDS_ALLOW_PAID_REFRESH = 'false';
  process.env.ODDS_AUTO_REFRESH = 'false';
  process.env.NBA_PROSPECTIVE_COLLECTION_ENABLED = 'false';
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const approval = await server.ssrLoadModule('/lib/nba/prospectiveLedger/collectionApproval.ts');
    const result = await approval.provisionNBACollectionApproval({ id, startsAt: Date.parse(start), endsAt: Date.parse(end) });
    console.log(JSON.stringify({ result, id, start, end, collectionEnabled: false }));
    if (result !== 'CONFIGURED') process.exitCode = 1;
  } finally { await server.close(); }
}