import { createHash } from 'node:crypto';
import proposal from '../../../reports/nba-v1/acceptance-criteria-proposal-2026-11-02.json';
import { nbaExpectedValuePercent, noVigMarketProbability } from './pricing';

export const V1_ACCEPTANCE_POLICY_HASH = hash(proposal);
export const V1_ACCEPTANCE_POLICY_PATH = 'reports/nba-v1/acceptance-criteria-proposal-2026-11-02.json';
const markets = proposal.scope.markets as V1AcceptanceMarket[];
export type V1AcceptanceMarket = 'points' | 'rebounds' | 'assists';
export type V1AcceptanceGrade = 'WIN' | 'LOSS' | 'PUSH' | 'VOID' | 'PENDING' | 'UNGRADABLE';

export interface V1AdmissionEvidence {
  auditId: string;
  auditHash: string;
  receiptManifestHash: string;
  predictionHash: string;
  settlementHash: string | null;
  auditedAt: string;
  recordedAt: string;
  decisionAt: string;
  sourceKnownAt: string;
  quoteUpdatedAt: string;
  quoteObservedAt: string;
  quoteKnownAt: string;
  historyDistinctGames: number;
  historyMinimumMinutes: number;
  currentSeasonSamePhase: boolean;
  availabilityVerified: boolean;
  identityVerified: boolean;
  priceVerified: boolean;
  settlementVerified: boolean;
  leakageViolations: number;
  unresolvedConflicts: number;
  backdated: boolean;
}

export interface V1AcceptanceRow {
  admission: 'ADMITTED_FOR_EVALUATION';
  origin: 'FORWARD_SETTLED';
  modelVersion: 'NBA_MODEL_V1';
  rowHash: string;
  policyHash: string;
  modelHash: string;
  calibratorHash: string;
  selectionPolicyHash: string;
  gameId: string;
  playerId: string;
  market: V1AcceptanceMarket;
  line: number;
  direction: 'over' | 'under';
  sportsbook: string;
  slateId: string;
  phase: 'REGULAR';
  period: 'FULL_GAME';
  includesOT: boolean;
  settlementRulesHash: string;
  predictedAt: string;
  tipoff: string;
  settledAt: string | null;
  probability: number;
  marketProbability: number;
  outcomes: { over: number; under: number; push: number };
  evPercent: number;
  americanOdds: number;
  oppositeAmericanOdds: number;
  grade: V1AcceptanceGrade;
  evidence: V1AdmissionEvidence;
}

export interface V1AcceptanceCoverage {
  manifestHash: string;
  scheduledGames: number;
  scheduledContracts: number;
  acquiredContracts: number;
  scoredContracts: number;
  excludedCandidates: number;
  missingSources: number;
  failedAcquisitions: number;
  quarantinedRecords: number;
}

export interface V1AcceptanceInput {
  rows: readonly V1AcceptanceRow[];
  datasetKind: 'FORWARD_SETTLED' | 'SYNTHETIC_FIXTURE';
  modelHash: string;
  calibratorHash: string;
  selectionPolicyHash: string;
  coverage: V1AcceptanceCoverage;
  seed?: number;
  verifyAdmission: (row: Readonly<V1AcceptanceRow>) => boolean;
}

export interface V1AcceptanceGate {
  id: string;
  status: 'MET' | 'NOT_MET' | 'INSUFFICIENT_DATA';
  value: number | null;
  operator: '>=' | '<=' | '>' | '=';
  threshold: number;
}

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function v1AcceptanceRowHash(row: Omit<V1AcceptanceRow, 'rowHash'>): string {
  return hash(row);
}

function calibrationKey(row: V1AcceptanceRow): string {
  return JSON.stringify([row.gameId, row.playerId, row.market, row.line]);
}

function wagerKey(row: V1AcceptanceRow): string {
  return JSON.stringify([row.gameId, row.playerId, row.market]);
}

export function v1AcceptanceSelectionHash(row: V1AcceptanceRow): string {
  return hash([calibrationKey(row), row.direction, row.sportsbook, row.predictedAt,
    row.evidence.predictionHash, row.policyHash, row.selectionPolicyHash]);
}

function comparePregame(first: V1AcceptanceRow, second: V1AcceptanceRow): number {
  return second.evPercent - first.evPercent || compareText(v1AcceptanceSelectionHash(first), v1AcceptanceSelectionHash(second));
}

function compareText(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}

function time(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value ? parsed : NaN;
}

function easternSlate(tipoff: string): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(tipoff));
  const part = (type: string) => parts.find(item => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const isHash = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isText = (value: unknown) => typeof value === 'string' && value.trim() === value && value.length > 0;
const count = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const interior = (value: number) => Number.isFinite(value) && value > 0 && value < 1;
const close = (first: number, second: number) => Number.isFinite(first) && Number.isFinite(second) && Math.abs(first - second) <= 1e-10;
const resolved = (row: V1AcceptanceRow) => ['WIN', 'LOSS', 'PUSH', 'VOID'].includes(row.grade);
const binary = (row: V1AcceptanceRow) => row.grade === 'WIN' || row.grade === 'LOSS';
const action = (row: V1AcceptanceRow) => binary(row) || row.grade === 'PUSH';
const profit = (row: V1AcceptanceRow) => row.grade === 'WIN' ? (row.americanOdds > 0 ? row.americanOdds / 100 : 100 / -row.americanOdds)
  : row.grade === 'LOSS' ? -1 : 0;
const mean = (values: number[]) => values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;

function rowIssues(row: V1AcceptanceRow, input: V1AcceptanceInput): string[] {
  const issues: string[] = [];
  const require = (condition: unknown, reason: string) => { if (!condition) issues.push(reason); };
  try {
    const evidence = row.evidence;
    require(row.admission === 'ADMITTED_FOR_EVALUATION' && row.origin === 'FORWARD_SETTLED'
      && row.modelVersion === proposal.modelVersion, 'NOT_ADMITTED');
    require([row.rowHash, row.policyHash, row.modelHash, row.calibratorHash, row.selectionPolicyHash,
      row.settlementRulesHash, evidence.auditHash, evidence.receiptManifestHash, evidence.predictionHash].every(isHash), 'INVALID_HASH');
    const { rowHash, ...payload } = row;
    require(rowHash === v1AcceptanceRowHash(payload), 'ROW_HASH_MISMATCH');
    require(row.policyHash === V1_ACCEPTANCE_POLICY_HASH && row.modelHash === input.modelHash
      && row.calibratorHash === input.calibratorHash && row.selectionPolicyHash === input.selectionPolicyHash, 'HASH_SCOPE_MISMATCH');
    require([row.gameId, row.playerId, row.sportsbook, row.slateId, evidence.auditId].every(isText), 'INVALID_IDENTITY');
    require(markets.includes(row.market) && row.phase === proposal.scope.phase && row.period === proposal.scope.period
      && typeof row.includesOT === 'boolean' && ['over', 'under'].includes(row.direction)
      && Number.isFinite(row.line) && row.line >= 0 && Number.isInteger(row.line * 2), 'INVALID_CONTRACT');
    const prediction = time(row.predictedAt);
    const tipoff = time(row.tipoff);
    const decision = time(evidence.decisionAt);
    require(Number.isFinite(prediction) && Number.isFinite(tipoff) && Number.isFinite(decision), 'INVALID_TIME');
    require(prediction < tipoff && prediction === time(evidence.recordedAt) && !evidence.backdated, 'POST_TIPOFF_OR_BACKDATED');
    require(prediction <= decision && decision <= tipoff - proposal.registration.captureCutoffProposalMinutesBeforeTipoff * 60_000,
      'PROPOSED_CAPTURE_CUTOFF');
    require(time(evidence.sourceKnownAt) <= prediction && time(evidence.quoteUpdatedAt) <= time(evidence.quoteObservedAt)
      && time(evidence.quoteObservedAt) <= time(evidence.quoteKnownAt) && time(evidence.quoteKnownAt) <= prediction
      && decision - time(evidence.quoteUpdatedAt) <= proposal.scope.quoteMaxAgeMilliseconds, 'SOURCE_OR_QUOTE_TIME');
    require(Number.isFinite(tipoff) && row.slateId === easternSlate(row.tipoff), 'NOT_EASTERN_SLATE');
    require(count(evidence.historyDistinctGames) && evidence.historyDistinctGames >= proposal.scope.eightGameMinimum
      && Number.isFinite(evidence.historyMinimumMinutes) && evidence.historyMinimumMinutes >= proposal.scope.minimumHistoryMinutes
      && evidence.currentSeasonSamePhase === true && evidence.availabilityVerified === true, 'HISTORY_OR_AVAILABILITY');
    require(evidence.identityVerified === true && evidence.priceVerified === true && evidence.unresolvedConflicts === 0, 'UNRESOLVED_CONFLICT');
    require(evidence.leakageViolations === 0, 'LEAKAGE');
    require(evidence.backdated === false, 'POST_TIPOFF_OR_BACKDATED');
    require(Number.isSafeInteger(row.americanOdds) && Math.abs(row.americanOdds) >= 100
      && Number.isSafeInteger(row.oppositeAmericanOdds) && Math.abs(row.oppositeAmericanOdds) >= 100, 'INVALID_PRICE');
    const outcomes = row.outcomes;
    require(Object.keys(outcomes).sort().join(',') === 'over,push,under'
      && Object.values(outcomes).every(value => Number.isFinite(value) && value >= 0 && value <= 1)
      && close(outcomes.over + outcomes.under + outcomes.push, 1)
      && (Number.isInteger(row.line) || outcomes.push === 0), 'INVALID_OUTCOMES');
    require(interior(row.probability) && interior(row.marketProbability)
      && close(row.probability, outcomes[row.direction] / (outcomes.over + outcomes.under)), 'INVALID_CONDITIONAL_PROBABILITY');
    require(close(row.marketProbability, noVigMarketProbability(row.americanOdds, row.oppositeAmericanOdds) ?? NaN), 'NOT_SAME_BOOK_NO_VIG');
    require(close(row.evPercent, nbaExpectedValuePercent(row) ?? NaN), 'EV_MISMATCH');
    require(['WIN', 'LOSS', 'PUSH', 'VOID', 'PENDING', 'UNGRADABLE'].includes(row.grade), 'INVALID_GRADE');
    require(row.grade !== 'PUSH' || Number.isInteger(row.line), 'IMPOSSIBLE_PUSH');
    require(Number.isFinite(time(evidence.auditedAt)) && time(evidence.auditedAt) >= prediction, 'INVALID_AUDIT_TIME');
    if (resolved(row)) {
      require(isHash(evidence.settlementHash) && evidence.settlementVerified === true
        && time(row.settledAt) > tipoff && time(evidence.auditedAt) >= time(row.settledAt), 'INVALID_SETTLEMENT_EVIDENCE');
    } else {
      require(row.settledAt === null && evidence.settlementHash === null && evidence.settlementVerified === false, 'AMBIGUOUS_MISSING_OUTCOME');
    }
    require(typeof input.verifyAdmission === 'function' && input.verifyAdmission(row) === true, 'EXTERNAL_ADMISSION_NOT_VERIFIED');
  } catch {
    issues.push('MALFORMED_OR_UNVERIFIABLE_ROW');
  }
  return [...new Set(issues)];
}

interface Summary {
  size: number;
  brier: number;
  marketBrier: number;
  logLoss: number;
  marketLogLoss: number;
  bins: { count: number; probabilities: number; wins: number }[];
  stake: number;
  profit: number;
}

function emptySummary(): Summary {
  return { size: 0, brier: 0, marketBrier: 0, logLoss: 0, marketLogLoss: 0,
    bins: Array.from({ length: 10 }, () => ({ count: 0, probabilities: 0, wins: 0 })), stake: 0, profit: 0 };
}

function addPrediction(summary: Summary, row: V1AcceptanceRow) {
  const outcome = Number(row.grade === 'WIN');
  summary.size++;
  summary.brier += (row.probability - outcome) ** 2;
  summary.marketBrier += (row.marketProbability - outcome) ** 2;
  summary.logLoss -= outcome ? Math.log(row.probability) : Math.log1p(-row.probability);
  summary.marketLogLoss -= outcome ? Math.log(row.marketProbability) : Math.log1p(-row.marketProbability);
  const bin = summary.bins[Math.min(9, Math.floor(row.probability * 10))];
  bin.count++;
  bin.probabilities += row.probability;
  bin.wins += outcome;
}

function metrics(summary: Summary) {
  const size = summary.size;
  return {
    ece: size ? summary.bins.reduce((total, bin) => total + Math.abs(bin.probabilities - bin.wins), 0) / size : null,
    brier: size ? summary.brier / size : null,
    marketBrier: size ? summary.marketBrier / size : null,
    brierDifference: size ? (summary.brier - summary.marketBrier) / size : null,
    logLoss: size ? summary.logLoss / size : null,
    marketLogLoss: size ? summary.marketLogLoss / size : null,
    logLossDifference: size ? (summary.logLoss - summary.marketLogLoss) / size : null,
    roi: summary.stake ? summary.profit / summary.stake : null,
  };
}

function randomGenerator(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296;
  };
}

function percentile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  return sorted[lower] + (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower);
}

function interval(values: (number | null)[], clusterCount: number): [number, number] | null {
  if (clusterCount < 2 || values.some(value => value === null)) return null;
  const sorted = (values as number[]).slice().sort((first, second) => first - second);
  return [percentile(sorted, 0.025), percentile(sorted, 0.975)];
}

function bootstrap(clusters: Summary[], seed: number) {
  const random = randomGenerator(seed);
  const distributions: Record<'roi' | 'ece' | 'brierDifference' | 'logLossDifference', (number | null)[]> = {
    roi: [], ece: [], brierDifference: [], logLossDifference: [],
  };
  for (let iteration = 0; iteration < proposal.proposedValueGates.bootstrapResamples; iteration++) {
    const total = emptySummary();
    for (let draw = 0; draw < clusters.length; draw++) {
      const cluster = clusters[Math.floor(random() * clusters.length)];
      total.size += cluster.size;
      total.brier += cluster.brier;
      total.marketBrier += cluster.marketBrier;
      total.logLoss += cluster.logLoss;
      total.marketLogLoss += cluster.marketLogLoss;
      total.stake += cluster.stake;
      total.profit += cluster.profit;
      for (let index = 0; index < 10; index++) {
        total.bins[index].count += cluster.bins[index].count;
        total.bins[index].probabilities += cluster.bins[index].probabilities;
        total.bins[index].wins += cluster.bins[index].wins;
      }
    }
    const result = metrics(total);
    for (const key of Object.keys(distributions) as (keyof typeof distributions)[]) distributions[key].push(result[key]);
  }
  return { seed, resamples: proposal.proposedValueGates.bootstrapResamples, unit: 'GAME_CLUSTER' as const,
    method: 'PERCENTILE_2.5_97.5_LINEAR_INTERPOLATION' as const, clusterCount: clusters.length,
    roi95: interval(distributions.roi, clusters.length), ece95: interval(distributions.ece, clusters.length),
    brierDifference95: interval(distributions.brierDifference, clusters.length),
    logLossDifference95: interval(distributions.logLossDifference, clusters.length), distributions };
}

function roi(rows: V1AcceptanceRow[]): number | null {
  return mean(rows.filter(action).map(profit));
}

function gradeCounts(rows: V1AcceptanceRow[]) {
  return Object.fromEntries(['WIN', 'LOSS', 'PUSH', 'VOID', 'PENDING', 'UNGRADABLE']
    .map(grade => [grade, rows.filter(row => row.grade === grade).length])) as Record<V1AcceptanceGrade, number>;
}

const policyBlockers = [
  'NUMERIC_GATES_REQUIRE_INDEPENDENT_POWER_JUSTIFICATION_AND_SIGNATURE',
  'UNDECLARED_MINIMUM_BIN_SUPPORT_AND_ADMISSIBLE_PROBABILITY_RANGES',
  'UNDECLARED_COVERAGE_AND_MISSINGNESS_TOLERANCES',
  'UNSIGNED_REVIEWER_POLICY_MODEL_CALIBRATOR_DEPENDENCIES_AND_SELECTION',
  'UNREGISTERED_UNTOUCHED_FUTURE_WINDOW_AND_TERMINAL_ANALYSIS_RULE',
  'UNAPPROVED_SOURCE_IDENTITY_AVAILABILITY_SETTLEMENT_AND_ADMISSION_POLICY',
  'GAME_CLUSTERING_DOES_NOT_RESOLVE_REPEATED_PLAYER_DEPENDENCE_OR_EFFECTIVE_SAMPLE_SIZE',
  'LOG_LOSS_REPORTED_WITHOUT_AN_APPROVED_ADDITIONAL_NUMERIC_GATE',
  'SEPARATE_EXPLICIT_PUBLICATION_AUTHORIZATION_REQUIRED',
] as const;

export function evaluateV1Acceptance(input: V1AcceptanceInput) {
  const seed = input.seed ?? 20261102;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Seed must be uint32');
  const rejected: { index: number; rowHash: string | null; reasons: string[] }[] = [];
  const hashes = new Map<string, number>();
  for (const row of input.rows) if (row && typeof row.rowHash === 'string') hashes.set(row.rowHash, (hashes.get(row.rowHash) ?? 0) + 1);
  const checked = input.rows.map(row => rowIssues(row, input));
  const contracts = new Map<string, number[]>();
  const games = new Map<string, Set<string>>();
  const settlements = new Map<string, Set<string>>();
  input.rows.forEach((row, index) => {
    if (row && (hashes.get(row.rowHash) ?? 0) > 1) checked[index].push('DUPLICATE_ROW_HASH');
    if (checked[index].length) return;
    const key = JSON.stringify([calibrationKey(row), row.direction, row.sportsbook]);
    contracts.set(key, [...(contracts.get(key) ?? []), index]);
    const metadata = games.get(row.gameId) ?? new Set<string>();
    metadata.add(JSON.stringify([row.tipoff, row.slateId, row.evidence.decisionAt]));
    games.set(row.gameId, metadata);
    if (action(row)) {
      const key = JSON.stringify([calibrationKey(row), row.includesOT, row.settlementRulesHash]);
      const outcomes = settlements.get(key) ?? new Set<string>();
      outcomes.add(row.grade === 'PUSH' ? 'PUSH' : row.grade === 'WIN' ? row.direction : row.direction === 'over' ? 'under' : 'over');
      settlements.set(key, outcomes);
    }
  });
  for (const indexes of contracts.values()) if (indexes.length > 1) for (const index of indexes) checked[index].push('AMBIGUOUS_REPEATED_CONTRACT');
  input.rows.forEach((row, index) => {
    if (checked[index].length) return;
    if ((games.get(row.gameId)?.size ?? 0) > 1) checked[index].push('CONFLICTING_GAME_OR_DECISION');
    const key = JSON.stringify([calibrationKey(row), row.includesOT, row.settlementRulesHash]);
    if ((settlements.get(key)?.size ?? 0) > 1) checked[index].push('CONFLICTING_CALIBRATION_SETTLEMENT');
  });
  const quarantinedWagers = new Set<string>();
  input.rows.forEach((row, index) => {
    if (checked[index].length && row && isText(row.gameId) && isText(row.playerId) && markets.includes(row.market)) quarantinedWagers.add(wagerKey(row));
  });
  const admitted: V1AcceptanceRow[] = [];
  input.rows.forEach((row, index) => {
    if (!checked[index].length && quarantinedWagers.has(wagerKey(row))) checked[index].push('QUARANTINED_WAGER_GROUP');
    if (checked[index].length) rejected.push({ index, rowHash: row?.rowHash ?? null, reasons: checked[index] });
    else admitted.push(row);
  });
  admitted.sort(comparePregame);
  const calibration = new Map<string, V1AcceptanceRow>();
  const wagers = new Map<string, V1AcceptanceRow>();
  for (const row of admitted) {
    if (!calibration.has(calibrationKey(row))) calibration.set(calibrationKey(row), row);
    if (row.evPercent >= proposal.proposedValueGates.minimumPredictedNetEvPercentForSelection && !wagers.has(wagerKey(row))) wagers.set(wagerKey(row), row);
  }
  const calibrationRows = [...calibration.values()];
  const predictions = calibrationRows.filter(binary);
  const selected = [...wagers.values()];
  const selectedAction = selected.filter(action);
  const settledPredictions = predictions.length;
  const summary = emptySummary();
  const clusterMap = new Map<string, Summary>();
  for (const row of admitted) if (!clusterMap.has(row.gameId)) clusterMap.set(row.gameId, emptySummary());
  for (const row of predictions) {
    addPrediction(summary, row);
    addPrediction(clusterMap.get(row.gameId)!, row);
  }
  for (const row of selectedAction) {
    summary.stake++;
    summary.profit += profit(row);
    const cluster = clusterMap.get(row.gameId)!;
    cluster.stake++;
    cluster.profit += profit(row);
  }
  const diagnostics = metrics(summary);
  const uncertainty = bootstrap([...clusterMap].sort(([first], [second]) => compareText(first, second)).map(([, cluster]) => cluster), seed);
  const chronologicalSlates = [...new Set(admitted.map(row => row.slateId))].sort(compareText);
  const split = Math.floor(chronologicalSlates.length / 2);
  const firstSlates = new Set(chronologicalSlates.slice(0, split));
  const firstHalf = selected.filter(row => firstSlates.has(row.slateId));
  const secondHalf = selected.filter(row => !firstSlates.has(row.slateId));
  const players = new Map<string, { bets: number; profit: number }>();
  for (const row of selected) {
    const player = players.get(row.playerId) ?? { bets: 0, profit: 0 };
    player.bets++;
    if (resolved(row)) player.profit += profit(row);
    players.set(row.playerId, player);
  }
  const topPlayers = [...players].sort(([firstId, first], [secondId, second]) => second.profit - first.profit || compareText(firstId, secondId)).slice(0, 10).map(([id]) => id);
  const topSet = new Set(topPlayers);
  const withoutTopPlayers = selectedAction.filter(row => !topSet.has(row.playerId));
  const maximumPlayerShare = selected.length ? Math.max(...[...players.values()].map(player => player.bets / selected.length)) : null;
  const perMarket = markets.map(market => ({ market, predictions: predictions.filter(row => row.market === market).length,
    selected: selected.filter(row => row.market === market).length, actionBets: selectedAction.filter(row => row.market === market).length,
    roi: roi(selected.filter(row => row.market === market)) }));
  const coverage = input.coverage;
  const coverageValid = !!coverage && isHash(coverage.manifestHash)
    && Object.entries(coverage).filter(([key]) => key !== 'manifestHash').every(([, value]) => count(value))
    && ['scheduledGames', 'scheduledContracts', 'acquiredContracts', 'scoredContracts', 'excludedCandidates', 'missingSources', 'failedAcquisitions', 'quarantinedRecords']
      .every(key => count(coverage[key as keyof V1AcceptanceCoverage]))
    && coverage.scoredContracts === input.rows.length && coverage.acquiredContracts >= coverage.scoredContracts
    && coverage.scheduledContracts >= coverage.acquiredContracts && coverage.scheduledGames >= new Set(admitted.map(row => row.gameId)).size;
  const gates: V1AcceptanceGate[] = [];
  const gate = (id: string, value: number | null, operator: V1AcceptanceGate['operator'], threshold: number) => {
    const met = value !== null && Number.isFinite(value) && (operator === '>=' ? value >= threshold : operator === '<=' ? value <= threshold : operator === '>' ? value > threshold : value === threshold);
    gates.push({ id, value, operator, threshold, status: value === null ? 'INSUFFICIENT_DATA' : met ? 'MET' : 'NOT_MET' });
  };
  const minimums = proposal.proposedHoldoutMinimums;
  gate('uniqueCalibrationPredictions', settledPredictions, '>=', minimums.uniqueSettledPlayerMarketGamePredictions);
  gate('distinctGameClusters', new Set(predictions.map(row => row.gameId)).size, '>=', minimums.distinctGameClusters);
  gate('distinctEasternSlates', new Set(predictions.map(row => row.slateId)).size, '>=', minimums.distinctSlates);
  gate('selectedSettledActionBets', selectedAction.length, '>=', minimums.qualifyingSettledActionBets);
  gate('ece', diagnostics.ece, '<=', proposal.proposedProbabilityGates.expectedCalibrationErrorMaximum);
  gate('brierDisadvantage', diagnostics.brierDifference, '<=', proposal.proposedProbabilityGates.brierDisadvantageVersusNoVigMarketMaximum);
  gate('roi95LowerBound', uncertainty.roi95?.[0] ?? null, '>', proposal.proposedValueGates.roi95LowerBoundStrictlyGreaterThan);
  gate('firstChronologicalHalfROI', roi(firstHalf), '>', 0);
  gate('secondChronologicalHalfROI', roi(secondHalf), '>', 0);
  gate('maximumPlayerShare', maximumPlayerShare, '<=', proposal.proposedValueGates.maximumSinglePlayerBetShare);
  gate('roiWithoutTopTenProfitPlayers', roi(withoutTopPlayers), '>', proposal.proposedValueGates.roiAfterRemovingTopTenProfitPlayersStrictlyGreaterThan);
  for (const market of perMarket) {
    gate(`${market.market}.sample`, market.predictions, '>=', minimums.minimumSettledPredictionsPerPublishedMarket);
    gate(`${market.market}.roi`, market.roi, '>', 0);
  }
  const violations = (reason: string) => rejected.filter(row => row.reasons.includes(reason)).length;
  gate('leakageViolations', violations('LEAKAGE'), '=', proposal.integrityAndMissingness.allowedLeakageViolations);
  gate('unresolvedConflicts', rejected.filter(row => row.reasons.some(reason => ['UNRESOLVED_CONFLICT', 'CONFLICTING_GAME_OR_DECISION', 'AMBIGUOUS_REPEATED_CONTRACT', 'CONFLICTING_CALIBRATION_SETTLEMENT'].includes(reason))).length, '=', proposal.integrityAndMissingness.allowedUnresolvedAdmittedIdentityOrPriceOrSettlementConflicts);
  gate('postTipoffOrBackdatedPredictions', violations('POST_TIPOFF_OR_BACKDATED'), '=', proposal.integrityAndMissingness.allowedPostTipoffOrBackdatedPredictions);
  gate('admissionFailures', rejected.length, '=', 0);
  gate('coverageFlowReconciled', Number(coverageValid), '=', 1);
  gate('inputHashScopeValid', Number([input.modelHash, input.calibratorHash, input.selectionPolicyHash].every(isHash)), '=', 1);
  gate('datasetKindValid', Number(['FORWARD_SETTLED', 'SYNTHETIC_FIXTURE'].includes(input.datasetKind)), '=', 1);
  return {
    schemaVersion: 'nba-v1-acceptance-diagnostics/1' as const,
    status: 'BLOCKED_POLICY_REVIEW' as const,
    approved: false as const, publishable: false as const, modelPassed: false as const, approval: 'EXTERNAL_SIGNATURE_REQUIRED' as const,
    formalHoldout: false as const, modelVersion: proposal.modelVersion, datasetKind: input.datasetKind,
    policy: { path: V1_ACCEPTANCE_POLICY_PATH, hash: V1_ACCEPTANCE_POLICY_HASH, hashConvention: 'SHA256_JSON_STRINGIFY_PARSED_PROPOSAL' as const,
      status: proposal.status, approved: false as const, blockers: [...policyBlockers], independentDecisionsStillRequired: proposal.independentDecisionsStillRequired },
    numericDiagnostics: { status: gates.every(item => item.status === 'MET') ? 'PROPOSED_NUMERIC_GATES_MET' as const : 'PROPOSED_NUMERIC_GATES_NOT_MET' as const, gates },
    coverage: { reported: coverage, reconciled: coverageValid, received: input.rows.length, admitted: admitted.length,
      rejected: rejected.length, distinctAdmittedGames: clusterMap.size, distinctAdmittedEasternSlates: new Set(admitted.map(row => row.slateId)).size,
      calibrationRepresentatives: calibrationRows.length, calibrationDeduplicated: admitted.length - calibrationRows.length,
      calibrationBinaryScored: predictions.length, calibrationGrades: gradeCounts(calibrationRows), admittedGrades: gradeCounts(admitted),
      selected: selected.length, selectedSettled: selected.filter(resolved).length, selectedActionBets: selectedAction.length,
      selectedGrades: gradeCounts(selected), missingAdmittedOutcomes: admitted.filter(row => !resolved(row)).length,
      missingSelectedOutcomes: selected.filter(row => !resolved(row)).length,
      gapsRequirePolicyReview: !coverageValid || coverage.missingSources > 0 || coverage.failedAcquisitions > 0 || coverage.quarantinedRecords > 0
        || coverage.scheduledContracts > coverage.acquiredContracts || admitted.some(row => !resolved(row)) || rejected.length > 0 },
    rejected,
    diagnostics: { ...diagnostics, bins: summary.bins.map((bin, index) => ({ lower: index / 10, upper: (index + 1) / 10,
      count: bin.count, meanProbability: bin.count ? bin.probabilities / bin.count : null, winRate: bin.count ? bin.wins / bin.count : null,
      supportStatus: 'BLOCKED_POLICY_REVIEW' as const })), perMarket,
      chronologicalHalves: { convention: 'ALL_ADMITTED_EASTERN_SLATES_FLOOR_FIRST_HALF_NO_OUTCOME_FILTER' as const,
        first: { slates: chronologicalSlates.slice(0, split), selected: firstHalf.length, roi: roi(firstHalf) },
        second: { slates: chronologicalSlates.slice(split), selected: secondHalf.length, roi: roi(secondHalf) } },
      maximumPlayerShare, playerShareDenominator: 'ALL_SELECTED_WAGERS_INCLUDING_MISSING_AND_VOID' as const,
      playerBetShares: [...players].sort(([first], [second]) => compareText(first, second)).map(([playerId, player]) => ({ playerId, ...player, share: player.bets / selected.length })),
      topTenProfitPlayerIds: topPlayers, actionBetsWithoutTopTen: withoutTopPlayers.length, roiWithoutTopTenProfitPlayers: roi(withoutTopPlayers) },
    uncertainty,
    calibrationRowHashes: calibrationRows.map(row => row.rowHash),
    selectedRowHashes: selected.map(row => row.rowHash),
    returns: selected.map(row => ({ rowHash: row.rowHash, gameId: row.gameId, playerId: row.playerId, market: row.market,
      grade: row.grade, expectedNetUnits: row.evPercent / 100, realizedNetUnits: resolved(row) ? profit(row) : null,
      stakeUnits: action(row) ? proposal.proposedValueGates.flatStakeUnits : resolved(row) ? 0 : null })),
    conventions: { probability: 'SELECTED_SIDE_CONDITIONAL_ON_NO_PUSH' as const,
      calibration: 'PREGAME_EV_THEN_PREGAME_HASH_REPRESENTATIVE_PER_PLAYER_MARKET_GAME_LINE' as const,
      selection: 'FROZEN_PREGAME_EV_AT_LEAST_3_THEN_PREGAME_HASH_PER_PLAYER_MARKET_GAME' as const,
      roi: 'ONE_UNIT_PER_WIN_LOSS_OR_PUSH_VOID_ZERO_STAKE_MISSING_NOT_A_LOSS' as const,
      bootstrap: 'ALL_ADMITTED_GAMES_RESAMPLED_JOINTLY_EMPTY_REPLICATE_METRIC_MAKES_INTERVAL_UNAVAILABLE' as const },
    limitations: [
      'This is draft-policy diagnostics, never an approved acceptance test or publication authorization.',
      'Hashes identify local serialized bytes, not source semantics or trusted timestamps. External verifyAdmission must authenticate receipt-backed admission, exact same-book opposite price/rules, identity, clocks and settlement; a local label or always-true verifier is not an audit.',
      'Coverage counts and manifest authenticity require independent audit; no missingness tolerance is inferred.',
      'PUSH is excluded from binary scores but included as returned-stake action in ROI; VOID is excluded from both. These conventions and the slate-based half split require reviewer signature.',
      'Bootstrap intervals describe game-cluster sampling only; repeated-player independence and effective sample size remain unresolved.',
      ...(input.datasetKind === 'SYNTHETIC_FIXTURE' ? ['SYNTHETIC FIXTURE ONLY: no genuine forward evidence or acceptance claim.'] : []),
    ],
  };
}