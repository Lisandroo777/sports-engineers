import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const reject = (): never => { throw new Error('V1_DISCOVERY_EVIDENCE_INVALID'); };
export const V1_DISCOVERY_EVIDENCE_MAX_AGE_MS = 300_000;

export async function readV1DiscoveryEvidence(archive: Pick<V1ReceiptArchive, 'read'>, key: string, secret: string) {
  if (typeof window !== 'undefined' || !/^[a-f0-9]{64}$/.test(key) || typeof secret !== 'string'
    || secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) return reject();
  let bytes: Uint8Array | null;
  try { bytes = await archive.read(key); } catch { throw new Error('V1_DISCOVERY_STORAGE_UNAVAILABLE'); }
  if (!(bytes instanceof Uint8Array) || bytes.length > 3_000_000 || digest(bytes) !== key) return reject();
  let envelope: { payload?: unknown; signature?: unknown };
  try { envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return reject(); }
  if (!envelope || typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !/^[a-f0-9]{64}$/.test(envelope.signature)) return reject();
  const expected = createHmac('sha256', secret).update(`deepside-v1-discovery-evidence-v1:${envelope.payload}`).digest();
  const supplied = Buffer.from(envelope.signature, 'hex');
  if (!timingSafeEqual(expected, supplied)) return reject();
  let payload: Record<string, unknown>;
  try { payload = JSON.parse(envelope.payload); } catch { return reject(); }
  const now = Date.now();
  const authorized = Date.parse(typeof payload?.authorizedAt === 'string' ? payload.authorizedAt : '');
  const authorizationExpires = Date.parse(typeof payload?.authorizationExpiresAt === 'string' ? payload.authorizationExpiresAt : '');
  const started = Date.parse(typeof payload?.startedAt === 'string' ? payload.startedAt : '');
  const completed = Date.parse(typeof payload?.completedAt === 'string' ? payload.completedAt : '');
  if (payload?.version !== 1 || payload.url !== 'https://api.the-odds-api.com/v4/sports/basketball_nba/events'
    || payload.status !== 200 || payload.redirected !== false || payload.actualCredits !== 0 || payload.requestCostHeader !== '0'
    || ![authorized, authorizationExpires, started, completed].every(Number.isFinite) || authorized > started
    || authorized >= authorizationExpires || completed > authorizationExpires || started > completed
    || completed > now || now - completed >= V1_DISCOVERY_EVIDENCE_MAX_AGE_MS || typeof payload.bodyBase64 !== 'string'
    || typeof payload.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(payload.bodySha256)) return reject();
  const body = Buffer.from(payload.bodyBase64, 'base64');
  if (!body.length || body.length > 2_000_000 || body.toString('base64') !== payload.bodyBase64 || digest(body) !== payload.bodySha256) return reject();
  let events: unknown;
  try { events = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body)); } catch { return reject(); }
  if (!Array.isArray(events)) return reject();
  return { events, completedAt: payload.completedAt as string, bodySha256: payload.bodySha256 };
}