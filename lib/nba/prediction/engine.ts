import { NBA_MARKET_LABELS } from '../market';
import { getNBAHistoricalValue } from '../market';
import type { NBAProjectionInput, NBAProjectionResult } from './types';
import { getNBAWindowValues, nbaExplosiveOutlierShare, nbaHistoricalPushRate, nbaHistoricalWindowRates, sampleMean, sampleVariance, selectNBAAsOfHistory } from './history';
import { estimateNBAMarketOpportunity, estimateNBAMinutes } from './minutes';
import { buildNBAMarketDistribution, nbaComponentCorrelations } from './distribution';
import { americanImpliedProbability, nbaExpectedValuePercent, nbaFairAmericanOdds, noVigMarketProbability, settleNBAProbabilities } from './pricing';
import { NBA_MODEL_VALIDATION_STATUS, NBA_MODEL_VERSION } from './version';
import { adaptNBAAgent2Context } from './contextAdapter';
import type { NBAAnalyzableMarket as Market } from '../market';
import { auditNBAHistoryCoverage, NBA_MINIMUM_STAT_GAMES } from './historyCoverage';
import { nbaV1QuoteStatus } from './quoteTiming';
import { bindNBAPlayerProjection, nbaPlayerProjectionBindingReasons, playerModelDigest } from './playerModelRevision';

const COMBO_PARTS: Partial<Record<Market, Market[]>> = { pra: ['points', 'rebounds', 'assists'], pr: ['points', 'rebounds'], pa: ['points', 'assists'], ra: ['rebounds', 'assists'] };
const MINIMUM_STAT_GAMES = NBA_MINIMUM_STAT_GAMES;

function getMarketValues(observations: ReturnType<typeof selectNBAAsOfHistory>, market: Market) {
  return getNBAWindowValues(observations, market);
}

function priceNBAProjection(input: NBAProjectionInput, evaluatedAt: number, probabilities: NBAProjectionResult['probabilities'],
  directionalEdge: number | null, materialContextRisk: boolean) {
  const quoteStatus = nbaV1QuoteStatus({ ...input, evaluatedAt });
  const impliedProbability = input.americanOdds == null ? null : americanImpliedProbability(input.americanOdds);
  const opposite = input.oppositeQuote;
  const paired = input.line != null && input.direction != null && input.americanOdds != null
    && input.sportsbook != null && input.quoteTimestamp != null && opposite != null
    && opposite.market === input.market && opposite.line === input.line && opposite.direction !== input.direction
    && opposite.sportsbook === input.sportsbook && opposite.quoteTimestamp === input.quoteTimestamp;
  const noVigProbability = paired && opposite ? noVigMarketProbability(input.americanOdds!, opposite.americanOdds) : null;
  const rawExpectedValuePercent = probabilities && input.direction && input.americanOdds != null
    ? nbaExpectedValuePercent({ outcomes: probabilities, direction: input.direction, americanOdds: input.americanOdds }) : null;
  const expectedValuePercent = quoteStatus === 'CURRENT' ? rawExpectedValuePercent : null;
  const valueQualified = !input.researchOnly && !materialContextRisk && input.availabilityEvidence?.actionable !== false
    && quoteStatus === 'CURRENT' && expectedValuePercent != null && expectedValuePercent > 0 && directionalEdge != null && directionalEdge > 0;
  return { quoteStatus, impliedProbability, noVigProbability, expectedValuePercent, valueQualified };
}

export function predictNBAMarket(input: NBAProjectionInput): NBAProjectionResult {
  const evaluatedAt = input.evaluatedAt == null ? Date.now() : Date.parse(input.evaluatedAt);
  const historyInput = { ...input, evaluatedAt: Number.isFinite(evaluatedAt) ? new Date(evaluatedAt).toISOString() : 'INVALID' };
  const context = input.researchContext ? adaptNBAAgent2Context({ researchContext: input.researchContext, intelligenceSnapshot: input.intelligenceSnapshot,
    playerId: input.playerId, teamId: input.teamId, gameId: input.targetGameId, targetTipoff: input.targetTipoff, targetSeason: input.targetSeason,
    targetPhase: input.targetPhase, market: input.market }) : null;
  const materialContextRisk = context && ['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'MINUTES_RESTRICTED'].includes(context.injury);
  const injury = input.availabilityEvidence?.state === 'NOT_LISTED_ON_SUBMITTED_REPORT' && !materialContextRisk
    ? 'NOT_LISTED' : context?.injury ?? input.injury;
  const observations = selectNBAAsOfHistory(historyInput);
  const marketValues = getMarketValues(observations, input.market);
  const values = marketValues.map(({ value }) => value);
  const hasLine = input.line != null && Number.isFinite(input.line);
  const marketEntries = auditNBAHistoryCoverage(historyInput).usable;
  const rateEligibleGameIds = new Set(marketEntries.map((entry) => entry.gameId));
  const rateValues = marketValues.filter((entry) => rateEligibleGameIds.has(entry.gameId)).map((entry) => entry.value);
  const windowRates = hasLine ? nbaHistoricalWindowRates(rateValues, input.line!, input.direction ?? 'over') : { l5: null, l10: null, l20: null, season: null };
  const minutes = estimateNBAMinutes({ observations, injury, context });
  const opportunity = estimateNBAMarketOpportunity({ marketValues: marketEntries, expectedMinutes: minutes.mean });
  const reasons = [...minutes.reasons];
  if (context?.missing.length) reasons.push('RESEARCH_CONTEXT_HAS_MISSING_COVERAGE');
  let expectedStat: number | null = null;
  let statUncertainty: number | null = null;
  const sampleSize = marketValues.length;
  const availableSampleSize = marketEntries.length;
  if (injury === 'OUT') reasons.push('PLAYER_REPORTED_OUT');
  if (minutes.mean == null || opportunity.ratePerMinute == null || availableSampleSize < MINIMUM_STAT_GAMES || injury === 'OUT') {
    reasons.push(availableSampleSize < MINIMUM_STAT_GAMES ? 'INSUFFICIENT_MARKET_SAMPLE' : 'UNAVAILABLE_MARKET_RATE');
  } else {
    expectedStat = opportunity.ratePerMinute * minutes.mean;
    const rateCv = opportunity.rateUncertainty != null && opportunity.ratePerMinute > 0 ? opportunity.rateUncertainty / opportunity.ratePerMinute : 0;
    const minuteCv = minutes.uncertainty != null && minutes.mean > 0 ? minutes.uncertainty / minutes.mean : 0;
    statUncertainty = Math.max(0.25, expectedStat * Math.sqrt(rateCv ** 2 + minuteCv ** 2));
    if (context?.minutesRestricted) reasons.push('VERIFIED_MINUTES_RESTRICTION_REQUIRES_REVIEW');
  }
  const historicalOutlierShare = nbaExplosiveOutlierShare(values);
  const components = COMBO_PARTS[input.market];
  const modelObservations = observations.filter(({ log }) => log.stats.minutes != null && log.stats.minutes >= 5
    && getNBAHistoricalValue(input.market, log.stats) != null);
  const componentCorrelations = components ? nbaComponentCorrelations(modelObservations, components) : null;
  if (components && componentCorrelations == null) reasons.push('COMBINATION_CORRELATION_SMALL_SAMPLE');
  const reliability: NBAProjectionResult['reliability'] = expectedStat == null || statUncertainty == null ? 'UNRELIABLE'
    : minutes.reliability === 'UNRELIABLE' || availableSampleSize < MINIMUM_STAT_GAMES ? 'UNRELIABLE'
      : minutes.reliability === 'LOW' || availableSampleSize < 12 || components && componentCorrelations == null ? 'LOW'
        : minutes.reliability === 'MEDIUM' || injury === 'QUESTIONABLE' || injury === 'PROBABLE' || injury === 'REPORT_MISSING' ? 'MEDIUM' : 'HIGH';
  const distribution = hasLine && expectedStat != null && statUncertainty != null
    ? buildNBAMarketDistribution({ market: input.market, observations: modelObservations, expectedMean: expectedStat, uncertainty: statUncertainty }) : null;
  const unsupportedNormalSupport = distribution?.kind === 'NORMAL' && hasLine && input.line! <= 0;
  if (unsupportedNormalSupport) reasons.push('NORMAL_NONNEGATIVE_SUPPORT_UNSUPPORTED');
  const probabilities = distribution && hasLine && !unsupportedNormalSupport ? settleNBAProbabilities(distribution, input.line!) : null;
  const directionalEdge = expectedStat != null && input.line != null
    ? input.direction === 'under' ? input.line - expectedStat : expectedStat - input.line : null;
  const { quoteStatus, impliedProbability, noVigProbability, expectedValuePercent, valueQualified } =
    priceNBAProjection(input, evaluatedAt, probabilities, directionalEdge, Boolean(materialContextRisk));
  const pushRate = hasLine ? nbaHistoricalPushRate(values, input.line!) : null;
  if (pushRate != null && pushRate > 0) reasons.push('WHOLE_LINE_HISTORICAL_PUSHES');
  const availabilityVerified = injury === 'REPORTED_AVAILABLE' && context?.minutesRestricted !== true;
  if (!availabilityVerified) reasons.push('VERIFIED_PLAYER_AVAILABILITY_REQUIRED');
  if (input.availabilityEvidence) reasons.push(...input.availabilityEvidence.reasons);
  if (input.researchOnly) reasons.push('STRICT_PREPARED_CONTEXT_INCOMPLETE');
  if (reliability === 'HIGH' || reliability === 'MEDIUM') {
    if (quoteStatus !== 'CURRENT') reasons.push(`PRICE_${quoteStatus}`);
    else if (!valueQualified) reasons.push('NO_POSITIVE_EDGE_AND_EV');
  }
  const fairOdds = probabilities ? nbaFairAmericanOdds({ outcomes: probabilities, direction: input.direction ?? 'over' }) : null;
  return bindNBAPlayerProjection(input, {
    evaluatedAt: Number.isFinite(evaluatedAt) ? new Date(evaluatedAt).toISOString() : 'INVALID',
    modelVersion: NBA_MODEL_VERSION, validationStatus: NBA_MODEL_VALIDATION_STATUS,
    playerId: input.playerId, playerName: input.playerName, market: input.market, targetPhase: input.targetPhase,
    // Report the effective cutoff, not the later nominal tipoff cutoff.
    targetSeason: input.targetSeason, asOf: new Date(Math.min(Date.parse(input.targetTipoff) - 1,
      Number.isFinite(evaluatedAt) ? evaluatedAt : Date.parse(input.targetTipoff) - 1)).toISOString(),
    expectedMinutes: minutes.mean, minutesUncertainty: minutes.uncertainty, minutesSampleSize: minutes.sampleSize,
    expectedStat: expectedStat == null ? null : Number(expectedStat.toFixed(3)), statUncertainty: statUncertainty == null ? null : Number(statUncertainty.toFixed(3)),
      sampleSize, availableSampleSize, reliability, historyRates: windowRates,
    opportunitiesUsed: opportunity.sources, componentCorrelations,
    probabilities, quoteStatus, impliedProbability, noVigMarketProbability: noVigProbability,
    fairAmericanOdds: fairOdds,
    expectedValuePercent, directionalEdge, historicalOutlierShare,
    researchContextVersion: context?.contextSchemaVersion ?? null, intelligenceSnapshotId: context?.intelligenceSnapshotId ?? null,
    contextEvidence: context?.contextEvidence ?? [], intelligenceEvidence: context?.intelligenceEvidence ?? [], contextMissing: context?.missing ?? [],
    // Shared ranking/publication consumers have not admitted this revision.
    eligibleForReview: false,
    valueQualified: false,
    reasons: [...new Set([...reasons, 'PLAYER_MODEL_REVISION_NOT_ADMITTED'])],
  });
}

export function reuseNBAProjection(previousInput: NBAProjectionInput, currentInput: NBAProjectionInput,
  previous: NBAProjectionResult): NBAProjectionResult | null {
  if (nbaPlayerProjectionBindingReasons(previousInput, previous).length) return null;
  // Hashes are not authentication. Saved outputs must replay before reuse.
  try {
    if (playerModelDigest(predictNBAMarket(previousInput)) !== playerModelDigest(previous)) return null;
  } catch { return null; }
  const previousAt = Date.parse(previousInput.evaluatedAt ?? '');
  const currentAt = Date.parse(currentInput.evaluatedAt ?? '');
  if (!Number.isFinite(previousAt) || !Number.isFinite(currentAt) || currentAt < previousAt
    || currentInput.line != null && currentInput.line <= 0
    || previous.modelVersion !== NBA_MODEL_VERSION || Date.parse(previous.evaluatedAt ?? '') !== previousAt
    || previous.quoteStatus !== 'CURRENT' || nbaV1QuoteStatus({ ...previousInput, evaluatedAt: previousAt }) !== 'CURRENT'
    || nbaV1QuoteStatus({ ...currentInput, evaluatedAt: currentAt }) !== 'CURRENT') return null;
  const describe = (input: NBAProjectionInput) => {
    const { evaluatedAt: _evaluatedAt, researchContext, intelligenceSnapshot, availabilityEvidence,
      officialInjuryProvenance: _officialInjuryProvenance, americanOdds: _americanOdds,
      quoteTimestamp: _quoteTimestamp, oppositeQuote: _oppositeQuote, ...modelInputs } = input;
    void _evaluatedAt; void _officialInjuryProvenance; void _americanOdds; void _quoteTimestamp; void _oppositeQuote;
    const context = researchContext ? adaptNBAAgent2Context({ researchContext, intelligenceSnapshot,
      playerId: input.playerId, teamId: input.teamId, gameId: input.targetGameId, targetTipoff: input.targetTipoff,
      targetSeason: input.targetSeason, targetPhase: input.targetPhase, market: input.market }) : null;
    return { key: JSON.stringify({ modelInputs, availability: availabilityEvidence ? {
      state: availabilityEvidence.state, actionable: availabilityEvidence.actionable, reasons: availabilityEvidence.reasons,
    } : null, context: context ? { injury: context.injury, minutesRestricted: context.minutesRestricted, missing: context.missing } : null }), context };
  };
  try {
    const before = describe(previousInput);
    const after = describe(currentInput);
    if (before.key !== after.key) return null;
    if (JSON.stringify(selectNBAAsOfHistory(previousInput)) !== JSON.stringify(selectNBAAsOfHistory(currentInput))) return null;
    const materialContextRisk = after.context && ['OUT', 'DOUBTFUL', 'QUESTIONABLE', 'MINUTES_RESTRICTED'].includes(after.context.injury);
    const { impliedProbability, noVigProbability, expectedValuePercent, valueQualified } = priceNBAProjection(
      currentInput, currentAt, previous.probabilities, previous.directionalEdge, Boolean(materialContextRisk));
    const injury = currentInput.availabilityEvidence?.state === 'NOT_LISTED_ON_SUBMITTED_REPORT' && !materialContextRisk
      ? 'NOT_LISTED' : after.context?.injury ?? currentInput.injury;
    void injury;
    const reasons = previous.reasons.filter(reason => reason !== 'NO_POSITIVE_EDGE_AND_EV'
      && reason !== 'PLAYER_MODEL_REVISION_NOT_ADMITTED' && !reason.startsWith('PRICE_'));
    if ((previous.reliability === 'HIGH' || previous.reliability === 'MEDIUM') && !valueQualified) reasons.push('NO_POSITIVE_EDGE_AND_EV');
    reasons.push('PLAYER_MODEL_REVISION_NOT_ADMITTED');
    return bindNBAPlayerProjection(currentInput, { ...previous, evaluatedAt: new Date(currentAt).toISOString(),
      asOf: new Date(Math.min(Date.parse(currentInput.targetTipoff) - 1, currentAt)).toISOString(),
      impliedProbability, noVigMarketProbability: noVigProbability, expectedValuePercent,
      reasons: [...new Set(reasons)],
      researchContextVersion: after.context?.contextSchemaVersion ?? null,
      intelligenceSnapshotId: after.context?.intelligenceSnapshotId ?? null,
      contextEvidence: after.context?.contextEvidence ?? [], intelligenceEvidence: after.context?.intelligenceEvidence ?? [],
      contextMissing: after.context?.missing ?? [],
      valueQualified: false, eligibleForReview: false });
  } catch { return null; }
}

export function diagnosticNBAStats(input: NBAProjectionInput) {
  const observations = selectNBAAsOfHistory({ ...input, evaluatedAt: input.evaluatedAt ?? new Date().toISOString() });
  const values = getMarketValues(observations, input.market).map(({ value }) => value);
  return { observationGameIds: observations.map(({ log }) => log.gameId), marketGameIds: values.length,
    mean: sampleMean(values), variance: sampleVariance(values), outlierShare: nbaExplosiveOutlierShare(values), label: NBA_MARKET_LABELS[input.market] };
}
