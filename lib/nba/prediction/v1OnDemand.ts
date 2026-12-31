import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { forwardHash, insist, prepareForwardPrediction, verifyForwardPrediction,
  type ForwardCaptureInput, type ForwardPrediction, type ForwardRef, type ForwardRegistration } from './v1Forward';

export interface V1OnDemandInputs {
  captures: ForwardCaptureInput[];
  registration: ForwardRegistration;
  readReceiptBytes: (ref: ForwardRef) => string | Uint8Array;
  check?: (input: ForwardCaptureInput) => unknown;
  record?: (input: ForwardCaptureInput) => { predictionHash: string; prediction: ForwardPrediction };
}

export interface V1OnDemandScope {
  date: string;
  gameIds: string[];
  markets: string[];
}

export function runV1OnDemand(scope: V1OnDemandScope, supplied?: V1OnDemandInputs) {
  const rows: { gameId: string; playerId: number; status: 'BLOCKED' | 'PROVISIONAL_RESEARCH';
    blockers: string[]; prediction: ForwardPrediction | null; predictionHash: string | null; recorded: boolean }[] = [];
  const blockers = supplied?.captures.length ? [] : ['RECEIPT_BACKED_CAPTURE_INPUTS_REQUIRED',
    'SOURCE_BACKED_SCHEDULE_REQUIRED', 'SOURCE_BACKED_AVAILABILITY_REQUIRED',
    'FRESH_SOURCE_BACKED_QUOTE_REQUIRED', 'COMPLETED_HISTORY_RECEIPTS_REQUIRED'];
  for (const suppliedCapture of supplied?.captures ?? []) {
    const capture = structuredClone(suppliedCapture);
    try {
      const registration = structuredClone(supplied!.registration);
      insist(capture.input.targetTipoff.slice(0, 10) === scope.date
        && scope.gameIds.includes(capture.contract.gameId) && scope.markets.includes(capture.contract.market),
      'CAPTURE_OUTSIDE_REQUEST_SCOPE');
      const receipts = new Map<string, Uint8Array>();
      const read = (ref: ForwardRef) => {
        const key = forwardHash(ref);
        const original = receipts.get(key) ?? supplied!.readReceiptBytes(ref);
        const bytes = typeof original === 'string' ? new TextEncoder().encode(original) : Uint8Array.from(original);
        insist(createHash('sha256').update(bytes).digest('hex') === ref.sha256, 'RECEIPT_BYTES_HASH_MISMATCH');
        receipts.set(key, bytes);
        return JSON.parse(new TextDecoder().decode(bytes));
      };
      const startedAt = Date.now();
      let prediction = prepareForwardPrediction(capture, registration, read);
      supplied!.check?.(structuredClone(capture));
      let predictionHash: string | null = null;
      if (prediction.status === 'PROVISIONAL_RESEARCH' && supplied!.record) {
        const recorded = supplied!.record(structuredClone(capture));
        verifyForwardPrediction(recorded.prediction, registration, read);
        insist(isDeepStrictEqual(recorded.prediction.original, capture)
          && recorded.prediction.status === 'PROVISIONAL_RESEARCH'
          && Date.parse(recorded.prediction.predictedAt) >= startedAt
          && Date.parse(recorded.prediction.predictedAt) <= Date.now()
          && Date.now() < Date.parse(capture.input.targetTipoff)
          && recorded.predictionHash === forwardHash(recorded.prediction), 'RECORDER_RESULT_MISMATCH');
        prediction = recorded.prediction;
        predictionHash = recorded.predictionHash;
      }
      insist(Date.now() < Date.parse(capture.input.targetTipoff), 'Capture became late');
      rows.push({ gameId: capture.contract.gameId, playerId: capture.contract.playerId, status: prediction.status,
        blockers: prediction.blockedReasons, prediction, predictionHash, recorded: predictionHash !== null });
    } catch (error) {
      rows.push({ gameId: capture.contract.gameId, playerId: capture.contract.playerId, status: 'BLOCKED',
        blockers: [error instanceof Error ? error.message : 'V1_CAPTURE_FAILED'], prediction: null,
        predictionHash: null, recorded: false });
    }
  }
  return { modelVersion: 'NBA_MODEL_V1' as const, validationStatus: 'UNVALIDATED' as const,
    publicationAllowed: false as const, admission: 'NOT_ADMITTED' as const,
    status: rows.some(row => row.status === 'PROVISIONAL_RESEARCH') ? 'PROVISIONAL_RESEARCH' as const : 'BLOCKED' as const,
    blockers, rows,
    provenanceLimitation: 'Receipt hashes verify local bytes, not source authenticity or trustworthy observation timestamps.' };
}