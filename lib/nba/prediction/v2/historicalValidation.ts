export type HistoricalMarket = 'points' | 'rebounds' | 'assists';
export type Evidence = { path: string; sha256: string };
export type Target = {
  gameId: string;
  playerId: string;
  market: HistoricalMarket;
  period: 'full_game';
  includesOvertime: boolean;
  settlementRule: string;
};
export type HistoricalContract = Target & {
  id: string;
  book: string;
  line: number;
  overAmerican: number;
  underAmerican: number;
  tipoff: string;
  requestedAt: string;
  snapshotAt: string;
  updatedAt: string;
  source: Evidence;
  identitySource: Evidence;
  rulesSource: Evidence;
};
export type HistoricalPrediction = {
  contractId: string;
  modelVersion: string;
  generatedAt: string;
  over: number;
  under: number;
  push: number;
  source: Evidence;
  observations: { gameId: string; availableAt: string; source: Evidence }[];
};
export type HistoricalOutcome = Target & {
  tipoff: string;
  settledAt: string;
  status: 'final' | 'void';
  value: number | null;
  source: Evidence;
};
export type HistoricalEvaluationInput = {
  registration: {
    modelVersion: string;
    modelSource: Evidence;
    policySource: Evidence;
    trainingCutoff: string;
    frozenAt: string;
    holdoutStart: string;
    holdoutEnd: string;
    minimumEv: number;
    minimumBets: number;
    minimumGames: number;
    maximumEce: number;
    maximumBrierDisadvantage: number;
  };
  contracts: HistoricalContract[];
  predictions: HistoricalPrediction[];
  outcomes: HistoricalOutcome[];
};

const time = (value: string) => /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value) ? Date.parse(value) : NaN;
const evidence = (value: Evidence | undefined) => Boolean(value?.path?.trim() && /^[a-f0-9]{64}$/.test(value.sha256));
const targetKey = (row: Target) => JSON.stringify([row.gameId, row.playerId, row.market, row.period, row.includesOvertime, row.settlementRule]);
const probability = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
const validPrice = (value: number) => Number.isFinite(value) && (value >= 100 || value <= -100);
const profit = (price: number) => price > 0 ? price / 100 : 100 / -price;
const implied = (price: number) => 1 / (1 + profit(price));
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const validTarget = (row: Target) => Boolean(row.gameId?.trim() && row.playerId?.trim()
  && ['points', 'rebounds', 'assists'].includes(row.market) && row.period === 'full_game'
  && typeof row.includesOvertime === 'boolean' && row.settlementRule?.trim());

type Joined = { contract: HistoricalContract; prediction: HistoricalPrediction; outcome: HistoricalOutcome };
type Bet = Joined & { side: 'over' | 'under'; ev: number; returnUnits: number; result: 'win' | 'loss' | 'push' | 'void' };

function gameClusterMeanInterval(rows: { gameId: string; value: number }[]) {
  const grouped = new Map<string, { total: number; count: number }>();
  for (const row of rows) {
    const cluster = grouped.get(row.gameId) ?? { total: 0, count: 0 };
    cluster.total += row.value;
    cluster.count += 1;
    grouped.set(row.gameId, cluster);
  }
  const clusters = [...grouped.values()];
  if (clusters.length < 2) return null;
  let seed = 20261102;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const samples = Array.from({ length: 2000 }, () => {
    let total = 0;
    let count = 0;
    for (let index = 0; index < clusters.length; index += 1) {
      const cluster = clusters[Math.floor(random() * clusters.length)];
      total += cluster.total;
      count += cluster.count;
    }
    return total / count;
  }).sort((left, right) => left - right);
  return [samples[49], samples[1949]];
}

function evaluateHistoricalNBAUnchecked(input: HistoricalEvaluationInput) {
  const failures: { code: string; id: string }[] = [];
  const fail = (code: string, id = 'dataset') => { failures.push({ code, id }); };
  const registration = input.registration;
  const training = time(registration.trainingCutoff);
  const frozen = time(registration.frozenAt);
  const start = time(registration.holdoutStart);
  const end = time(registration.holdoutEnd);
  if (![training, frozen, start, end].every(Number.isFinite) || !(training <= frozen && frozen < start && start < end)) fail('INVALID_HOLDOUT_CHRONOLOGY');
  if (!registration.modelVersion?.trim() || !evidence(registration.modelSource) || !evidence(registration.policySource)) fail('MISSING_REGISTRATION_PROVENANCE');
  if (!Number.isFinite(registration.minimumEv) || registration.minimumEv < 0
    || !Number.isInteger(registration.minimumBets) || registration.minimumBets < 1
    || !Number.isInteger(registration.minimumGames) || registration.minimumGames < 2
    || !probability(registration.maximumEce) || !probability(registration.maximumBrierDisadvantage)) fail('INVALID_POLICY');
  if (!input.contracts.length) fail('HISTORICAL_PRICES_MISSING');
  if (!input.outcomes.length) fail('HISTORICAL_OUTCOMES_MISSING');
  if (!input.predictions.length) fail('PREDICTIONS_MISSING');
  const outcomes = new Map<string, HistoricalOutcome>();
  for (const outcome of input.outcomes) {
    const key = targetKey(outcome);
    if (outcomes.has(key)) fail('AMBIGUOUS_OUTCOME', key);
    outcomes.set(key, outcome);
    if (!validTarget(outcome) || !evidence(outcome.source)) fail('INVALID_OUTCOME_PROVENANCE', key);
    if (!['final', 'void'].includes(outcome.status) || (outcome.status === 'final'
      ? !Number.isInteger(outcome.value) || outcome.value! < 0 : outcome.value !== null)) fail('INVALID_SETTLEMENT', key);
    if (![time(outcome.tipoff), time(outcome.settledAt)].every(Number.isFinite)
      || time(outcome.settledAt) <= time(outcome.tipoff)) fail('INVALID_SETTLEMENT_TIME', key);
  }
  const predictions = new Map<string, HistoricalPrediction>();
  for (const prediction of input.predictions) {
    if (predictions.has(prediction.contractId)) fail('AMBIGUOUS_PREDICTION', prediction.contractId);
    predictions.set(prediction.contractId, prediction);
  }
  const ids = new Set<string>();
  const quotes = new Set<string>();
  const decisions = new Map<string, string>();
  const tipoffs = new Map<string, number>();
  const distributions = new Map<string, string>();
  const joined: Joined[] = [];
  for (const contract of input.contracts) {
    const id = contract.id;
    const key = targetKey(contract);
    const quoteKey = JSON.stringify([key, contract.book, contract.line, contract.snapshotAt]);
    if (!id?.trim() || ids.has(id) || quotes.has(quoteKey)) fail('DUPLICATE_CONTRACT', id);
    ids.add(id);
    quotes.add(quoteKey);
    if (!validTarget(contract) || !contract.book?.trim() || !evidence(contract.source)
      || !evidence(contract.identitySource) || !evidence(contract.rulesSource)) fail('INVALID_CONTRACT_PROVENANCE', id);
    if (!Number.isFinite(contract.line) || contract.line < 0 || !Number.isInteger(contract.line * 2)
      || !validPrice(contract.overAmerican) || !validPrice(contract.underAmerican)) fail('INVALID_PRICE_OR_LINE', id);
    const tipoff = time(contract.tipoff);
    const snapshot = time(contract.snapshotAt);
    const requested = time(contract.requestedAt);
    const updated = time(contract.updatedAt);
    if (tipoffs.has(contract.gameId) && tipoffs.get(contract.gameId) !== tipoff) fail('INCONSISTENT_GAME_TIPOFF', id);
    tipoffs.set(contract.gameId, tipoff);
    if (![tipoff, snapshot, requested, updated].every(Number.isFinite)
      || !(updated <= snapshot && snapshot <= requested && requested < tipoff && tipoff >= start && tipoff < end)) fail('INVALID_QUOTE_CHRONOLOGY', id);
    const prediction = predictions.get(id);
    const outcome = outcomes.get(key);
    if (!prediction) fail('UNMATCHED_PREDICTION', id);
    if (!outcome) fail('UNMATCHED_EXACT_OUTCOME', id);
    if (!prediction || !outcome) continue;
    if (time(outcome.tipoff) !== tipoff) fail('TIPOFF_MISMATCH', id);
    if (!evidence(prediction.source) || prediction.modelVersion !== registration.modelVersion) fail('INVALID_PREDICTION_PROVENANCE', id);
    if (![prediction.over, prediction.under, prediction.push].every(probability)
      || Math.abs(prediction.over + prediction.under + prediction.push - 1) > 1e-9
      || prediction.push === 1 || (!Number.isInteger(contract.line) && prediction.push !== 0)) fail('INVALID_PROBABILITIES', id);
    const generated = time(prediction.generatedAt);
    if (!Number.isFinite(generated) || !(frozen <= generated && requested <= generated && generated < tipoff)) fail('INVALID_PREDICTION_CHRONOLOGY', id);
    const decision = new Date(Number.isFinite(generated) ? generated : 0).toISOString();
    if (decisions.has(contract.gameId) && decisions.get(contract.gameId) !== decision) fail('INCONSISTENT_GAME_DECISION_TIME', id);
    decisions.set(contract.gameId, decision);
    const distributionKey = JSON.stringify([key, contract.line]);
    const distribution = JSON.stringify([prediction.over, prediction.under, prediction.push]);
    if (distributions.has(distributionKey) && distributions.get(distributionKey) !== distribution) fail('INCONSISTENT_TARGET_PREDICTION', id);
    distributions.set(distributionKey, distribution);
    if (!prediction.observations.length) fail('MISSING_FEATURE_PROVENANCE', id);
    for (const observation of prediction.observations) {
      const available = time(observation.availableAt);
      if (!observation.gameId?.trim() || observation.gameId === contract.gameId || !evidence(observation.source)
        || !Number.isFinite(available) || available >= generated) fail('FEATURE_LEAKAGE_OR_MISSING_PROVENANCE', id);
    }
    if (outcome.status === 'final' && outcome.value === contract.line && prediction.push === 0) fail('IMPOSSIBLE_OBSERVED_PUSH', id);
    joined.push({ contract, prediction, outcome });
  }
  for (const id of predictions.keys()) if (!ids.has(id)) fail('ORPHAN_PREDICTION', id);
  const base = {
    publishable: false as const,
    independentReviewRequired: true as const,
    evaluationScope: 'Offline diagnostics of supplied frozen predictions, not calibration fitting, holdout certification, or model approval.',
    provenance: { registration, contracts: input.contracts, predictions: input.predictions, outcomes: input.outcomes },
    provenanceVerification: 'Caller must verify source hashes against local artifact bytes; declarations alone do not authenticate evidence.',
    failures,
  };
  if (failures.length) return { ...base, status: 'BLOCKED' as const, metrics: null, bets: [], checks: null };

  const selected = new Map<string, Bet>();
  const calibration = new Map<string, Joined>();
  const latestQuotes = new Set<string>();
  const ordered = [...joined].sort((left, right) => time(right.contract.snapshotAt) - time(left.contract.snapshotAt)
    || left.contract.id.localeCompare(right.contract.id));
  for (const row of ordered) {
    const { contract, prediction, outcome } = row;
    const latestKey = JSON.stringify([targetKey(contract), contract.line, contract.book]);
    if (latestQuotes.has(latestKey)) continue;
    latestQuotes.add(latestKey);
    const calibrationKey = JSON.stringify([targetKey(contract), contract.line]);
    if (!calibration.has(calibrationKey)) calibration.set(calibrationKey, row);
    for (const side of ['over', 'under'] as const) {
      const price = side === 'over' ? contract.overAmerican : contract.underAmerican;
      const opposite = side === 'over' ? prediction.under : prediction.over;
      const ev = prediction[side] * profit(price) - opposite;
      if (ev < registration.minimumEv) continue;
      const selectionKey = JSON.stringify([contract.gameId, contract.playerId, contract.market]);
      if (selected.has(selectionKey) && selected.get(selectionKey)!.ev >= ev) continue;
      const result = outcome.status === 'void' ? 'void' : outcome.value === contract.line ? 'push'
        : ((side === 'over') === (outcome.value! > contract.line)) ? 'win' : 'loss';
      selected.set(selectionKey, { ...row, side, ev, result, returnUnits: result === 'win' ? profit(price) : result === 'loss' ? -1 : 0 });
    }
  }
  const bets = [...selected.values()];
  const action = bets.filter(bet => bet.result !== 'void');
  const scored = [...calibration.values()].filter(row => row.outcome.status === 'final' && row.outcome.value !== row.contract.line);
  const bins = Array.from({ length: 10 }, (_, index) => ({ lower: index / 10, count: 0, predicted: 0, observed: 0 }));
  const briers: number[] = [];
  const marketBriers: number[] = [];
  const losses: number[] = [];
  for (const { prediction, contract, outcome } of scored) {
    const predicted = prediction.over / (1 - prediction.push);
    const observed = outcome.value! > contract.line ? 1 : 0;
    const market = implied(contract.overAmerican) / (implied(contract.overAmerican) + implied(contract.underAmerican));
    briers.push((predicted - observed) ** 2);
    marketBriers.push((market - observed) ** 2);
    const bounded = Math.max(1e-15, Math.min(1 - 1e-15, predicted));
    losses.push(-observed * Math.log(bounded) - (1 - observed) * Math.log(1 - bounded));
    const bin = bins[Math.min(9, Math.floor(predicted * 10))];
    bin.count += 1;
    bin.predicted += predicted;
    bin.observed += observed;
  }
  const ece = scored.length ? bins.reduce((sum, bin) => sum + Math.abs(bin.predicted - bin.observed), 0) / scored.length : null;
  const interval = gameClusterMeanInterval(action.map(bet => ({ gameId: bet.contract.gameId, value: bet.returnUnits })));
  const brierDisadvantage95 = gameClusterMeanInterval(scored.map((row, index) => ({
    gameId: row.contract.gameId, value: briers[index] - marketBriers[index],
  })));
  const gameCount = new Set(action.map(bet => bet.contract.gameId)).size;
  const brier = mean(briers);
  const marketBrier = mean(marketBriers);
  const checks = {
    sampleSize: action.length >= registration.minimumBets && gameCount >= registration.minimumGames,
    calibration: ece !== null && ece <= registration.maximumEce,
    marketBaseline: brier !== null && marketBrier !== null && brier <= marketBrier + registration.maximumBrierDisadvantage,
    positiveRoiLowerBound: interval !== null && interval[0] > 0,
  };
  return {
    ...base,
    status: Object.values(checks).every(Boolean) ? 'PASSED_OFFLINE_CHECKS' as const : 'INSUFFICIENT_EVIDENCE' as const,
    checks,
    bets,
    metrics: {
      scored: scored.length, bets: bets.length, actionBets: action.length, gameClusters: gameCount,
      pushes: bets.filter(bet => bet.result === 'push').length, voids: bets.filter(bet => bet.result === 'void').length,
      roi: mean(action.map(bet => bet.returnUnits)), roi95GameClusterBootstrap: interval,
      meanExpectedReturn: mean(action.map(bet => bet.ev)), brier, noVigMarketBrier: marketBrier,
      brierDisadvantage: brier !== null && marketBrier !== null ? brier - marketBrier : null,
      brierDisadvantage95GameClusterBootstrap: brierDisadvantage95,
      logLoss: mean(losses), expectedCalibrationError: ece,
      reliability: bins.map(bin => ({ lower: bin.lower, count: bin.count,
        predicted: bin.count ? bin.predicted / bin.count : null, observed: bin.count ? bin.observed / bin.count : null })),
      calibrationScope: 'Conditional on non-push settlement; one observation per exact target and line, not per book.',
      uncertainty: 'Deterministic 2000-resample game-cluster percentile interval; not proof of untouched holdout or cross-game independence.',
    },
  };
}

export function evaluateHistoricalNBA(input: HistoricalEvaluationInput) {
  try {
    return evaluateHistoricalNBAUnchecked(input);
  } catch {
    return { status: 'BLOCKED' as const, publishable: false as const, independentReviewRequired: true as const,
      metrics: null, bets: [], checks: null, failures: [{ code: 'INVALID_DATASET_SCHEMA', id: 'dataset' }] };
  }
}