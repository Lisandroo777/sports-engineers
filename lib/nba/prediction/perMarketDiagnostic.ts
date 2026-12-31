export const NBA_DIAGNOSTIC_MARKETS = [
  'points', 'rebounds', 'assists', '3pm', 'blocks', 'steals', 'turnovers', 'pra', 'pr', 'pa', 'ra',
] as const;

export type NBADiagnosticMarket = typeof NBA_DIAGNOSTIC_MARKETS[number];

export type DiagnosticSource = Readonly<{
  sourceId: string;
  artifactId: string;
  expectedSha256: string;
  observedSha256: string;
  integrity: 'verified' | 'unverified';
}>;

export type DiagnosticPrediction = Readonly<{
  predictionId: string;
  gameId: string;
  playerId: string;
  market: NBADiagnosticMarket;
  tipoff: string;
  createdAt: string;
  recordedAt: string;
  sourceObservedAt: string;
  source: DiagnosticSource;
  line: number;
  side: 'over' | 'under';
  projection: number | null;
  probability: number | null;
  prices: Readonly<{ selectedAmerican: number; oppositeAmerican: number; observedAt: string }> | null;
}>;

export type DiagnosticOutcome = Readonly<{
  predictionId: string;
  gameId: string;
  playerId: string;
  market: NBADiagnosticMarket;
  observedAt: string;
  source: DiagnosticSource;
  status: 'pending' | 'void' | 'push' | 'settled';
  result: 'win' | 'loss' | null;
  actual: number | null;
}>;

type CalibrationBin = { lower: number; upper: number; count: number; meanProbability: number | null; observedRate: number | null };
type ProbabilityScores = { count: number; brier: number | null; logLoss: number | null };
type MarketReport = {
  counts: { predictions: number; eligible: number; rejected: number; pending: number; void: number; push: number;
    settled: number; outcomeUnavailable: number; projection: number; probability: number; pairedBaseline: number };
  projection: { mae: number | null; rmse: number | null; bias: number | null };
  probability: ProbabilityScores & { ece: number | null; calibration: CalibrationBin[] };
  paired: { model: ProbabilityScores; noVig: ProbabilityScores };
};

const nonempty = (value: string) => typeof value === 'string' && value.trim().length > 0 && value === value.trim();
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const sourceValid = (source: DiagnosticSource) => source != null && nonempty(source.sourceId) && nonempty(source.artifactId)
  && source.integrity === 'verified' && /^[a-f0-9]{64}$/.test(source.expectedSha256)
  && source.expectedSha256 === source.observedSha256;

function timestamp(value: string): number | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, zone] = match;
  const calendar = new Date(0);
  calendar.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  if (calendar.getUTCFullYear() !== Number(year) || calendar.getUTCMonth() !== Number(month) - 1
    || calendar.getUTCDate() !== Number(day) || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59
    || (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4, 6)) > 59))) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function validPrediction(prediction: DiagnosticPrediction): boolean {
  const tip = timestamp(prediction.tipoff);
  const created = timestamp(prediction.createdAt);
  const recorded = timestamp(prediction.recordedAt);
  const observed = timestamp(prediction.sourceObservedAt);
  return nonempty(prediction.predictionId) && nonempty(prediction.gameId) && nonempty(prediction.playerId)
    && sourceValid(prediction.source) && tip !== null && created !== null && recorded !== null && observed !== null
    && observed <= created && created <= recorded && recorded < tip && finite(prediction.line)
    && (prediction.side === 'over' || prediction.side === 'under');
}

function validOutcome(prediction: DiagnosticPrediction, outcome: DiagnosticOutcome): boolean {
  const observed = timestamp(outcome.observedAt);
  const tip = timestamp(prediction.tipoff)!;
  if (!sourceValid(outcome.source) || observed === null || outcome.gameId !== prediction.gameId
    || outcome.playerId !== prediction.playerId || outcome.market !== prediction.market
    || outcome.predictionId !== prediction.predictionId) return false;
  if (outcome.status === 'pending') return outcome.result === null && outcome.actual === null;
  if (observed < tip) return false;
  if (outcome.status === 'void') return outcome.result === null && outcome.actual === null;
  if (outcome.status === 'push') return outcome.result === null && (outcome.actual === null || outcome.actual === prediction.line);
  if (outcome.status !== 'settled' || (outcome.result !== 'win' && outcome.result !== 'loss')
    || (outcome.actual !== null && !finite(outcome.actual))) return false;
  if (outcome.actual !== null) {
    if (outcome.actual === prediction.line) return false;
    const won = prediction.side === 'over' ? outcome.actual > prediction.line : outcome.actual < prediction.line;
    if (won !== (outcome.result === 'win')) return false;
  }
  return true;
}

function scores(entries: ReadonlyArray<readonly [number, number]>): ProbabilityScores {
  if (!entries.length) return { count: 0, brier: null, logLoss: null };
  let brier = 0;
  let logLoss = 0;
  for (const [probability, actual] of entries) {
    brier += (probability - actual) ** 2;
    const clipped = Math.max(1e-15, Math.min(1 - 1e-15, probability));
    logLoss -= actual * Math.log(clipped) + (1 - actual) * Math.log(1 - clipped);
  }
  return { count: entries.length, brier: brier / entries.length, logLoss: logLoss / entries.length };
}

function implied(odds: number): number | null {
  if (!Number.isInteger(odds) || Math.abs(odds) < 100) return null;
  return odds > 0 ? 100 / (odds + 100) : -odds / (-odds + 100);
}

function baseline(prediction: DiagnosticPrediction): number | null {
  const prices = prediction.prices;
  if (!prices) return null;
  const observed = timestamp(prices.observedAt);
  const created = timestamp(prediction.createdAt)!;
  if (observed === null || observed > created) return null;
  const selected = implied(prices.selectedAmerican);
  const opposite = implied(prices.oppositeAmerican);
  return selected === null || opposite === null ? null : selected / (selected + opposite);
}

export function buildNBAPerMarketDiagnostic(input: Readonly<{
  predictions: readonly DiagnosticPrediction[];
  outcomes: readonly DiagnosticOutcome[];
}>): { kind: 'diagnostic_not_validation'; unsupportedMarketPredictions: number; markets: Record<NBADiagnosticMarket, MarketReport> } {
  const predictionIds = new Map<string, number>();
  const outcomes = new Map<string, DiagnosticOutcome[]>();
  for (const prediction of input.predictions) predictionIds.set(prediction.predictionId, (predictionIds.get(prediction.predictionId) ?? 0) + 1);
  for (const outcome of input.outcomes) outcomes.set(outcome.predictionId, [...(outcomes.get(outcome.predictionId) ?? []), outcome]);
  const markets = {} as Record<NBADiagnosticMarket, MarketReport>;
  for (const market of NBA_DIAGNOSTIC_MARKETS) {
    const predictions = input.predictions.filter(prediction => prediction.market === market);
    const eligible = predictions.filter(prediction => predictionIds.get(prediction.predictionId) === 1 && validPrediction(prediction));
    const references = new Map<string, DiagnosticPrediction>();
    for (const prediction of eligible) {
      const key = JSON.stringify([prediction.gameId, prediction.playerId, prediction.market]);
      const previous = references.get(key);
      if (!previous || timestamp(prediction.recordedAt)! < timestamp(previous.recordedAt)!
        || (timestamp(prediction.recordedAt) === timestamp(previous.recordedAt) && prediction.predictionId < previous.predictionId)) {
        references.set(key, prediction);
      }
    }
    const referenceIds = new Set([...references.values()].map(prediction => prediction.predictionId));
    const counts: MarketReport['counts'] = { predictions: predictions.length, eligible: eligible.length, rejected: predictions.length - eligible.length,
      pending: 0, void: 0, push: 0, settled: 0, outcomeUnavailable: 0, projection: 0, probability: 0, pairedBaseline: 0 };
    const errors: number[] = [];
    const probabilities: Array<readonly [number, number]> = [];
    const pairedModel: Array<readonly [number, number]> = [];
    const pairedBaseline: Array<readonly [number, number]> = [];
    for (const prediction of eligible) {
      const matches = outcomes.get(prediction.predictionId) ?? [];
      if (matches.length !== 1 || !validOutcome(prediction, matches[0])) { counts.outcomeUnavailable++; continue; }
      const outcome = matches[0];
      counts[outcome.status]++;
      if ((outcome.status === 'settled' || outcome.status === 'push') && referenceIds.has(prediction.predictionId)
        && finite(prediction.projection) && finite(outcome.actual)) {
        errors.push(prediction.projection - outcome.actual);
      }
      if (outcome.status !== 'settled') continue;
      if (!finite(prediction.probability) || prediction.probability < 0 || prediction.probability > 1) continue;
      const actual = outcome.result === 'win' ? 1 : 0;
      probabilities.push([prediction.probability, actual]);
      const noVig = baseline(prediction);
      if (noVig !== null) { pairedModel.push([prediction.probability, actual]); pairedBaseline.push([noVig, actual]); }
    }
    counts.projection = errors.length;
    counts.probability = probabilities.length;
    counts.pairedBaseline = pairedBaseline.length;
    const calibration = Array.from({ length: 10 }, (_, index): CalibrationBin => {
      const entries = probabilities.filter(([probability]) => Math.min(9, Math.floor(probability * 10)) === index);
      return { lower: index / 10, upper: (index + 1) / 10, count: entries.length,
        meanProbability: entries.length ? entries.reduce((sum, entry) => sum + entry[0], 0) / entries.length : null,
        observedRate: entries.length ? entries.reduce((sum, entry) => sum + entry[1], 0) / entries.length : null };
    });
    markets[market] = { counts, projection: { mae: errors.length ? errors.reduce((sum, value) => sum + Math.abs(value), 0) / errors.length : null,
      rmse: errors.length ? Math.sqrt(errors.reduce((sum, value) => sum + value ** 2, 0) / errors.length) : null,
      bias: errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : null },
      probability: { ...scores(probabilities), ece: probabilities.length ? calibration.reduce((sum, bin) =>
        sum + bin.count * Math.abs((bin.meanProbability ?? 0) - (bin.observedRate ?? 0)), 0) / probabilities.length : null, calibration },
      paired: { model: scores(pairedModel), noVig: scores(pairedBaseline) } };
  }
  return { kind: 'diagnostic_not_validation', unsupportedMarketPredictions: input.predictions.filter(prediction =>
    !NBA_DIAGNOSTIC_MARKETS.some(market => market === prediction.market)).length, markets };
}