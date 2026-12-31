import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { register } from 'node:module';

if (process.argv.length !== 2) throw new Error('This command accepts no arguments and cannot perform production writes.');
register('./nba-v1-forward-loader.mjs', import.meta.url);
const root = fileURLToPath(new URL('../', import.meta.url));
const { readState } = await import('./nba-v1-watchlist-history.mjs');
const { prepareFreeHistoryBootstrap } = await import('../lib/nba/historyUpdateBootstrap.ts');
const saved = await readState(resolve(root, 'reports/nba-v2/nba-v1-watchlist/revision-0001-16e429824e64563c1ec7c8c0b806aa5294606da5be46bbbb05167a6de475977d.json'));
const prepared = prepareFreeHistoryBootstrap(saved);
console.log(JSON.stringify({ status: 'SEED_VERIFIED_LOCAL_ONLY', originalStateSHA256: prepared.originalStateSHA256,
  nextDate: prepared.nextDate, watchPlayers: prepared.watchPlayers, sourceReceipts: prepared.payload.sources.length,
  observations: prepared.payload.observations.length, pendingGames: prepared.payload.pendingGames.length,
  minimumGames: 8, productionWrites: 0, networkRequests: 0, paidRequests: 0 }, null, 2));