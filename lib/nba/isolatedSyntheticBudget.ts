type IsolatedSyntheticEnvironment = Readonly<Record<string, string | undefined>>;

export function getIsolatedSyntheticCreditLimit(
  env: IsolatedSyntheticEnvironment = process.env,
): number | null {
  const fixture = env.NBA_CURRENT_BROWSER_FIXTURE;
  const limit = Number(env.NBA_SYNTHETIC_WORKFLOW_CREDIT_LIMIT);
  if (env.DEEPSIDE_SYNTHETIC_WORKFLOW_ONLY !== 'true'
    || !fixture || !/^\/private\/tmp\/deepside-v1-workflow-performance-[A-Za-z0-9-]+\/slate-start-browser-fixture\.json$/.test(fixture)
    || env.THE_ODDS_API_KEY !== 'syntheticProviderKey123456789'
    || env.ODDS_API_KEY !== ''
    || env.KV_REST_API_URL !== 'https://isolated-current-kv.test'
    || env.VERCEL_BLOB_API_URL !== 'https://isolated-current-blob.test'
    || env.BLOB_READ_WRITE_TOKEN !== 'vercel_blob_rw_localtest_isolatedtestonly'
    || env.VERCEL_ENV !== 'preview'
    || !Number.isSafeInteger(limit) || limit <= 300 || limit > 900) return null;
  return limit;
}
