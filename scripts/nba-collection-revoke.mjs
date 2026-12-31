import { loadEnvFile } from 'node:process';
import { createServer } from 'vite';

const [confirmation, expectedId] = process.argv.slice(2);
if (confirmation !== '--approved-revoke' || !expectedId || process.argv.length !== 5) {
  console.error('Requires explicit emergency approval: node scripts/nba-collection-revoke.mjs --approved-revoke EXPECTED_APPROVAL_ID');
  process.exitCode = 1;
} else {
  loadEnvFile('.env.local');
  process.env.ODDS_ALLOW_PAID_REFRESH = 'false';
  process.env.ODDS_AUTO_REFRESH = 'false';
  process.env.NBA_ODDS_AUTO_REFRESH = 'false';
  process.env.NBA_PROSPECTIVE_COLLECTION_ENABLED = 'false';
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (...args) => {
    if (new URL(String(args[0])).hostname === 'api.the-odds-api.com') throw new Error('Odds API forbidden during revocation.');
    return originalFetch(...args);
  };
  const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' });
  try {
    const approval = await server.ssrLoadModule('/lib/nba/prospectiveLedger/collectionApproval.ts');
    console.log(JSON.stringify(await approval.revokeNBACollectionApproval(expectedId)));
    const status = await approval.getNBACollectionApproval();
    console.log(JSON.stringify({ readBackStatus: status.status, approvalId: status.approval?.id }));
    if (status.status !== 'EXPIRED' || status.approval?.id !== expectedId) process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Revocation failed; inspect approval before retrying.');
    process.exitCode = 1;
  } finally { globalThis.fetch = originalFetch; await server.close(); }
}