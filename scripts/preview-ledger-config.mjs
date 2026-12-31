import { createHash } from 'node:crypto';

export function resolvePreviewLedgerCredentials(env, expectedFingerprint) {
  const candidates = [
    ['DEDICATED', env.DEEPSIDE_SHARED_ACQUISITION_REDIS_URL, env.DEEPSIDE_SHARED_ACQUISITION_REDIS_TOKEN],
    ['KV_REST_API', env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
    ['UPSTASH_REDIS_REST', env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
  ].filter(([, candidateUrl]) => typeof candidateUrl === 'string' && candidateUrl.trim());
  let actualFingerprint = null;
  let validEndpoint = false;
  let tokenState = candidates.length ? 'NO_MATCHING_ENDPOINT_CREDENTIAL_PAIR' : 'MISSING';
  let url;
  let token;
  let credentialSource = null;
  for (const [source, candidateUrl, candidateToken] of candidates) {
    try {
      const parsed = new URL(candidateUrl.trim());
      const fingerprint = createHash('sha256').update(parsed.origin).digest('hex');
      if (fingerprint !== expectedFingerprint) continue;
      actualFingerprint = fingerprint;
      validEndpoint = parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search
        && !parsed.hash && /^\/?$/.test(parsed.pathname);
      url = candidateUrl.trim();
      token = typeof candidateToken === 'string' ? candidateToken.trim() : '';
      credentialSource = source;
      tokenState = !token ? 'MISSING' : token === '[SENSITIVE]' || token === '[REDACTED]' ? 'REDACTED_PLACEHOLDER'
        : /^Bearer\s/i.test(token) ? 'BEARER_PREFIX_NOT_ALLOWED'
          : /[\s"']/.test(token) ? 'MALFORMED_WHITESPACE_OR_QUOTES' : 'VALID_FORMAT';
      break;
    } catch {}
  }
  const ready = validEndpoint && tokenState === 'VALID_FORMAT' && actualFingerprint === expectedFingerprint;
  return { ready, ...(ready ? { url, token } : {}), actualFingerprint, validEndpoint, tokenState, credentialSource };
}
