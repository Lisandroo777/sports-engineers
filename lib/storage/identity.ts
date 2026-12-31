import { createHash } from 'node:crypto';

export function storageEndpointIdentity(endpoint: string) {
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash
    || !/^\/?$/.test(url.pathname)) throw new Error('Invalid storage identity endpoint.');
  return { schemaVersion: 1 as const, basis: 'CANONICAL_REST_ORIGIN' as const,
    endpointSHA256: createHash('sha256').update(url.origin).digest('hex') };
}