import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { evaluateLocalHistoricalFile } from './historicalValidationFiles.ts';
import type { HistoricalEvaluationInput } from './historicalValidation.ts';

type RecordValue = Record<string, unknown>;
type ReviewRow = { pointer: string; kind: string; reasons: string[]; retained: unknown };
type Artifact = { path: string; sha256: string | null; kind: string; counts: Record<string, number>; reasons: string[]; rows: ReviewRow[] };
const object = (value: unknown): value is RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value);
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function localPath(root: string, path: string) {
  if (isAbsolute(path)) throw new Error('SOURCE_OUTSIDE_ROOT');
  const resolved = realpathSync(resolve(root, path));
  const local = relative(root, resolved);
  if (local === '..' || local.startsWith('../') || isAbsolute(local)) throw new Error('SOURCE_OUTSIDE_ROOT');
  return resolved;
}

export function discoverHistoricalArtifacts(root: string, directories: string[]) {
  root = realpathSync(root);
  const files: string[] = [];
  const unavailable: { path: string; reason: string }[] = [];
  function visit(path: string) {
    try {
      for (const entry of readdirSync(localPath(root, path), { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
        const child = `${path}/${entry.name}`;
        if (entry.isSymbolicLink()) unavailable.push({ path: child, reason: 'SYMLINK_NOT_SCANNED' });
        else if (entry.isDirectory()) visit(child);
        else if (entry.isFile() && entry.name.endsWith('.json')) files.push(child);
      }
    } catch (error) {
      unavailable.push({ path, reason: error instanceof Error && error.message === 'SOURCE_OUTSIDE_ROOT' ? error.message : 'DIRECTORY_NOT_READABLE' });
    }
  }
  for (const directory of directories) visit(directory);
  return { files: [...new Set(files)].sort(), unavailable };
}

function includesRecord(value: unknown, expected: RecordValue): boolean {
  if (Array.isArray(value)) return value.some(item => includesRecord(item, expected));
  if (!object(value)) return false;
  if (Object.entries(expected).every(([key, field]) => JSON.stringify(value[key]) === JSON.stringify(field))) return true;
  return Object.values(value).some(item => includesRecord(item, expected));
}

function retainedEvidenceMatches(root: string, row: RecordValue, fields: string[]) {
  try {
    if (!object(row.source) || typeof row.source.path !== 'string') return false;
    const source = JSON.parse(readFileSync(localPath(root, row.source.path), 'utf8'));
    const expected = Object.fromEntries(fields.map(field => [field, row[field]]));
    return includesRecord(source, expected);
  } catch {
    return false;
  }
}

export function auditHistoricalArtifacts(rootDirectory: string, paths: string[]) {
  const root = realpathSync(rootDirectory);
  const artifacts: Artifact[] = [];
  const eligible: HistoricalEvaluationInput[] = [];
  for (const path of [...new Set(paths)].sort()) {
    const artifact: Artifact = { path, sha256: null, kind: 'unrecognized', counts: {}, reasons: [], rows: [] };
    artifacts.push(artifact);
    let data: unknown;
    try {
      const bytes = readFileSync(localPath(root, path));
      artifact.sha256 = hash(bytes);
      data = JSON.parse(bytes.toString('utf8'));
    } catch (error) {
      artifact.reasons.push(error instanceof Error && error.message === 'SOURCE_OUTSIDE_ROOT' ? error.message : 'UNREADABLE_OR_INVALID_JSON');
      continue;
    }
    if (object(data) && 'registration' in data && Array.isArray(data.contracts)
      && Array.isArray(data.predictions) && Array.isArray(data.outcomes)) {
      artifact.kind = 'explicit_evaluation_bundle';
      artifact.counts = { contracts: data.contracts.length, predictions: data.predictions.length, outcomes: data.outcomes.length };
      const evaluation = evaluateLocalHistoricalFile(path, root);
      artifact.reasons.push(...evaluation.failures.map(failure => failure.code));
      if (!object(data.registration) || !retainedEvidenceMatches(root,
        { ...data.registration, source: data.registration?.policySource },
        ['modelVersion', 'trainingCutoff', 'frozenAt', 'holdoutStart', 'holdoutEnd',
          'minimumEv', 'minimumBets', 'minimumGames', 'maximumEce', 'maximumBrierDisadvantage'])) {
        artifact.reasons.push('REGISTRATION_NOT_BOUND_TO_RETAINED_RECORD');
      }
      for (const [index, contract] of data.contracts.entries()) {
        const reasons: string[] = [];
        if (!object(contract) || !retainedEvidenceMatches(root, contract,
          ['id', 'gameId', 'playerId', 'market', 'period', 'includesOvertime', 'settlementRule',
            'book', 'line', 'overAmerican', 'underAmerican', 'tipoff', 'requestedAt', 'snapshotAt', 'updatedAt'])) {
          reasons.push('CONTRACT_NOT_BOUND_TO_RETAINED_RECORD');
        }
        if (object(contract) && (!retainedEvidenceMatches(root, { ...contract, source: contract.identitySource }, ['gameId', 'playerId'])
          || !retainedEvidenceMatches(root, { ...contract, source: contract.rulesSource }, ['book', 'period', 'includesOvertime', 'settlementRule']))) {
          reasons.push('IDENTITY_OR_RULES_NOT_BOUND_TO_RETAINED_RECORD');
        }
        if (reasons.length) artifact.rows.push({ pointer: `/contracts/${index}`, kind: 'contract', reasons, retained: contract });
      }
      for (const [index, prediction] of data.predictions.entries()) {
        if (!object(prediction) || !retainedEvidenceMatches(root, prediction,
          ['contractId', 'modelVersion', 'generatedAt', 'over', 'under', 'push', 'observations'])) {
          artifact.reasons.push('PREDICTION_NOT_BOUND_TO_RETAINED_RECORD');
          artifact.rows.push({ pointer: `/predictions/${index}`, kind: 'prediction',
            reasons: ['PREDICTION_NOT_BOUND_TO_RETAINED_RECORD'], retained: prediction });
        }
        if (object(prediction) && array(prediction.observations).some(observation => !object(observation)
          || !retainedEvidenceMatches(root, observation, ['gameId', 'availableAt']))) {
          artifact.rows.push({ pointer: `/predictions/${index}/observations`, kind: 'feature_availability',
            reasons: ['FEATURE_AVAILABILITY_NOT_BOUND_TO_RETAINED_RECORD'], retained: prediction.observations });
        }
      }
      for (const [index, outcome] of data.outcomes.entries()) {
        if (!object(outcome) || !retainedEvidenceMatches(root, outcome,
          ['gameId', 'playerId', 'market', 'period', 'includesOvertime', 'settlementRule', 'tipoff', 'settledAt', 'status', 'value'])) {
          artifact.reasons.push('OUTCOME_NOT_BOUND_TO_RETAINED_RECORD');
          artifact.rows.push({ pointer: `/outcomes/${index}`, kind: 'outcome',
            reasons: ['OUTCOME_NOT_BOUND_TO_RETAINED_RECORD'], retained: outcome });
        }
      }
      if (!artifact.reasons.length && !artifact.rows.length) {
        if (eligible.some(input => isDeepStrictEqual(input, data))) artifact.reasons.push('IDENTICAL_BUNDLE_ALREADY_INCLUDED');
        else eligible.push(data as HistoricalEvaluationInput);
      }
    } else if (object(data) && object(data.data) && Array.isArray(data.data.bookmakers)) {
      artifact.kind = typeof data.timestamp === 'string' ? 'historical_price_snapshot' : 'saved_live_price_receipt';
      const event = data.data;
      artifact.counts = { events: 1, books: array(event.bookmakers).length, quotes: 0, pairedQuotes: 0 };
      for (const [bookIndex, book] of array(event.bookmakers).entries()) {
        if (!object(book)) continue;
        for (const [marketIndex, market] of array(book.markets).entries()) {
          if (!object(market)) continue;
          const pairs = new Map<string, RecordValue[]>();
          for (const quote of array(market.outcomes)) {
            if (!object(quote)) continue;
            artifact.counts.quotes += 1;
            const key = JSON.stringify([quote.description, quote.point]);
            pairs.set(key, [...(pairs.get(key) ?? []), quote]);
          }
          for (const quotes of pairs.values()) {
            const paired = quotes.filter(quote => quote.name === 'Over').length === 1
              && quotes.filter(quote => quote.name === 'Under').length === 1;
            if (paired) artifact.counts.pairedQuotes += 1;
            const quoteReasons: string[] = [];
            const timestamp = (value: unknown) => typeof value === 'string'
              && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
            const snapshot = timestamp(data.timestamp);
            const tipoff = timestamp(event.commence_time);
            const updated = timestamp(market.last_update);
            if (!Number.isFinite(snapshot)) quoteReasons.push('SNAPSHOT_TIMESTAMP_MISSING_OR_INVALID');
            if (!Number.isFinite(tipoff)) quoteReasons.push('TARGET_TIPOFF_MISSING_OR_INVALID');
            if (!Number.isFinite(updated)) quoteReasons.push('MARKET_UPDATE_TIMESTAMP_MISSING_OR_INVALID');
            if (snapshot >= tipoff) quoteReasons.push('SNAPSHOT_NOT_PREGAME');
            if (updated > snapshot) quoteReasons.push('MARKET_UPDATED_AFTER_SNAPSHOT');
            if (!['player_points', 'player_rebounds', 'player_assists'].includes(String(market.key))) quoteReasons.push('UNSUPPORTED_EVALUATOR_MARKET');
            if (quotes.some(quote => typeof quote.point !== 'number' || quote.point < 0 || !Number.isInteger(quote.point * 2)
              || typeof quote.price !== 'number' || !Number.isFinite(quote.price) || (quote.price > -100 && quote.price < 100))) {
              quoteReasons.push('INVALID_PRICE_OR_LINE');
            }
            artifact.rows.push({ pointer: `/data/bookmakers/${bookIndex}/markets/${marketIndex}`, kind: 'price_pair',
              reasons: [...quoteReasons, ...(!paired ? ['MISSING_OR_AMBIGUOUS_TWO_SIDED_QUOTE'] : []),
                'EXACT_IDENTITY_PROVENANCE_MISSING', 'SETTLEMENT_RULE_PROVENANCE_MISSING',
                'ORIGINAL_REQUEST_RECEIPT_MISSING', 'PREGAME_PREDICTION_PROVENANCE_MISSING',
                'EXACT_SETTLED_OUTCOME_MISSING', 'FROZEN_REGISTRATION_MISSING'],
              retained: { eventId: event.id, tipoff: event.commence_time, snapshotAt: data.timestamp,
                updatedAt: market.last_update, book: book.key, market: market.key, quotes } });
          }
        }
      }
    } else {
      const candidates = Array.isArray(data) ? data : object(data) ? array(data.candidates) : [];
      if (candidates.length && candidates.some(row => object(row) && ('pOver' in row || 'overProbability' in row))) {
        artifact.kind = 'retrospective_candidate_cache';
        artifact.counts.candidates = candidates.length;
        for (const [index, candidate] of candidates.entries()) {
          artifact.rows.push({ pointer: Array.isArray(data) ? `/${index}` : `/candidates/${index}`, kind: 'candidate',
            reasons: ['PREGAME_PREDICTION_PROVENANCE_MISSING', 'EXACT_CONTRACT_PROVENANCE_MISSING',
              'FEATURE_AVAILABILITY_PROVENANCE_MISSING', 'EXACT_SETTLED_OUTCOME_MISSING', 'FROZEN_REGISTRATION_MISSING'], retained: candidate });
        }
      } else if (Array.isArray(data) && data.length && data.every(row => object(row) && 'gameId' in row && 'date' in row && 'minutes' in row)) {
        artifact.kind = 'espn_derived_gamelog';
        artifact.counts.games = data.length;
        artifact.reasons.push('GAMELOG_NOT_EXACT_SETTLEMENT_OR_FEATURE_AVAILABILITY_RECEIPT');
      } else if (object(data) && Array.isArray(data.requests) && 'creditsSpent' in data) {
        artifact.kind = 'historical_request_ledger';
        artifact.counts.requests = data.requests.length;
        artifact.reasons.push('REQUESTED_SNAPSHOT_DATE_NOT_ORIGINAL_PREGAME_PREDICTION_RECEIPT');
      } else if (object(data) && (Array.isArray(data.candidates) || (object(data.session) && Array.isArray(data.session.candidates))
        || 'nbaPresentation' in data)) {
        artifact.kind = 'saved_research_artifact';
        artifact.counts.candidates = array(data.candidates ?? (object(data.session) ? data.session.candidates : undefined)).length;
        artifact.reasons.push('RESEARCH_ARTIFACT_NOT_EXACT_EVALUATOR_BUNDLE', 'EXACT_SETTLED_OUTCOME_MISSING', 'FROZEN_REGISTRATION_MISSING');
      } else if (object(data) && object(data.metrics)) {
        artifact.kind = 'aggregate_prediction_or_price_report';
        artifact.reasons.push('AGGREGATES_ARE_NOT_ROW_LEVEL_EVIDENCE');
        artifact.counts = Object.fromEntries(Object.entries(data.metrics).filter((entry): entry is [string, number] => typeof entry[1] === 'number'));
      } else if (object(data) && Array.isArray(data.seasonTypes) && object(data.events)) {
        artifact.kind = 'espn_gamelog';
        artifact.counts.events = Object.keys(data.events).length;
        artifact.reasons.push('GAMELOG_NOT_EXACT_SETTLEMENT_OR_FEATURE_AVAILABILITY_RECEIPT');
      } else {
        artifact.reasons.push('UNSUPPORTED_ARTIFACT_SCHEMA');
      }
    }
    artifact.reasons = [...new Set([...artifact.reasons, ...artifact.rows.flatMap(row => row.reasons)])].sort();
  }
  const registrations = new Set(eligible.map(input => JSON.stringify(input.registration)));
  const mergeable = registrations.size === 1;
  const normalized = {
    registration: mergeable ? eligible[0].registration : null,
    contracts: mergeable ? eligible.flatMap(input => input.contracts) : [],
    predictions: mergeable ? eligible.flatMap(input => input.predictions) : [],
    outcomes: mergeable ? [...new Map(eligible.flatMap(input => input.outcomes).map(outcome => [JSON.stringify(outcome), outcome])).values()] : [],
  };
  const reasonCounts: Record<string, number> = {};
  const rowReasonCounts: Record<string, number> = {};
  for (const artifact of artifacts) {
    for (const reason of artifact.reasons) reasonCounts[reason] = (reasonCounts[reason] ?? 0) + 1;
    for (const row of artifact.rows) for (const reason of row.reasons) rowReasonCounts[reason] = (rowReasonCounts[reason] ?? 0) + 1;
  }
  return { schemaVersion: 1, offline: true, publishable: false, independentReviewRequired: true,
    limitations: ['Hashes verify retained bytes, not historical authenticity. Semantic mappings and untouched holdout require independent review.',
      'No timestamps, identities, settlement rules, outcomes, or predictions are inferred or regenerated.',
      'Reason counts count affected files; row reasons and source JSON pointers are preserved separately.'],
    summary: { files: artifacts.length, eligibleBundles: mergeable ? eligible.length : 0,
      eligibleContracts: normalized.contracts.length, reviewRows: artifacts.reduce((sum, artifact) => sum + artifact.rows.length, 0),
      evidenceCounts: {
        historicalSnapshots: artifacts.filter(artifact => artifact.kind === 'historical_price_snapshot').length,
        historicalQuoteSides: artifacts.filter(artifact => artifact.kind === 'historical_price_snapshot').reduce((sum, artifact) => sum + artifact.counts.quotes, 0),
        historicalPairedQuotes: artifacts.filter(artifact => artifact.kind === 'historical_price_snapshot').reduce((sum, artifact) => sum + artifact.counts.pairedQuotes, 0),
        retrospectiveCandidates: artifacts.filter(artifact => artifact.kind === 'retrospective_candidate_cache').reduce((sum, artifact) => sum + artifact.counts.candidates, 0),
        derivedGamelogRows: artifacts.filter(artifact => artifact.kind === 'espn_derived_gamelog').reduce((sum, artifact) => sum + artifact.counts.games, 0),
      },
      kinds: Object.fromEntries([...new Set(artifacts.map(artifact => artifact.kind))].map(kind => [kind, artifacts.filter(artifact => artifact.kind === kind).length])),
      reasonCounts, rowReasonCounts, mergeBlockers: registrations.size > 1 ? ['INCOMPATIBLE_REGISTRATIONS'] : [] },
    artifacts, normalized };
}