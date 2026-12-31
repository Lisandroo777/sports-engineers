import { createHash, createPublicKey, verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import proposal from '../../../reports/nba-v1/acceptance-criteria-proposal-2026-11-02.json';
import { getNBAHistoricalValue } from '../market';
import { V1_ACCEPTANCE_POLICY_HASH, v1AcceptanceRowHash, type V1AcceptanceRow } from './v1Acceptance';
import { forwardHash, exact, insist, timestamp, receipt, verifyForwardPrediction, prepareForwardSettlement,
  type ForwardPrediction, type ForwardRef, type ForwardRegistration } from './v1Forward';
import { nbaExpectedValuePercent, noVigMarketProbability } from './pricing';

export interface V1TrustedReviewer {
  reviewerId: string;
  keyId: string;
  publicKey: string;
  role: 'INDEPENDENT_REVIEWER';
}

export interface V1SignedEnvelope<Payload> {
  algorithm: 'Ed25519';
  encoding: 'FORWARD_HASH_UTF8';
  reviewerId: string;
  keyId: string;
  payload: Payload;
  payloadHash: string;
  signature: string;
}

export interface V1AdmissionScope {
  schemaVersion: 1;
  purpose: 'DIAGNOSTIC_EVIDENCE_ONLY_NOT_POLICY_APPROVAL';
  operatorId: string;
  policyHash: string;
  modelHash: string;
  calibratorHash: string;
  selectionPolicyHash: string;
  originalRegistrationHash: string;
  windowStart: string;
  windowEnd: string;
  registeredAt: string;
  captureCutoffMinutes: number;
}

export interface V1AdmissionReview {
  schemaVersion: 1;
  decision: 'ADMIT_DIAGNOSTIC_EVIDENCE_ONLY';
  auditId: string;
  auditedAt: string;
  scopeHash: string;
  predictionHash: string;
  settlementHash: string;
  receiptManifestHash: string;
  attestations: {
    sourceAuthenticity: true;
    timestamps: true;
    custody: true;
    availabilityVerified: true;
    identityVerified: true;
    settlementVerified: true;
    twoSidedQuoteSemantics: true;
    leakageViolations: 0;
    unresolvedConflicts: 0;
    backdated: false;
  };
}

export interface V1AdmissionSource {
  normalized: ForwardRef;
  sourceURL: string;
  raw: ForwardRef;
}

export interface V1AdmissionArtifact {
  prediction: ForwardPrediction;
  settlement: ReturnType<typeof prepareForwardSettlement>;
  settlementHash: string;
  originalRegistration: ForwardRegistration;
  registration: V1SignedEnvelope<V1AdmissionScope>;
  review: V1SignedEnvelope<V1AdmissionReview>;
  sources: readonly V1AdmissionSource[];
  twoSidedQuote: ForwardRef;
}

export interface V1AdmissionVerification {
  trust: readonly V1TrustedReviewer[];
  operator: { id: string; publicKeys: readonly string[] };
  readReceiptBytes: (ref: ForwardRef) => Uint8Array;
}

export type V1AdmissionInput = V1AdmissionArtifact & V1AdmissionVerification;

function hash(value: unknown): asserts value is string {
  insist(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value), 'Exact SHA256 required');
}

function text(value: unknown): asserts value is string {
  insist(typeof value === 'string' && value.length > 0 && value.trim() === value, 'Nonempty trimmed text required');
}

function publicKey(pem: string) {
  const key = createPublicKey(pem);
  insist(key.asymmetricKeyType === 'ed25519', 'Ed25519 public key required');
  return key;
}

function verifyEnvelope<Payload>(envelope: V1SignedEnvelope<Payload>, config: V1AdmissionVerification) {
  exact(envelope, ['algorithm', 'encoding', 'reviewerId', 'keyId', 'payload', 'payloadHash', 'signature']);
  insist(envelope.algorithm === 'Ed25519' && envelope.encoding === 'FORWARD_HASH_UTF8', 'Unsupported signature convention');
  text(envelope.reviewerId); text(envelope.keyId);
  insist(config.operator.publicKeys.length > 0 && envelope.reviewerId !== config.operator.id, 'Independent reviewer distinct from operator required');
  const matches = config.trust.filter(key => key.reviewerId === envelope.reviewerId && key.keyId === envelope.keyId);
  insist(matches.length === 1 && matches[0].role === 'INDEPENDENT_REVIEWER', 'Exactly one externally trusted reviewer key required');
  const key = publicKey(matches[0].publicKey);
  const der = key.export({ type: 'spki', format: 'der' });
  insist(config.operator.publicKeys.every(operatorKey => !der.equals(publicKey(operatorKey).export({ type: 'spki', format: 'der' }))),
    'Operator key cannot approve evidence under a reviewer alias');
  hash(envelope.payloadHash);
  insist(envelope.payloadHash === forwardHash(envelope.payload), 'Signed payload hash mismatch');
  insist(typeof envelope.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(envelope.signature), 'Canonical Ed25519 signature required');
  insist(verify(null, Buffer.from(envelope.payloadHash, 'utf8'), key, Buffer.from(envelope.signature, 'base64')), 'Invalid reviewer signature');
}

function sourceURL(value: unknown) {
  text(value);
  const url = new URL(value);
  insist(url.protocol === 'https:' && !!url.hostname && !url.username && !url.password && !url.hash, 'HTTPS source URL required');
}

function easternSlate(tipoff: string) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(tipoff));
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)!.value).join('-');
}

export function prepareV1Admission(input: V1AdmissionInput) {
  const now = Date.now();
  const { prediction, settlement, registration, review, originalRegistration, sources, twoSidedQuote } = input;
  text(input.operator.id);
  verifyEnvelope(registration, input);
  verifyEnvelope(review, input);
  insist(registration.reviewerId === review.reviewerId && registration.keyId === review.keyId, 'Scope and audit must have the same pinned reviewer');
  const scope = registration.payload;
  exact(scope, ['schemaVersion', 'purpose', 'operatorId', 'policyHash', 'modelHash', 'calibratorHash', 'selectionPolicyHash',
    'originalRegistrationHash', 'windowStart', 'windowEnd', 'registeredAt', 'captureCutoffMinutes']);
  insist(scope.schemaVersion === 1 && scope.purpose === 'DIAGNOSTIC_EVIDENCE_ONLY_NOT_POLICY_APPROVAL', 'Policy approval is not admission');
  for (const value of [scope.policyHash, scope.modelHash, scope.calibratorHash, scope.selectionPolicyHash, scope.originalRegistrationHash]) hash(value);
  insist(scope.policyHash === V1_ACCEPTANCE_POLICY_HASH && scope.modelHash === prediction.manifestHash
    && scope.originalRegistrationHash === forwardHash(originalRegistration), 'Frozen scope hash mismatch');
  insist(scope.operatorId === input.operator.id && originalRegistration.operatorAttestation.operator === input.operator.id,
    'Original operator identity mismatch');
  const start = timestamp(scope.windowStart);
  const end = timestamp(scope.windowEnd);
  insist(timestamp(scope.registeredAt) < start && start < end && scope.windowStart === originalRegistration.windowStart,
    'Scope must be registered before the frozen original window');
  insist(Number.isSafeInteger(scope.captureCutoffMinutes)
    && scope.captureCutoffMinutes >= proposal.registration.captureCutoffProposalMinutesBeforeTipoff, 'Proposed capture cutoff cannot be weakened');
  const predictedAt = timestamp(prediction.predictedAt);
  const tipoff = timestamp(prediction.original.input.targetTipoff);
  insist(start <= predictedAt && predictedAt < end && start <= tipoff && tipoff < end
    && predictedAt <= tipoff - scope.captureCutoffMinutes * 60_000, 'Prediction must precede cutoff inside frozen window');

  const readBytes = (ref: ForwardRef) => {
    exact(ref, ['path', 'sha256']); text(ref.path); hash(ref.sha256);
    const bytes = input.readReceiptBytes(ref);
    insist(bytes instanceof Uint8Array && createHash('sha256').update(bytes).digest('hex') === ref.sha256, 'Receipt bytes hash mismatch');
    return bytes;
  };
  const read = (ref: ForwardRef): unknown => JSON.parse(Buffer.from(readBytes(ref)).toString('utf8'));
  verifyForwardPrediction(prediction, originalRegistration, read);
  insist(prediction.status === 'PROVISIONAL_RESEARCH', 'Blocked prediction cannot be admitted');
  const predictionHash = forwardHash(prediction);
  hash(input.settlementHash);
  insist(forwardHash(settlement) === input.settlementHash && settlement.predictionHash === predictionHash, 'Settlement hash mismatch');
  const replay = prepareForwardSettlement(settlement.original, prediction, predictionHash, read);
  const { settledAt: replayTime, ...replayed } = replay;
  const { settledAt, ...saved } = settlement;
  insist(timestamp(replayTime) === now && isDeepStrictEqual(replayed, saved), 'Settlement does not replay exactly');
  insist(timestamp(settledAt) >= timestamp(settlement.finalReceipt.knownAt) && timestamp(settledAt) > tipoff
    && timestamp(settledAt) <= now, 'Saved settlement clock invalid');

  exact(settlement.original, ['schemaVersion', 'predictionHash', 'receipt']);
  const required = [...Object.values(prediction.original.receipts), settlement.original.receipt as ForwardRef];
  insist(Array.isArray(sources) && sources.length === required.length, 'Every original receipt requires raw source custody');
  const seen = new Set<string>();
  for (const source of sources) {
    exact(source, ['normalized', 'sourceURL', 'raw']);
    const identity = forwardHash(source.normalized);
    insist(required.some(ref => isDeepStrictEqual(ref, source.normalized)) && !seen.has(identity), 'Exact unique normalized receipt binding required');
    seen.add(identity); sourceURL(source.sourceURL); read(source.normalized as ForwardRef);
    insist(readBytes(source.raw as ForwardRef).byteLength > 0, 'Nonempty raw source required');
  }
  const supplement = receipt(twoSidedQuote, 'two-sided-quote', read, predictedAt);
  const quote = supplement.data;
  exact(quote, ['contract', 'americanOdds', 'oppositeAmericanOdds', 'quoteTimestamp', 'sourceURL', 'raw']);
  insist(isDeepStrictEqual(quote.contract, { ...prediction.original.contract, period: 'FULL_GAME' })
    && quote.americanOdds === prediction.original.input.americanOdds
    && quote.quoteTimestamp === prediction.original.input.quoteTimestamp, 'Exact same-book two-sided contract/period/price required');
  for (const odds of [quote.americanOdds, quote.oppositeAmericanOdds]) {
    insist(typeof odds === 'number' && Number.isSafeInteger(odds) && Math.abs(odds) >= 100, 'Two real American prices required');
  }
  const originalQuote = receipt(prediction.original.receipts.quote, 'quote', read, predictedAt);
  insist(supplement.sourceId === originalQuote.sourceId, 'Two-sided quote source identity mismatch');
  insist(timestamp(quote.quoteTimestamp) <= timestamp(supplement.asOf)
    && predictedAt - timestamp(quote.quoteTimestamp) <= proposal.scope.quoteMaxAgeMilliseconds, 'Two-sided quote stale or future');
  sourceURL(quote.sourceURL);
  insist(readBytes(quote.raw as ForwardRef).byteLength > 0, 'Raw two-sided quote source required');
  const receiptManifestHash = forwardHash({ sources, twoSidedQuote });
  const audit = review.payload;
  exact(audit, ['schemaVersion', 'decision', 'auditId', 'auditedAt', 'scopeHash', 'predictionHash', 'settlementHash', 'receiptManifestHash', 'attestations']);
  text(audit.auditId);
  insist(audit.schemaVersion === 1 && audit.decision === 'ADMIT_DIAGNOSTIC_EVIDENCE_ONLY', 'Explicit diagnostic admission review required');
  insist(audit.scopeHash === registration.payloadHash && audit.predictionHash === predictionHash
    && audit.settlementHash === input.settlementHash && audit.receiptManifestHash === receiptManifestHash, 'Review exact evidence hashes mismatch');
  insist(timestamp(audit.auditedAt) >= timestamp(settledAt) && timestamp(audit.auditedAt) <= now, 'Review must follow settlement and precede clock');
  insist(isDeepStrictEqual(audit.attestations, { sourceAuthenticity: true, timestamps: true, custody: true,
    availabilityVerified: true, identityVerified: true, settlementVerified: true, twoSidedQuoteSemantics: true,
    leakageViolations: 0, unresolvedConflicts: 0, backdated: false }), 'Independent semantic, custody, timestamp and zero-leakage attestations required');

  const original = prediction.original.input;
  insist(original.targetPhase === proposal.scope.phase && (proposal.scope.markets as readonly string[]).includes(original.market), 'Outside diagnostic policy scope');
  const history = original.observations.filter(observation => observation.log.stats.minutes != null
    && observation.log.stats.minutes >= proposal.scope.minimumHistoryMinutes
    && getNBAHistoricalValue(original.market, observation.log.stats) !== null);
  insist(history.length === prediction.output.availableSampleSize && history.length >= proposal.scope.eightGameMinimum, 'History must match usable engine sample');
  const outcomes = prediction.output.probabilities;
  const probability = prediction.selectedConditionalProbability;
  insist(outcomes && probability !== null && probability > 0 && probability < 1, 'Interior model probability required');
  const americanOdds = quote.americanOdds as number;
  const oppositeAmericanOdds = quote.oppositeAmericanOdds as number;
  const marketProbability = noVigMarketProbability(americanOdds, oppositeAmericanOdds);
  const evPercent = nbaExpectedValuePercent({ outcomes, direction: original.direction!, americanOdds });
  insist(marketProbability !== null && evPercent !== null, 'Computed pricing required');
  const auditHash = forwardHash({ registration, review });
  const pregame = Object.values(prediction.original.receipts).map(ref => read(ref) as { knownAt: string });
  const payload: Omit<V1AcceptanceRow, 'rowHash'> = {
    admission: 'ADMITTED_FOR_EVALUATION', origin: 'FORWARD_SETTLED', modelVersion: 'NBA_MODEL_V1',
    policyHash: scope.policyHash, modelHash: scope.modelHash, calibratorHash: scope.calibratorHash,
    selectionPolicyHash: scope.selectionPolicyHash, gameId: original.targetGameId!, playerId: String(original.playerId),
    market: original.market as V1AcceptanceRow['market'], line: prediction.original.contract.line,
    direction: prediction.original.contract.direction, sportsbook: prediction.original.contract.sportsbook,
    slateId: easternSlate(original.targetTipoff!), phase: 'REGULAR', period: 'FULL_GAME', includesOT: prediction.original.contract.includesOT,
    settlementRulesHash: forwardHash(prediction.original.contract.settlementRules), predictedAt: prediction.predictedAt,
    tipoff: original.targetTipoff!, settledAt, probability, marketProbability, outcomes, evPercent, americanOdds, oppositeAmericanOdds,
    grade: settlement.grade,
    evidence: { auditId: audit.auditId, auditHash, receiptManifestHash, predictionHash, settlementHash: input.settlementHash,
      auditedAt: audit.auditedAt, recordedAt: prediction.predictedAt, decisionAt: prediction.predictedAt,
      sourceKnownAt: new Date(Math.max(...pregame.map(item => timestamp(item.knownAt)), timestamp(supplement.knownAt))).toISOString(),
      quoteUpdatedAt: quote.quoteTimestamp as string, quoteObservedAt: supplement.observedAt, quoteKnownAt: supplement.knownAt,
      historyDistinctGames: new Set(history.map(item => item.log.gameId)).size,
      historyMinimumMinutes: Math.min(...history.map(item => item.log.stats.minutes!)), currentSeasonSamePhase: true,
      availabilityVerified: true, identityVerified: true, priceVerified: true, settlementVerified: true,
      leakageViolations: 0, unresolvedConflicts: 0, backdated: false },
  };
  const row: V1AcceptanceRow = { ...payload, rowHash: v1AcceptanceRowHash(payload) };
  const artifact: V1AdmissionArtifact = { prediction, settlement, settlementHash: input.settlementHash, originalRegistration,
    registration, review, sources, twoSidedQuote };
  return { row, artifact, auditHash, auditEnvelopes: { registration, review },
    purpose: 'DIAGNOSTIC_EVIDENCE_ONLY' as const, policyApproved: false as const, modelApproved: false as const,
    publicationAllowed: false as const, parserAuthenticity: 'INDEPENDENT_REVIEWER_ATTESTED_NOT_MACHINE_PROVEN' as const };
}

export function verifyV1Admission(row: Readonly<V1AcceptanceRow>, artifact: V1AdmissionArtifact, config: V1AdmissionVerification): boolean {
  try {
    return isDeepStrictEqual(prepareV1Admission({ ...artifact, ...config }).row, row);
  } catch {
    return false;
  }
}