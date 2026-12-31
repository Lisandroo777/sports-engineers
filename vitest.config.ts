import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    exclude: [
      ...configDefaults.exclude,
      'lib/nba/historyUpdateCore.test.mjs',
      'scripts/audit-nba-full-slate-history.test.mjs',
      'scripts/check-nba-free-evidence-local.test.mjs',
      'scripts/local-operator-secret.test.mjs',
      'scripts/nba-approved-integrity.test.mjs',
      'scripts/nba-live-readiness.test.mjs',
      'scripts/nba-readiness-budget.test.mjs',
      'scripts/nba-v1-watchlist.test.mjs',
      'scripts/prepare-controlled-nba-inventory.test.mjs',
      'scripts/run-controlled-nba-research.test.mjs',
      'scripts/run-next-approved-nba-research.test.mjs',
      'scripts/vercel-env-wire.test.mjs',
      'scripts/verify-nba-seasonal-research.test.mjs',
    ],
  },
});