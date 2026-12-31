import { createHash } from 'node:crypto';
import {
  NBA_PROSPECTIVE_CUTOFF_MS, NBA_PROSPECTIVE_FROZEN_FINGERPRINT, NBA_PROSPECTIVE_LEDGER_GRADING_VERSION,
  NBA_PROSPECTIVE_LEDGER_MODEL_VERSION, NBA_PROSPECTIVE_LEDGER_SCHEMA_VERSION,
  type NBAProspectiveDirection, type NBAProspectiveGrade, type NBAProspectivePredictionSnapshot,
  type NBAProspectiveSettlementRevision, type NBAProspectiveSnapshotInput,
} from './types';
import { NBA_LEGACY_V2_REVISION, resolveNBAProspectiveModelRevision } from './modelRevision';

function finite(value: number, label: string) {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite.`);
}

export function nbaProspectiveFingerprint(input: NBAProspectiveSnapshotInput): string {
  const modelRevision = input.modelRevision === 'nba-v2-calibrated-v2-75pct'
    ? 'nba-v2-calibrated-v2-75pct' : undefined;
  const identity = { ...(modelRevision ? { modelRevision } : {}), frozenFingerprint: NBA_PROSPECTIVE_FROZEN_FINGERPRINT, gameId: input.gameId, playerId: input.playerId,
    market: input.market, direction: input.direction, sportsbook: input.sportsbook.trim().toLowerCase(), line: input.line,
    americanOdds: input.americanOdds, oppositeAmericanOdds: input.oppositeAmericanOdds };
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

export function nbaProspectiveContentFingerprint(snapshot: Omit<NBAProspectivePredictionSnapshot, 'contentFingerprint'> | NBAProspectivePredictionSnapshot): string {
  const { contentFingerprint: _contentFingerprint, ...content } = snapshot as NBAProspectivePredictionSnapshot;
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function createNBAProspectiveSnapshot(input: NBAProspectiveSnapshotInput, now = new Date()): NBAProspectivePredictionSnapshot {
  const tipoff = Date.parse(input.tipoff);
  const created = now.getTime();
  const cutoff = tipoff - NBA_PROSPECTIVE_CUTOFF_MS;
  if (!Number.isFinite(tipoff) || !Number.isFinite(created)) throw new Error('Valid tipoff and capture time are required.');
  if (created > cutoff) throw new Error('NBA prospective capture is after the 60-minute pregame cutoff.');
  if (!input.gameId || !/^[a-f0-9]{32}$/.test(input.eventId) || !input.homeTeam.trim() || !input.awayTeam.trim()
    || input.homeTeam === input.awayTeam || !Number.isSafeInteger(input.playerId) || input.playerId <= 0
    || !input.player.trim() || !input.team.trim() || !input.opponent.trim() || input.team === input.opponent
    || !input.sportsbook.trim() || !Number.isInteger(input.americanOdds) || input.americanOdds === 0
    || !Number.isInteger(input.oppositeAmericanOdds) || input.oppositeAmericanOdds === 0
    || !Number.isFinite(input.noVigProbability) || input.noVigProbability <= 0 || input.noVigProbability >= 1
    || !Number.isFinite(input.line) || !Number.isFinite(input.probability) || input.probability <= 0 || input.probability >= 1
    || !Number.isFinite(input.expectedStat) || !Number.isFinite(input.standardDeviation) || input.standardDeviation <= 0
    || !Number.isSafeInteger(input.priorSeasonGames) || input.priorSeasonGames < 20
    || !Number.isSafeInteger(input.currentSeasonGames) || input.currentSeasonGames < 0) {
    throw new Error('Prospective NBA snapshot is missing a valid, supported, priced model input.');
  }
  if (!['points', 'rebounds', 'assists'].includes(input.market) || !['over', 'under'].includes(input.direction)) {
    throw new Error('NBA V2 prospective ledger supports only frozen markets and directions.');
  }
  const requiredSources = new Set(['THE_ODDS_API', 'ESPN']);
  const receipts = input.inputs.receipts;
  for (const source of requiredSources) {
    if (!receipts.some(receipt => receipt.source === source)) throw new Error(`Missing ${source} input provenance.`);
  }
  for (const receipt of receipts) {
    const observedAt = Date.parse(receipt.observedAt);
    const sourceUpdatedAt = Date.parse(receipt.sourceUpdatedAt);
    if (!receipt.sourceId.trim() || !Number.isFinite(observedAt) || !Number.isFinite(sourceUpdatedAt)
      || observedAt > cutoff || sourceUpdatedAt > cutoff || sourceUpdatedAt > observedAt) {
      throw new Error(`Invalid or post-cutoff ${receipt.source} input provenance.`);
    }
  }
  const modelRevision = resolveNBAProspectiveModelRevision(input.modelRevision);
  const snapshot = {
    ...input,
    modelRevision: modelRevision.revisionId,
    schemaVersion: NBA_PROSPECTIVE_LEDGER_SCHEMA_VERSION,
    predictionId: '',
    lineageFromPredictionId: null,
    dedupeFingerprint: '',
    contentFingerprint: '',
    createdAt: now.toISOString(),
    cutoffAt: new Date(cutoff).toISOString(),
    modelVersion: NBA_PROSPECTIVE_LEDGER_MODEL_VERSION,
    frozenFingerprint: modelRevision.frozenFingerprint,
    publishable: false as const,
    status: 'PREGAME_VALID' as const,
  } satisfies NBAProspectivePredictionSnapshot;
  snapshot.dedupeFingerprint = nbaProspectiveFingerprint(input);
  snapshot.predictionId = `nba-v2-${snapshot.dedupeFingerprint}`;
  snapshot.contentFingerprint = nbaProspectiveContentFingerprint(snapshot);
  return snapshot;
}

export function validateNBAProspectiveSnapshot(snapshot: NBAProspectivePredictionSnapshot): void {
  const modelRevision = snapshot.modelRevision
    ? resolveNBAProspectiveModelRevision(snapshot.modelRevision)
    : undefined;
  if (modelRevision && snapshot.frozenFingerprint !== modelRevision.frozenFingerprint) {
    throw new Error('NBA prospective model freeze does not match the revision.');
  }
  if (snapshot.modelRevision === undefined && snapshot.frozenFingerprint !== NBA_PROSPECTIVE_FROZEN_FINGERPRINT) {
    throw new Error('NBA prospective legacy model freeze does not match.');
  }
  if (snapshot.schemaVersion !== NBA_PROSPECTIVE_LEDGER_SCHEMA_VERSION
    || snapshot.modelVersion !== NBA_PROSPECTIVE_LEDGER_MODEL_VERSION
    || (snapshot.modelRevision === undefined && snapshot.frozenFingerprint !== NBA_PROSPECTIVE_FROZEN_FINGERPRINT)
    || snapshot.publishable !== false || snapshot.status !== 'PREGAME_VALID') {
    throw new Error('NBA prospective snapshot does not match the frozen schema/model.');
  }
  const { predictionId, dedupeFingerprint, cutoffAt, createdAt, tipoff, inputs } = snapshot;
  if (predictionId !== `nba-v2-${dedupeFingerprint}` || !/^[a-f0-9]{64}$/.test(dedupeFingerprint)) {
    throw new Error('NBA prospective prediction ID or dedupe fingerprint is invalid.');
  }
  const { contentFingerprint: _contentFingerprint, lineageFromPredictionId: _lineage, schemaVersion: _schema, predictionId: _id, dedupeFingerprint: _fingerprint,
    createdAt: _created, cutoffAt: _cutoff, modelVersion: _model, frozenFingerprint: _frozen, publishable: _publishable,
    status: _status, ...snapshotInput } = snapshot;
  const expectedFingerprint = nbaProspectiveFingerprint(snapshotInput as NBAProspectiveSnapshotInput);
  if (expectedFingerprint !== dedupeFingerprint || nbaProspectiveContentFingerprint(snapshot) !== snapshot.contentFingerprint) {
    throw new Error('NBA prospective snapshot identity or contents were modified after creation.');
  }
  const cutoff = Date.parse(cutoffAt);
  if (!Number.isFinite(cutoff) || cutoff !== Date.parse(tipoff) - NBA_PROSPECTIVE_CUTOFF_MS || Date.parse(createdAt) > cutoff) {
    throw new Error('NBA prospective snapshot is outside the frozen pregame cutoff.');
  }
  for (const source of ['THE_ODDS_API', 'ESPN'] as const) {
    const receipts = inputs.receipts.filter(receipt => receipt.source === source);
    if (!receipts.length || receipts.some(receipt => !Number.isFinite(Date.parse(receipt.observedAt))
      || !Number.isFinite(Date.parse(receipt.sourceUpdatedAt)) || Date.parse(receipt.sourceUpdatedAt) > Date.parse(receipt.observedAt)
      || Date.parse(receipt.observedAt) > cutoff)) throw new Error(`NBA prospective ${source} provenance is invalid.`);
  }
}

export function gradeNBAActual(actual: number, line: number, direction: NBAProspectiveDirection): Exclude<NBAProspectiveGrade, 'PENDING' | 'VOID' | 'UNGRADABLE'> {
  finite(actual, 'Actual');
  finite(line, 'Line');
  if (actual === line) return 'PUSH';
  return direction === 'over' ? actual > line ? 'WIN' : 'LOSS' : actual < line ? 'WIN' : 'LOSS';
}

export function createNBASettlementRevision(input: {
  snapshot: NBAProspectivePredictionSnapshot;
  actual: number;
  sourceGameId: string;
  sourceSignature: string;
  revisedAt?: Date;
  supersedesRevisionId?: string | null;
}): NBAProspectiveSettlementRevision {
  if (input.sourceGameId !== input.snapshot.gameId) throw new Error('Settlement game does not match the immutable prediction.');
  if (!/^[a-f0-9]{64}$/.test(input.sourceSignature)) throw new Error('Settlement source signature must be a SHA-256 digest.');
  const revisionId = createHash('sha256').update([input.snapshot.predictionId, input.actual, input.sourceGameId, input.sourceSignature,
    NBA_PROSPECTIVE_LEDGER_GRADING_VERSION].join('|')).digest('hex');
  return { revisionId, predictionId: input.snapshot.predictionId, revisedAt: (input.revisedAt ?? new Date()).toISOString(),
    grade: gradeNBAActual(input.actual, input.snapshot.line, input.snapshot.direction), actual: input.actual,
    source: 'ESPN_BOXSCORE', sourceGameId: input.sourceGameId, gradingVersion: NBA_PROSPECTIVE_LEDGER_GRADING_VERSION,
    sourceSignature: input.sourceSignature, reason: null, supersedesRevisionId: input.supersedesRevisionId ?? null };
}