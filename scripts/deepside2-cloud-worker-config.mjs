import { createHash } from 'node:crypto';

const PREVIEW_REDIS_SHA256 = '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b';
const PREVIEW_BLOB_SHA256 = '2d1763e70f5420d7943d9cfeb5b9752d83b74cd4baad9661e84ab28691e0dd7f';
const digest = value => createHash('sha256').update(value).digest('hex');

export function assertCloudWorkerConfiguration(env, binding = {
  redis: PREVIEW_REDIS_SHA256,
  blob: PREVIEW_BLOB_SHA256,
}) {
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'preview'
    || env.VERCEL_TARGET_ENV !== 'deepside2-worker'
    || env.DEEPSIDE2_LIVE_RESEARCH_ENABLED !== 'true'
    || env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE !== 'deepside-nba-research-v1') {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_ENVIRONMENT_INVALID');
  }
  if (env.THE_ODDS_API_KEY || env.ODDS_API_KEY) {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_SPORTSBOOK_CREDENTIAL_FORBIDDEN');
  }
  const usesKV = Boolean(env.KV_REST_API_URL?.trim() || env.KV_REST_API_TOKEN?.trim());
  const url = usesKV ? env.KV_REST_API_URL?.trim() : env.UPSTASH_REDIS_REST_URL?.trim();
  const token = usesKV ? env.KV_REST_API_TOKEN?.trim() : env.UPSTASH_REDIS_REST_TOKEN?.trim();
  if (!url || !token || /[\s"']/.test(token) || /^Bearer\s/i.test(token) || token === '[SENSITIVE]') {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_STORAGE_INVALID');
  }
  let endpoint;
  try {
    endpoint = new URL(url);
  } catch {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_STORAGE_INVALID');
  }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || digest(endpoint.origin) !== binding.redis) {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_STORAGE_INVALID');
  }
  const blobToken = env.BLOB_READ_WRITE_TOKEN;
  const storeId = blobToken?.split('_')[3]?.toLowerCase();
  if (!blobToken || /[\s"']/.test(blobToken) || !storeId || !/^[a-z0-9-]+$/.test(storeId)
    || digest(storeId) !== binding.blob) {
    throw new Error('DEEPSIDE2_CLOUD_WORKER_STORAGE_INVALID');
  }
}
