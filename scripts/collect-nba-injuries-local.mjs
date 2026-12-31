import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

if (process.argv.length !== 3) throw new Error('Usage: node scripts/collect-nba-injuries-local.mjs CONFIG.json');
const server = await createServer({ configFile: false, envFile: false, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' });
try {
  const collector = await server.ssrLoadModule(fileURLToPath(new URL('./nba-injury-local.cli.ts', import.meta.url)));
  console.log(JSON.stringify(await collector.runLocalCollection(process.argv[2]), null, 2));
} finally { await server.close(); }