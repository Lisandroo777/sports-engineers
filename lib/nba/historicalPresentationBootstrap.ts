import { createHash } from 'node:crypto';

export const HISTORICAL_PRESENTATION_HASH = 'd71ba08ed0b38d0c9980e21df991ae08e8f081a31ee637cc715292a119e17188';
export const HISTORICAL_RECEIPT_HASH = 'acceb54ce155093493840b78b728fbf02340bfdc208783b11097e888f51f9d05';
export const HISTORICAL_SESSION_HASH = 'e848de240dbb40782ad9027f86077759ed53fcd1c3c75c5840b4fc714455b31d';
export const HISTORICAL_BOOTSTRAP_ID = '419efc40-15e4-4e50-94df-692b528e2104';
export const HISTORICAL_BOOTSTRAP_DATE = '2026-11-04';
export const historicalBytesHash = (value: string) => createHash('sha256').update(value).digest('hex');

export function verifyHistoricalPresentationPayload(value: unknown): { presentation: string; receipt: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('|') !== 'presentation|receipt') throw new Error('HISTORICAL_PAYLOAD_REJECTED');
  const payload = value as { presentation: string; receipt: string };
  if (typeof payload.presentation !== 'string' || typeof payload.receipt !== 'string'
    || Buffer.byteLength(payload.presentation) !== 491882 || Buffer.byteLength(payload.receipt) !== 101338
    || historicalBytesHash(payload.presentation) !== HISTORICAL_PRESENTATION_HASH
    || historicalBytesHash(payload.receipt) !== HISTORICAL_RECEIPT_HASH) throw new Error('HISTORICAL_PAYLOAD_REJECTED');
  const original = JSON.parse(payload.presentation);
  const receipt = JSON.parse(payload.receipt);
  if (original.nbaPresentation?.picks?.length !== 17 || receipt.data?.id !== '91df86557819598ca270ba35410cfcfa'
    || receipt.observedAt !== '2026-11-04T02:52:20.102Z'
    || !original.nbaPresentation.picks.every((pick: { disposition: string; metrics: { trueProbability: unknown; modelProbability: unknown; evPercent: unknown } }) =>
      pick.disposition === 'RESEARCH_ONLY' && pick.metrics.trueProbability === null && pick.metrics.modelProbability === null
      && pick.metrics.evPercent === null)) throw new Error('HISTORICAL_PAYLOAD_REJECTED');
  return payload;
}

export function historicalDisplay(payload: { presentation: string; receipt: string }) {
  const original = JSON.parse(verifyHistoricalPresentationPayload(payload).presentation);
  return { kind: 'HISTORICAL_PRESENTATION_BOOTSTRAP', fullSessionImported: false, priceStatus: 'EXPIRED',
    publishable: false, presentationHash: HISTORICAL_PRESENTATION_HASH, receiptHash: HISTORICAL_RECEIPT_HASH,
    fullSessionHash: HISTORICAL_SESSION_HASH, count: 17,
    cards: original.nbaPresentation.picks.map((pick: { candidateId: string; subject: unknown;
      pricing: { sportsbook: string; americanOdds: number; quoteTimestamp: string }; researchEvidence: unknown[]; missing: string[] }) => ({
      candidateId: pick.candidateId, subject: pick.subject, sportsbook: pick.pricing.sportsbook,
      americanOdds: pick.pricing.americanOdds, quoteTimestamp: pick.pricing.quoteTimestamp,
      researchEvidence: pick.researchEvidence, missing: pick.missing, priceStatus: 'EXPIRED',
    })) };
}