import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { predictNBAMarket } from './engine';
import { getNBAHistoricalValue, NBA_MARKET_LABELS } from '../market';
import { evaluateNBAForwardValidation } from './validation';
import type { NBAProjectionInput } from './types';
import type { NBAProspectiveGrade } from '../prospectiveLedger/types';

export function forwardHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function exact(value: unknown, fields: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join('|') !== [...fields].sort().join('|')) throw new Error(`Exact schema required: ${fields.join(',')}`);
}

export function insist(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function timestamp(value: unknown): number {
  insist(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value), 'Canonical UTC timestamp required');
  const parsed = Date.parse(value);
  insist(Number.isFinite(parsed) && new Date(parsed).toISOString() === value, 'Invalid timestamp');
  return parsed;
}

function text(value: unknown): asserts value is string {
  insist(typeof value === 'string' && value.trim().length > 0, 'Nonempty string required');
}

function integer(value: unknown, minimum = 0): asserts value is number {
  insist(typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum, 'Nonnegative integer required');
}

export interface ForwardRef { path: string; sha256: string }
export interface ForwardReceipt {
  kind: string; sourceId: string; observedAt: string; knownAt: string; asOf: string; data: unknown;
}
export type ForwardRead = (ref: ForwardRef) => unknown;
export interface ForwardRules { id: string; tie: 'PUSH'; void: 'SPORTSBOOK_RECEIPT_ONLY' }
export interface ForwardContract {
  gameId: string; playerId: number; market: NBAProjectionInput['market']; line: number;
  direction: 'over' | 'under'; sportsbook: string; includesOT: boolean; settlementRules: ForwardRules;
}
export interface ForwardCaptureInput {
  schemaVersion: 1; manifestHash: string; input: NBAProjectionInput;
  contract: ForwardContract;
  receipts: { schedule: ForwardRef; availability: ForwardRef; quote: ForwardRef; observations: ForwardRef };
}
export interface ForwardRegistration {
  schemaVersion: 1; windowStart: string;
  policy: { status: 'UNAPPROVED'; thresholds: 'EXTERNAL_PENDING'; probability: 'SELECTED_GIVEN_NO_PUSH' };
  operatorAttestation: { operator: string; declaration: 'LOCAL_RESEARCH_ONLY_NOT_APPROVAL' };
}

export function validateRegistration(raw: unknown): ForwardRegistration {
  exact(raw, ['schemaVersion', 'windowStart', 'policy', 'operatorAttestation']);
  insist(raw.schemaVersion === 1, 'Schema version required');
  timestamp(raw.windowStart);
  exact(raw.policy, ['status', 'thresholds', 'probability']);
  insist(raw.policy.status === 'UNAPPROVED' && raw.policy.thresholds === 'EXTERNAL_PENDING'
    && raw.policy.probability === 'SELECTED_GIVEN_NO_PUSH', 'Independent policy review remains pending');
  exact(raw.operatorAttestation, ['operator', 'declaration']);
  text(raw.operatorAttestation.operator);
  insist(raw.operatorAttestation.declaration === 'LOCAL_RESEARCH_ONLY_NOT_APPROVAL', 'Local research attestation required');
  return raw as unknown as ForwardRegistration;
}

export function receipt(ref: ForwardRef, kind: string, read: ForwardRead, now: number): ForwardReceipt {
  exact(ref, ['path', 'sha256']);
  text(ref.path);
  insist(typeof ref.sha256 === 'string' && /^[a-f0-9]{64}$/.test(ref.sha256), 'SHA256 required');
  const raw = read(ref);
  exact(raw, ['kind', 'sourceId', 'observedAt', 'knownAt', 'asOf', 'data']);
  insist(raw.kind === kind, `Expected ${kind} receipt`);
  text(raw.sourceId);
  insist(timestamp(raw.asOf) <= timestamp(raw.observedAt) && timestamp(raw.observedAt) <= timestamp(raw.knownAt)
    && timestamp(raw.knownAt) <= now, 'Receipt time chain must be asOf <= observedAt <= knownAt <= clock');
  return raw as unknown as ForwardReceipt;
}

function validateContract(raw: unknown): asserts raw is ForwardContract {
  exact(raw, ['gameId', 'playerId', 'market', 'line', 'direction', 'sportsbook', 'includesOT', 'settlementRules']);
  text(raw.gameId); integer(raw.playerId, 1); text(raw.sportsbook);
  insist(typeof raw.market === 'string' && Object.hasOwn(NBA_MARKET_LABELS, raw.market) && raw.market !== 'minutes', 'Count market required');
  insist(typeof raw.line === 'number' && Number.isFinite(raw.line) && raw.line >= 0 && Number.isInteger(raw.line * 2), 'Nonnegative whole/half line required');
  insist(raw.direction === 'over' || raw.direction === 'under', 'Direction required');
  insist(typeof raw.includesOT === 'boolean', 'includesOT must be explicit');
  exact(raw.settlementRules, ['id', 'tie', 'void']); text(raw.settlementRules.id);
  insist(raw.settlementRules.tie === 'PUSH' && raw.settlementRules.void === 'SPORTSBOOK_RECEIPT_ONLY', 'Explicit supported sportsbook rules required');
}

function validateProjection(raw: unknown): asserts raw is NBAProjectionInput {
  exact(raw, ['playerId', 'teamId', 'playerName', 'market', 'targetPhase', 'targetSeason', 'targetGameId', 'targetTipoff',
    'observations', 'injury', 'line', 'direction', 'americanOdds', 'sportsbook', 'quoteTimestamp']);
  integer(raw.playerId, 1); integer(raw.teamId, 1); integer(raw.targetSeason, 1); text(raw.playerName); text(raw.targetGameId);
  insist(['REGULAR', 'PLAY_IN', 'POSTSEASON'].includes(String(raw.targetPhase)), 'Known season phase required');
  insist(['FEED_UNAVAILABLE', 'REPORT_MISSING', 'REPORTED_AVAILABLE', 'PROBABLE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT', 'MINUTES_RESTRICTED', 'UNKNOWN'].includes(String(raw.injury)), 'Invalid availability');
  insist(typeof raw.americanOdds === 'number' && Number.isSafeInteger(raw.americanOdds) && Math.abs(raw.americanOdds) >= 100, 'Real American quote required');
  timestamp(raw.targetTipoff); timestamp(raw.quoteTimestamp);
  insist(Array.isArray(raw.observations), 'Observations required');
  const ids = new Set<string>();
  for (const observation of raw.observations) {
    exact(observation, ['log', 'season', 'phase', 'source']); text(observation.source);
    insist(observation.season === raw.targetSeason && observation.phase === raw.targetPhase, 'Exact season/phase required');
    exact(observation.log, ['gameId', 'date', 'opponent', 'opponentAbbreviation', 'homeAway', 'result', 'stats']);
    const log = observation.log;
    text(log.gameId); text(log.opponent); text(log.opponentAbbreviation);
    insist(log.homeAway === 'home' || log.homeAway === 'away', 'Home/away required');
    insist(log.result === 'W' || log.result === 'L', 'Completed result required');
    timestamp(log.date);
    insist(!ids.has(log.gameId) && log.gameId !== raw.targetGameId, 'Duplicate or target history game'); ids.add(log.gameId);
    insist(log.stats && typeof log.stats === 'object' && !Array.isArray(log.stats), 'Stats required');
    for (const [key, value] of Object.entries(log.stats)) {
      insist(['points', 'totalRebounds', 'assists', 'minutes', 'threePointFieldGoalsMade-threePointFieldGoalsAttempted', 'steals', 'blocks', 'turnovers'].includes(key), 'Unsupported stat field');
      insist(value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0 && (key === 'minutes' || Number.isInteger(value)), 'Invalid stat');
    }
  }
}

function buildForwardPrediction(raw: unknown, registration: ForwardRegistration, read: ForwardRead, now: number) {
  validateRegistration(registration);
  exact(raw, ['schemaVersion', 'manifestHash', 'input', 'contract', 'receipts']);
  insist(raw.schemaVersion === 1 && typeof raw.manifestHash === 'string' && /^[a-f0-9]{64}$/.test(raw.manifestHash), 'Manifest hash required');
  validateProjection(raw.input); validateContract(raw.contract);
  const input = raw.input;
  const contract = raw.contract;
  const tipoff = timestamp(input.targetTipoff);
  insist(now < tipoff && now >= timestamp(registration.windowStart), 'Clock must be inside pregame window');
  insist(contract.gameId === input.targetGameId && contract.playerId === input.playerId && contract.market === input.market
    && contract.line === input.line && contract.direction === input.direction && contract.sportsbook === input.sportsbook, 'Exact contract identity required');
  exact(raw.receipts, ['schedule', 'availability', 'quote', 'observations']);
  const refs = raw.receipts as unknown as ForwardCaptureInput['receipts'];
  const schedule = receipt(refs.schedule, 'schedule', read, now);
  insist(isDeepStrictEqual(schedule.data, { gameId: input.targetGameId, playerId: input.playerId, teamId: input.teamId,
    season: input.targetSeason, phase: input.targetPhase, tipoff: input.targetTipoff, status: 'SCHEDULED' }), 'Schedule identity mismatch');
  const availability = receipt(refs.availability, 'availability', read, now);
  insist(isDeepStrictEqual(availability.data, { gameId: input.targetGameId, playerId: input.playerId, status: input.injury }), 'Availability identity mismatch');
  const quote = receipt(refs.quote, 'quote', read, now);
  insist(isDeepStrictEqual(quote.data, { contract, americanOdds: input.americanOdds, quoteTimestamp: input.quoteTimestamp }), 'Quote identity/rules mismatch');
  const quoteTime = timestamp(input.quoteTimestamp);
  insist(quoteTime <= timestamp(quote.asOf) && now - quoteTime <= 300_000, 'Quote must be known and fresh within five minutes');
  const history = receipt(refs.observations, 'observations', read, now);
  exact(history.data, ['playerId', 'completed']);
  insist(history.data.playerId === input.playerId && Array.isArray(history.data.completed)
    && history.data.completed.length === input.observations.length, 'History player/length mismatch');
  for (const [index, proof] of history.data.completed.entries()) {
    exact(proof, proof && typeof proof === 'object' && 'finalObservedAt' in proof
      ? ['observation', 'status', 'completedAt', 'finalObservedAt'] : ['observation', 'status', 'completedAt']);
    const observation = input.observations[index];
    insist(isDeepStrictEqual(proof.observation, observation) && proof.status === 'FINAL', 'Original completed observation mismatch');
    insist(proof.completedAt !== null || 'finalObservedAt' in proof, 'Observed final proof required when completion time is unknown');
    const end = proof.completedAt === null ? timestamp(proof.finalObservedAt) : timestamp(proof.completedAt);
    if ('finalObservedAt' in proof) {
      insist(proof.completedAt === null && timestamp(proof.finalObservedAt) <= timestamp(history.asOf),
        'Observed final must be explicit, pre-receipt evidence, not a fabricated completion time');
    }
    insist(timestamp(observation.log.date) < end && end <= timestamp(history.asOf) && end < tipoff, 'Strict pretarget completion proof required');
    const value = getNBAHistoricalValue(input.market, observation.log.stats);
    insist(value === null || Number.isSafeInteger(value) && value >= 0, 'Count history required');
  }
  const output = predictNBAMarket({ ...input, evaluatedAt: new Date(now).toISOString() });
  const blockedReasons = [
    ...(output.availableSampleSize < 8 ? ['INSUFFICIENT_AVAILABLE_SAMPLE'] : []),
    ...(input.injury !== 'REPORTED_AVAILABLE' ? ['REPORTED_AVAILABLE_REQUIRED'] : []),
    ...(!output.probabilities ? ['NO_MODEL_PROBABILITIES'] : []),
  ];
  const probabilities = output.probabilities;
  if (probabilities) insist(Object.values(probabilities).every(value => Number.isFinite(value) && value >= 0 && value <= 1)
    && Math.abs(probabilities.over + probabilities.under + probabilities.push - 1) < 1e-9, 'Invalid model fractions');
  const conditional = probabilities && probabilities.over + probabilities.under > 0
    ? probabilities[contract.direction] / (probabilities.over + probabilities.under) : null;
  if (conditional === null || conditional <= 0 || conditional >= 1) blockedReasons.push('NO_INTERIOR_CONDITIONAL_PROBABILITY');
  const policyHash = forwardHash(registration.policy);
  return {
    schemaVersion: 1 as const, modelVersion: 'NBA_MODEL_V1' as const, manifestHash: raw.manifestHash, policyHash,
    decisionKey: forwardHash({ gameId: contract.gameId, playerId: contract.playerId, market: contract.market,
      line: contract.line, direction: contract.direction, sportsbook: contract.sportsbook, policyHash }),
    predictedAt: new Date(now).toISOString(), origin: 'LOCAL_RECORD_AWAITING_AUDIT' as const,
    admission: 'NOT_ADMITTED' as const, publishable: false as const, validationStatus: 'UNVALIDATED' as const,
    hashMeaning: 'LOCAL_BYTES_ONLY_NOT_SEMANTIC_OR_TIMESTAMP_AUTHENTICATION' as const,
    outputAsOfMeaning: 'ENGINE_EFFECTIVE_HISTORY_CUTOFF_NOT_SOURCE_OBSERVATION_TIME' as const,
    status: blockedReasons.length ? 'BLOCKED' as const : 'PROVISIONAL_RESEARCH' as const,
    blockedReasons, original: raw as unknown as ForwardCaptureInput, output,
    selectedConditionalProbability: blockedReasons.length ? null : conditional,
  };
}

export type ForwardPrediction = ReturnType<typeof prepareForwardPrediction>;

export function prepareForwardPrediction(raw: unknown, registration: ForwardRegistration, read: ForwardRead) {
  return buildForwardPrediction(raw, registration, read, Date.now());
}

export function verifyForwardPrediction(prediction: ForwardPrediction, registration: ForwardRegistration, read: ForwardRead) {
  const rebuilt = buildForwardPrediction(prediction.original, registration, read, timestamp(prediction.predictedAt));
  insist(isDeepStrictEqual(rebuilt, prediction), 'Stored prediction does not replay exactly');
  return prediction;
}

export function prepareForwardSettlement(raw: unknown, prediction: ForwardPrediction, predictionHash: string, read: ForwardRead) {
  const now = Date.now();
  exact(raw, ['schemaVersion', 'predictionHash', 'receipt']);
  insist(raw.schemaVersion === 1 && raw.predictionHash === predictionHash, 'Prediction hash mismatch');
  insist(prediction.status === 'PROVISIONAL_RESEARCH', 'Blocked capture cannot settle a prediction');
  const final = receipt(raw.receipt as ForwardRef, 'settlement', read, now);
  const data = final.data;
  exact(data, ['contract', 'tipoff', 'status', 'completedAt', 'actual', 'sportsbookDecision', 'reason']);
  insist(isDeepStrictEqual(data.contract, prediction.original.contract) && data.tipoff === prediction.original.input.targetTipoff
    && data.status === 'FINAL', 'Exact final settlement identity/rules required');
  const tipoff = timestamp(data.tipoff);
  insist(timestamp(prediction.predictedAt) < tipoff && timestamp(final.observedAt) > tipoff
    && timestamp(data.completedAt) > tipoff && timestamp(data.completedAt) <= timestamp(final.asOf)
    && timestamp(prediction.predictedAt) < now, 'Final settlement time chain required');
  insist(data.sportsbookDecision === 'ACTION' || data.sportsbookDecision === 'VOID', 'Sportsbook decision required');
  let grade: Exclude<NBAProspectiveGrade, 'PENDING' | 'UNGRADABLE'>;
  if (data.sportsbookDecision === 'VOID') {
    text(data.reason);
    insist(data.actual === null || typeof data.actual === 'number' && Number.isSafeInteger(data.actual) && data.actual >= 0, 'Invalid void actual');
    grade = 'VOID';
  } else {
    integer(data.actual); insist(data.reason === null, 'Action reason must be null');
    const { line, direction } = prediction.original.contract;
    grade = data.actual === line ? 'PUSH' : (direction === 'over' ? data.actual > line : data.actual < line) ? 'WIN' : 'LOSS';
  }
  return { schemaVersion: 1 as const, predictionHash, settledAt: new Date(now).toISOString(),
    origin: 'LOCAL_SETTLEMENT_AWAITING_AUDIT' as const, admission: 'NOT_ADMITTED' as const,
    grade, actual: data.actual as number | null, original: raw, finalReceipt: final };
}

export function forwardDiagnostics(predictions: ForwardPrediction[], settlements: ReturnType<typeof prepareForwardSettlement>[]) {
  const pendingAuditRows = settlements.flatMap(settlement => {
    const prediction = predictions.find(row => forwardHash(row) === settlement.predictionHash);
    if (!prediction || prediction.status !== 'PROVISIONAL_RESEARCH') return [];
    return [{ predictionHash: settlement.predictionHash, modelVersion: prediction.modelVersion,
      origin: settlement.origin, admission: settlement.admission,
      slateId: prediction.original.input.targetTipoff.slice(0, 10),
      predictedAt: prediction.predictedAt, settledAt: settlement.settledAt,
      probability: prediction.selectedConditionalProbability, grade: settlement.grade }];
  });
  const markets = ['points', 'rebounds', 'assists'] as const;
  const perMarket = markets.map(market => {
    const captured = predictions.filter(row => row.original.contract.market === market);
    const settled = settlements.filter(settlement => captured.some(prediction => forwardHash(prediction) === settlement.predictionHash));
    return { market, captured: captured.length,
      provisional: captured.filter(row => row.status === 'PROVISIONAL_RESEARCH').length,
      blocked: captured.filter(row => row.status === 'BLOCKED').length,
      settled: settled.length, pendingIndependentAudit: settled.length, admittedForCalibration: 0 };
  });
  const evaluation = evaluateNBAForwardValidation([]);
  return { predictions: predictions.length, blocked: predictions.filter(row => row.status === 'BLOCKED').length,
    receiptBackedSettlements: settlements.length, pendingIndependentAudit: settlements.length,
    pendingAuditRows, observations: [], evaluation, publicationAllowed: false,
    approval: 'EXTERNAL_PENDING', minimumThresholds: 'EXTERNAL_PENDING', formalHoldout: false,
    probabilityPolicy: 'SELECTED_GIVEN_NO_PUSH_PENDING_REVIEW',
    independentReviewReport: {
      schemaVersion: 'nba-v1-independent-review-summary/1',
      status: 'INSUFFICIENT_GENUINE_FORWARD_SAMPLE' as const,
      modelVersion: 'NBA_MODEL_V1' as const,
      publicationStatus: 'UNVALIDATED' as const,
      publicationAllowed: false as const,
      sample: { capturedPredictions: predictions.length, receiptBackedSettlements: settlements.length,
        admittedForwardSettledRows: 0, chronologicalHoldoutPredictions: evaluation.chronologicalHoldoutSample,
        chronologicalHoldoutSlates: evaluation.chronologicalHoldoutSlates },
      calibration: { brierScore: evaluation.brierScore, logLoss: evaluation.logLoss,
        buckets: evaluation.calibrationBuckets },
      perMarket,
      proposedUnapprovedFloors: { settledPredictions: 1000, gameClusters: 100, slates: 30,
        predictionsPerMarket: 200, selectedActionBets: 500 },
      unresolvedGaps: [
        'No rows have been independently admitted as genuine FORWARD_SETTLED observations.',
        'V1 acceptance thresholds remain an unsigned draft and the untouched future holdout is not registered.',
        'Per-market calibration sample sizes are zero until externally reviewed admission.',
        'Local hashes do not authenticate source semantics, original observation times, or a trustworthy system clock.',
        'Availability, identity, exact quote/settlement semantics, and final outcomes require independent source audit.',
      ],
    },
    limitation: 'Local hashes do not authenticate source semantics, original observation times, or a trustworthy system clock.' };
}