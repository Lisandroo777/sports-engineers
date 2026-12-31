import { createHash } from 'node:crypto';
import { assertNotCacheOnlyOddsRequest } from '../../odds/client';
import { assertV1AcquisitionConsistencyProven } from './v1AcquisitionConsistencyGate';

const MAX_BODY_BYTES = 1_500_000;
const COST_HEADERS = ['x-requests-last', 'x-requests-used', 'x-requests-remaining'] as const;
type CostHeader = typeof COST_HEADERS[number];

export type V1CostMetadata = Readonly<{
  status: number | null;
  headers: Readonly<Partial<Record<CostHeader, string>>>;
  invalidHeaders: readonly CostHeader[];
}>;

export type V1ReceiptIdentity = Readonly<{ eventId: string; requestPath: string; planHash: string }>;
export interface V1ReceiptArchive {
  save(key: string, bytes: Uint8Array): Promise<boolean>;
  read(key: string): Promise<Uint8Array | null>;
}

export class V1ReceiptCaptureError extends Error {
  readonly noRetry = true;
  readonly outcome = 'UNCERTAIN' as const;
  constructor(readonly stage: string, readonly cost: V1CostMetadata) {
    super(`V1_RECEIPT_CAPTURE_FAILED:${stage}`);
    this.name = 'V1ReceiptCaptureError';
  }
}

export type V1ReceiptCaptureInput = Readonly<{
  approved: V1ReceiptIdentity;
  eventId: string;
  planHash: string;
  url: string;
  dispatch: (request: Request) => Promise<Response>;
  archive: V1ReceiptArchive;
  now?: () => number;
}>;

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function requestIdentity(url: URL): { path: string; credentials: string[] } {
  const pairs = url.search.slice(1).split('&').filter(Boolean);
  const kept: string[] = [];
  const credentials: string[] = [];
  for (const pair of pairs) {
    const equal = pair.indexOf('=');
    const name = decodeURIComponent((equal < 0 ? pair : pair.slice(0, equal)).replace(/\+/g, ' '));
    const value = equal < 0 ? '' : pair.slice(equal + 1);
    if (name.toLowerCase() === 'apikey') {
      const credential = decodeURIComponent(value.replace(/\+/g, ' '));
      if (!credential) throw new Error('INVALID_QUERY');
      credentials.push(credential);
      continue;
    }
    if (!['regions', 'markets', 'oddsFormat'].includes(name) || !/^[a-zA-Z0-9_,%.-]{1,2048}$/.test(value)) throw new Error('INVALID_QUERY');
    kept.push(pair);
  }
  if (credentials.length > 1) throw new Error('INVALID_QUERY');
  const path = url.pathname + (kept.length ? `?${kept.join('&')}` : '');
  if (credentials.some(credential => decodeURIComponent(path).includes(credential))) throw new Error('INVALID_QUERY');
  return { path, credentials };
}

function costMetadata(response: Response, credentials: string[]): V1CostMetadata {
  const headers: Partial<Record<CostHeader, string>> = {};
  const invalidHeaders: CostHeader[] = [];
  for (const name of COST_HEADERS) {
    const value = response.headers.get(name);
    if (value !== null) {
      if (/^(0|[1-9][0-9]{0,15})$/.test(value) && !credentials.some(credential => value.includes(credential))) headers[name] = value;
      else invalidHeaders.push(name);
    }
  }
  return Object.freeze({ status: response.status, headers: Object.freeze(headers), invalidHeaders: Object.freeze(invalidHeaders) });
}

async function bodyBytes(response: Response): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const result = new Uint8Array(MAX_BODY_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > MAX_BODY_BYTES - length) {
        void reader.cancel().catch(() => {});
        throw new Error('BODY_LIMIT');
      }
      result.set(value, length);
      length += value.byteLength;
    }
  } finally { reader.releaseLock(); }
  return result.subarray(0, length);
}

export async function captureV1HostedReceipt(input: V1ReceiptCaptureInput): Promise<Readonly<{
  outcome: 'CAPTURED'; key: string; cost: V1CostMetadata; body: Uint8Array; bodyCompletedAt: string; noRetry: true;
}>> {
  let cost: V1CostMetadata = Object.freeze({ status: null, headers: Object.freeze({}), invalidHeaders: Object.freeze([]) });
  let stage = 'IDENTITY';
  try {
    assertNotCacheOnlyOddsRequest();
    const approved = { ...input.approved };
    const url = new URL(input.url);
    const { path, credentials } = requestIdentity(url);
    if (!/^[a-f0-9]{32}$/.test(input.eventId) || input.eventId !== approved.eventId
      || !/^[a-f0-9]{64}$/.test(input.planHash) || input.planHash !== approved.planHash
      || url.origin !== 'https://api.the-odds-api.com' || url.username || url.password || url.hash
      || url.pathname !== `/v4/sports/basketball_nba/events/${input.eventId}/odds` || path !== approved.requestPath) throw new Error('IDENTITY');
    const request = new Request(url, { method: 'GET', redirect: 'error' });
    const clock = input.now ?? Date.now;
    const time = () => {
      const value = clock();
      if (!Number.isSafeInteger(value) || value < 0 || value > Date.now()) throw new Error('CLOCK');
      return value;
    };
    stage = 'CLOCK';
    const started = time();
    stage = 'DISPATCH';
    assertNotCacheOnlyOddsRequest();
    // This exported transport can be called without the hosted coordinator.
    // It must not bypass the closed cross-writer consistency barrier.
    assertV1AcquisitionConsistencyProven();
    const response = await input.dispatch(request);
    stage = 'RESPONSE';
    cost = costMetadata(response, credentials);
    if (response.redirected || response.url !== request.url || response.status >= 300 && response.status < 400) throw new Error('REDIRECT_OR_IDENTITY');
    stage = 'BODY';
    const body = await bodyBytes(response);
    if (credentials.some(credential => Buffer.from(body).includes(Buffer.from(credential)))) throw new Error('BODY_CONTAINS_CREDENTIAL');
    stage = 'CLOCK';
    const completed = time();
    if (completed < started) throw new Error('CLOCK');
    const envelope = Buffer.from(JSON.stringify({ version: 1, eventId: approved.eventId, requestPath: path,
      planHash: approved.planHash, requestStartedAt: new Date(started).toISOString(), bodyCompletedAt: new Date(completed).toISOString(),
      httpStatus: cost.status, costHeaders: cost.headers, invalidCostHeaders: cost.invalidHeaders,
      bodySha256: sha256(body), bodyBase64: Buffer.from(body).toString('base64') }));
    const key = sha256(envelope);
    stage = 'ARCHIVE_SAVE';
    if (await input.archive.save(key, Uint8Array.from(envelope)) !== true) throw new Error('SAVE_NOT_ACKNOWLEDGED');
    stage = 'ARCHIVE_READ';
    const stored = await input.archive.read(key);
    if (!(stored instanceof Uint8Array) || !Buffer.from(stored).equals(envelope)) throw new Error('READBACK_MISMATCH');
    return Object.freeze({ outcome: 'CAPTURED', key, cost, body, bodyCompletedAt: new Date(completed).toISOString(), noRetry: true });
  } catch {
    throw new V1ReceiptCaptureError(stage, cost);
  }
}