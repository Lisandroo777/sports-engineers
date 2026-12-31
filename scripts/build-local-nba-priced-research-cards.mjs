import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const typescript = createRequire(import.meta.url)('typescript');

const researchDir = process.argv[2];
const planDir = process.argv[3];
const executionDir = process.argv[4];
const injuryOverlayPath = process.argv[5];
const suppliedPdfPath = process.argv[6];
if ([researchDir, planDir, executionDir, injuryOverlayPath].some(value => !value || !path.isAbsolute(value))
  || (suppliedPdfPath && !path.isAbsolute(suppliedPdfPath)) || process.argv.length > 7) {
  throw new Error('NBA_PRICED_CARD_INPUTS_REQUIRED');
}
const digest = value => createHash('sha256').update(value).digest('hex');
const normalize = value => value.normalize('NFKD').replace(/[^a-z0-9]/gi, '').toLowerCase();
const providerMarket = { points: 'player_points', rebounds: 'player_rebounds', assists: 'player_assists',
  '3pm': 'player_threes', blocks: 'player_blocks', steals: 'player_steals', turnovers: 'player_turnovers',
  pra: 'player_points_rebounds_assists', pr: 'player_points_rebounds', pa: 'player_points_assists', ra: 'player_rebounds_assists' };
const canonicalMarkets = Object.keys(providerMarket);
const allowedMarketKeys = new Set(Object.values(providerMarket));
const fixedTime = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const round = value => Number.isFinite(value) ? Number(value.toFixed(2)) : null;
const average = values => values.length ? round(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
const priceText = value => value > 0 ? `+${value}` : String(value);

const research = JSON.parse(await readFile(path.join(researchDir, 'research.json'), 'utf8'));
const plan = JSON.parse(await readFile(path.join(planDir, 'plan.json'), 'utf8'));
const rawInjuryOverlay = JSON.parse(await readFile(injuryOverlayPath, 'utf8'));
const injuryOverlay = rawInjuryOverlay.schema === 'deepside-nba-injury-identity-binding/1'
  ? { sourceOrigin: rawInjuryOverlay.sourceOrigin,
    reportTime: rawInjuryOverlay.injurySource?.reportTime,
    sourceUrl: rawInjuryOverlay.injurySource?.url,
    sourceSha256: rawInjuryOverlay.injurySource?.sha256,
    games: Object.fromEntries((rawInjuryOverlay.games ?? []).map(game => [game.espnGameId, {
      players: (game.injuryRows ?? []).map(row => ({ espnPlayerId: row.espnPlayerId, name: row.playerName,
        status: row.officialStatus, reason: row.reason, team: row.teamName, teamId: row.teamId })),
      teamsSubmitted: [], notSubmittedTeams: [], teamNamesById: {},
    }])) }
  : rawInjuryOverlay.schema === 'deepside-current-official-injury-binding/1'
    ? { sourceOrigin: rawInjuryOverlay.sourceOrigin, reportTime: rawInjuryOverlay.source?.reportedAt,
      sourceUrl: rawInjuryOverlay.source?.url, sourceSha256: rawInjuryOverlay.source?.sha256 }
    : rawInjuryOverlay;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL) {
      const candidate = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.ts')) return { format: 'module', shortCircuit: true,
      source: typescript.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), {
        compilerOptions: { module: typescript.ModuleKind.ESNext, target: typescript.ScriptTarget.ES2022 },
      }).outputText };
    return nextLoad(url, context);
  },
});
const { createLocalSlateApprovalScope } = await import('../lib/nba/prediction/localSlateApprovalScope.ts');
const { sameLocalSlateTeam } = await import('../lib/nba/prediction/localSlateTeamIdentity.ts');
const { predictNBAMarket } = await import('../lib/nba/prediction/engine.ts');
const { getNBAHistoricalValue } = await import('../lib/nba/market.ts');
const { planSha256, ...unsignedPlan } = plan ?? {};
if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '') || digest(JSON.stringify(unsignedPlan)) !== planSha256
  || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.paidAuthorization !== 'NOT_GRANTED'
  || !Array.isArray(plan.games) || plan.games.length < 1 || plan.retries !== 0
  || !Array.isArray(plan.markets) || plan.markets.length < 1 || new Set(plan.markets).size !== plan.markets.length
  || plan.markets.some(market => !allowedMarketKeys.has(market))
  || JSON.stringify(plan.regions) !== JSON.stringify(['us', 'us2'])
  || !Array.isArray(research.candidates) || research.candidates.length < 1 || research.admission !== 'NOT_ADMITTED') {
  throw new Error('NBA_CARD_SOURCE_BINDING_INVALID');
}
const expectedScope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games,
  markets: plan.markets, regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
if (JSON.stringify(expectedScope) !== JSON.stringify(plan.approvalScope)
  || plan.maximumRequests !== expectedScope.requestCount || plan.expectedCredits !== expectedScope.expectedCredits
  || plan.expectedCredits > 300 || plan.games.some(game => game.expectedCredits !== plan.markets.length * plan.regions.length
    || game.expectedCredits > 70)) {
  throw new Error('NBA_CARD_SOURCE_BINDING_INVALID');
}
const injuryReportTimeLabel = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit',
  timeZone: 'America/New_York', timeZoneName: 'short' }).format(new Date(injuryOverlay.reportTime));
const pdfPath = suppliedPdfPath ?? (plan.slateDate === '2026-11-24' ? '/private/tmp/nba-injury-report-2026-11-24-0315pm.pdf' : null);
if (!pdfPath) throw new Error('NBA_CARD_INJURY_PDF_REQUIRED');
const injuryPdfSha = digest(await readFile(pdfPath));
if (injuryPdfSha !== injuryOverlay.sourceSha256) throw new Error('NBA_CARD_SOURCE_BINDING_INVALID');

const gameById = new Map(plan.games.map(game => [game.gameId, game]));
const candidates = [];
for (const entry of research.candidates) {
  const bytes = await readFile(path.join(researchDir, 'candidates', entry.file));
  if (digest(bytes) !== entry.sha256) throw new Error('NBA_CANDIDATE_HASH_MISMATCH');
  const candidate = JSON.parse(bytes.toString('utf8'));
  if (candidate.gameId !== entry.gameId || candidate.playerId !== entry.playerId) throw new Error('NBA_CANDIDATE_IDENTITY_MISMATCH');
  candidates.push(candidate);
}

const quoteGroups = new Map();
const receipts = [];
for (const game of plan.games) {
  const receiptPath = path.join(executionDir, `${game.eventId}.provider-response.json`);
  const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  if (receipt.eventId !== game.eventId || receipt.planSha256 !== plan.planSha256
    || receipt.requestPath !== game.path || receipt.httpStatus !== 200 || !Number.isInteger(receipt.actualCredits)
    || receipt.actualCredits < 0 || receipt.actualCredits > game.expectedCredits
    || digest(body) !== receipt.bodySha256) throw new Error('NBA_PROVIDER_RECEIPT_BINDING_INVALID');
  const payload = JSON.parse(body.toString('utf8'));
  if (payload.id !== game.eventId || payload.sport_key !== 'basketball_nba' || !sameLocalSlateTeam(payload.home_team, game.home)
    || !sameLocalSlateTeam(payload.away_team, game.away) || fixedTime(payload.commence_time) !== fixedTime(game.providerStart)) {
    throw new Error('NBA_PROVIDER_RECEIPT_IDENTITY_INVALID');
  }
  const presentMarkets = new Set();
  for (const bookmaker of payload.bookmakers ?? []) {
    for (const market of bookmaker.markets ?? []) {
      if (!allowedMarketKeys.has(market.key) || !plan.markets.includes(market.key)) throw new Error('NBA_PROVIDER_MARKET_OUT_OF_SCOPE');
      const marketName = Object.keys(providerMarket).find(name => providerMarket[name] === market.key);
      presentMarkets.add(market.key);
      for (const outcome of market.outcomes ?? []) {
        if (!['Over', 'Under'].includes(outcome.name) || typeof outcome.description !== 'string'
          || !Number.isFinite(outcome.point) || !Number.isInteger(outcome.price)) continue;
        const key = [game.gameId, normalize(outcome.description), marketName, outcome.point].join('|');
        if (!quoteGroups.has(key)) quoteGroups.set(key, { gameId: game.gameId, player: outcome.description,
          market: marketName, line: outcome.point, quotes: [] });
        quoteGroups.get(key).quotes.push({ book: bookmaker.title, bookKey: bookmaker.key,
          side: outcome.name, price: outcome.price, lastUpdated: market.last_update ?? null });
      }
    }
  }
  receipts.push({ eventId: game.eventId, gameId: game.gameId, httpStatus: receipt.httpStatus,
    actualCredits: receipt.actualCredits, observedAt: receipt.observedAt, bodySha256: receipt.bodySha256,
    bookmakerCount: (payload.bookmakers ?? []).length, returnedMarkets: [...presentMarkets].sort(),
    outcomeCount: (payload.bookmakers ?? []).reduce((count, book) => count
      + (book.markets ?? []).reduce((total, market) => total + (market.outcomes ?? []).length, 0), 0) });
}

function officialStatus(candidate) {
  return { status: 'UNKNOWN_UNVERIFIED_SOURCE',
    reason: 'An offline overlay and matching PDF hash do not authenticate the source or its player designations.',
    reportTime: injuryOverlay.reportTime ?? null, sourceSha256: injuryOverlay.sourceSha256 ?? null,
    sourceUrl: injuryOverlay.sourceUrl ?? null, team: candidate.team ?? null, directlyReported: false };
}

function officialProjectedLineup(candidate) {
  const snapshot = injuryOverlay.projectedLineups;
  const entry = snapshot?.[candidate.gameId]?.find(item => normalize(item.name) === normalize(candidate.playerName));
  return entry ? { status: 'PROJECTED_STARTER_LISTED', position: entry.position, nbaPlayerId: entry.nbaPlayerId,
    observedAt: snapshot.observedAt, sourceUrl: snapshot.sourceUrl, limitation: snapshot.limitation }
    : { status: 'NOT_LISTED_IN_PARTIAL_PROJECTION', position: null, nbaPlayerId: null,
      observedAt: snapshot?.observedAt ?? null, sourceUrl: snapshot?.sourceUrl ?? null,
      limitation: snapshot?.limitation ?? 'No official projection snapshot available.' };
}

function summarizeHistory(proofInput, market) {
  const targetTime = fixedTime(proofInput.targetTipoff);
  const statValue = log => getNBAHistoricalValue(market, log.stats ?? {});
  const valid = (proofInput.observations ?? []).map(item => item.log).filter(log => log
    && fixedTime(log.date) !== null && fixedTime(log.date) < targetTime
    && String(log.gameId) !== String(proofInput.targetGameId)
    && Number.isFinite(statValue(log)) && Number.isFinite(log.stats?.minutes))
    .sort((left, right) => fixedTime(right.date) - fixedTime(left.date));
  const last5 = valid.slice(0, 5);
  const last10 = valid.slice(0, 10);
  const minutes5 = last5.map(log => log.stats.minutes);
  const stats5 = last5.map(statValue);
  const stats10 = last10.map(statValue);
  const shotVolumes = last5.map(log => ({ date: log.date, fga: log.stats.fieldGoalsAttempted ?? null,
    fta: log.stats.freeThrowsAttempted ?? null, threePointAttempts: log.stats.threePointFieldGoalsAttempted ?? null,
    turnovers: log.stats.turnovers ?? null }));
  return {
    source: 'ESPN game summaries embedded in the model proof; captured schedule is bounded and not independently authenticated.',
    capturedLast5: last5.map(log => ({ date: log.date, gameId: log.gameId, stat: statValue(log), minutes: log.stats.minutes })),
    capturedLast10: last10.map(log => ({ date: log.date, gameId: log.gameId, stat: statValue(log), minutes: log.stats.minutes })),
    last5StatMean: average(stats5), last10StatMean: average(stats10),
    last10StatStdDev: stats10.length > 1 ? round(Math.sqrt(stats10.reduce((sum, value) => sum
      + (value - stats10.reduce((total, sample) => total + sample, 0) / stats10.length) ** 2, 0) / (stats10.length - 1))) : null,
    last5MinutesMean: average(minutes5),
    last5PerMinute: minutes5.reduce((sum, value) => sum + value, 0) > 0
      ? round(stats5.reduce((sum, value) => sum + value, 0) / minutes5.reduce((sum, value) => sum + value, 0)) : null,
    last5ObservedRange: stats5.length ? { min: Math.min(...stats5), max: Math.max(...stats5) } : null,
    shotVolumeProxiesLast5: shotVolumes,
  };
}

function summarizeOpponent(proofInput, market) {
  const evidence = proofInput.researchContext?.evidence ?? [];
  const allowed = evidence.find(item => item.id === `opponent.allowed.${market}`);
  const pace = evidence.find(item => item.id === 'opponent.paceEstimate');
  const scheme = evidence.find(item => item.id === 'opponent.defensiveScheme');
  const allowedValue = allowed?.value;
  const paceValue = pace?.value;
  return {
    opponentTeamId: proofInput.researchContext?.sections?.opponent?.opponentTeamId ?? null,
    opponentAllowed: allowedValue ? { mean: round(allowedValue.mean), median: round(allowedValue.median),
      units: allowed.units, sampleSize: allowedValue.n, reliability: allowed.reliability, caveat: allowed.detail } : null,
    paceProxy: paceValue ? { mean: round(paceValue.mean), units: pace.units, sampleSize: paceValue.n,
      reliability: pace.reliability, caveat: pace.detail } : null,
    defensiveScheme: scheme?.value ?? null,
    defensiveSchemeNote: scheme?.detail ?? 'No verified coverage scheme or assigned defender in the research snapshot.',
  };
}

function summarizeSchedule(proofInput) {
  const sections = proofInput.researchContext?.sections ?? {};
  const evidence = proofInput.researchContext?.evidence ?? [];
  const rest = evidence.find(item => item.id === 'schedule.rest');
  const travel = evidence.find(item => item.id === 'schedule.travel');
  const homeAway = evidence.find(item => item.id === 'schedule.homeAway');
  const restValue = rest?.value;
  const travelValue = travel?.value;
  return {
    homeAway: homeAway?.value?.designated ?? sections.schedule?.homeAway ?? 'UNKNOWN',
    neutralSite: homeAway?.value?.neutralSite ?? null,
    rest: restValue ? { backToBack: restValue.backToBack, hoursBetweenScheduledStarts: round(restValue.hoursBetweenScheduledStarts),
      interveningDays: restValue.interveningDays, previousCompletedByCutoff: restValue.previousCompletedByCutoff,
      previousGameId: restValue.previousGameId, densityIncludingTarget: restValue.densityIncludingTarget,
      reliability: rest.reliability, caveat: rest.detail } : null,
    venueSequence: travelValue ? { changedVenue: travelValue.changedVenue, priorGameId: travelValue.priorGameId,
      priorVenueId: travelValue.priorVenueId, targetVenueId: travelValue.targetVenueId,
      reliability: travel.reliability, caveat: travel.detail } : null,
  };
}

function bestQuote(quotes, side) {
  const options = quotes.filter(quote => quote.side === side);
  if (!options.length) return null;
  options.sort((left, right) => right.price - left.price
    || String(right.lastUpdated ?? '').localeCompare(String(left.lastUpdated ?? '')));
  const chosen = options[0];
  return { book: chosen.book, bookKey: chosen.bookKey, americanPrice: chosen.price,
    displayPrice: priceText(chosen.price), lastUpdated: chosen.lastUpdated };
}

const cards = [];
const quoteGroupValues = [...quoteGroups.values()];
for (const candidate of candidates) {
  const game = gameById.get(candidate.gameId);
  if (!game) throw new Error('NBA_CANDIDATE_GAME_NOT_IN_PLAN');
  for (const market of Object.keys(providerMarket).filter(name => plan.markets.includes(providerMarket[name]))) {
    const marketResearch = candidate.unpricedMarkets?.[market];
    if (!marketResearch?.proof?.inputBase64) continue;
    const inputBytes = Buffer.from(marketResearch.proof.inputBase64, 'base64');
    const outputBytes = Buffer.from(marketResearch.proof.outputBase64, 'base64');
    if (digest(inputBytes) !== marketResearch.proof.inputSha256 || digest(outputBytes) !== marketResearch.proof.outputSha256) {
      throw new Error('NBA_MODEL_PROOF_HASH_INVALID');
    }
    const proofInput = JSON.parse(inputBytes.toString('utf8'));
    const modelOutput = JSON.parse(outputBytes.toString('utf8'));
    if (String(proofInput.targetGameId) !== String(candidate.gameId) || Number(proofInput.playerId) !== Number(candidate.playerId)
      || proofInput.teamId !== candidate.teamId || proofInput.playerName !== candidate.playerName
      || fixedTime(proofInput.targetTipoff) !== fixedTime(game.scheduledStart)
      || proofInput.market !== market || modelOutput.expectedStat !== marketResearch.output.expectedStat) {
      throw new Error('NBA_MODEL_PROOF_IDENTITY_INVALID');
    }
    const replay = predictNBAMarket(proofInput);
    const replayFields = ['modelVersion', 'validationStatus', 'playerId', 'playerName', 'market', 'expectedMinutes',
      'minutesUncertainty', 'expectedStat', 'statUncertainty', 'sampleSize', 'availableSampleSize', 'reliability',
      'reasons', 'probabilities', 'expectedValuePercent', 'directionalEdge', 'quoteStatus', 'eligibleForReview'];
    if (replayFields.some(field => JSON.stringify(replay[field]) !== JSON.stringify(modelOutput[field]))) {
      throw new Error('NBA_MODEL_ENGINE_REPLAY_MISMATCH');
    }
    const projection = Number.isFinite(modelOutput.expectedStat) ? modelOutput.expectedStat : null;
    const matching = quoteGroupValues.filter(group => group.gameId === candidate.gameId
      && normalize(group.player) === normalize(candidate.playerName) && group.market === market);
    const lineGroups = matching.map(group => {
      const quotes = group.quotes;
      const uniqueBooks = new Set(quotes.map(quote => quote.bookKey));
      return { line: group.line, bookCount: uniqueBooks.size, quoteSideCount: quotes.length,
        bestOver: bestQuote(quotes, 'Over'), bestUnder: bestQuote(quotes, 'Under'),
        quotes: [...quotes].sort((left, right) => left.book.localeCompare(right.book)
          || left.side.localeCompare(right.side) || right.price - left.price),
        lastUpdated: quotes.map(quote => quote.lastUpdated).filter(Boolean).sort().at(-1) ?? null };
    }).sort((left, right) => projection === null ? left.line - right.line
      : Math.abs(left.line - projection) - Math.abs(right.line - projection));
    if (!lineGroups.length) continue;
    const modelEvaluations = lineGroups.flatMap(line => line.quotes.map(quote => {
      const direction = quote.side.toLowerCase();
      const opposite = line.quotes.find(item => item.bookKey === quote.bookKey && item.side !== quote.side
        && item.lastUpdated === quote.lastUpdated);
      const prediction = predictNBAMarket({ ...proofInput, line: line.line, direction,
        americanOdds: quote.price, sportsbook: quote.bookKey, quoteTimestamp: quote.lastUpdated,
        evaluatedAt: new Date().toISOString(), oppositeQuote: opposite ? { market, line: line.line,
          direction: opposite.side.toLowerCase(), americanOdds: opposite.price, sportsbook: opposite.bookKey,
          quoteTimestamp: opposite.lastUpdated } : null });
      return { line: line.line, book: quote.book, bookKey: quote.bookKey, side: quote.side,
        quoteTimestamp: quote.lastUpdated, quoteStatus: prediction.quoteStatus,
        estimatedProbability: prediction.probabilities?.[direction] ?? null,
        expectedValuePercent: prediction.expectedValuePercent,
        edge: prediction.directionalEdge,
        modelVersion: prediction.modelVersion,
        validationStatus: prediction.validationStatus,
        reliability: prediction.reliability,
        confidenceTier: null,
        qualification: 'RESEARCH_ONLY_UNVALIDATED',
        eligibleForReview: prediction.eligibleForReview };
    }));
    const primary = lineGroups[0];
    const gap = projection === null ? null : round(projection - primary.line);
    const indicatedSide = gap === null || gap === 0 ? null : gap > 0 ? 'Over' : 'Under';
    const status = officialStatus(candidate);
    const projectedLineup = officialProjectedLineup(candidate);
    const directTeammateAbsences = [];
    const rotation = proofInput.researchContext?.sections?.rotation ?? {};
    const injuryNetwork = proofInput.researchContext?.sections?.injuryNetwork?.edges ?? [];
    const matchedTeammateSamples = injuryNetwork.reduce((sum, edge) => sum
      + (edge.cohorts?.with?.length ?? 0) + (edge.cohorts?.without?.length ?? 0), 0);
    const recent = summarizeHistory(proofInput, market);
    for (const line of lineGroups) {
      line.projectionGap = projection === null ? null : round(projection - line.line);
      line.capturedLast5OverCount = recent.capturedLast5.filter(item => item.stat > line.line).length;
      line.capturedLast5UnderCount = recent.capturedLast5.filter(item => item.stat < line.line).length;
      line.capturedLast10OverCount = recent.capturedLast10.filter(item => item.stat > line.line).length;
      line.capturedLast10UnderCount = recent.capturedLast10.filter(item => item.stat < line.line).length;
      line.isAtOrBelowCapturedLast5Mean = recent.last5StatMean !== null && line.line <= recent.last5StatMean;
      line.isAtOrBelowCapturedLast10Mean = recent.last10StatMean !== null && line.line <= recent.last10StatMean;
    }
    const opponent = summarizeOpponent(proofInput, market);
    const schedule = summarizeSchedule(proofInput);
    const risks = [
      `V1 remains ${modelOutput.validationStatus ?? 'UNVALIDATED'}; any probability or EV estimate is research-only.`,
      `Official availability: ${status.status}${status.reason ? ` (${status.reason})` : ''}.`,
      `Current starter is ${rotation.currentStarter ?? 'UNKNOWN'}; restriction is ${rotation.restriction ?? 'UNKNOWN'}.`,
      `Projection reliability is ${modelOutput.reliability ?? 'UNKNOWN'}; reasons: ${(modelOutput.reasons ?? []).join(', ') || 'none recorded'}.`,
      `Recent summaries are bounded captured ESPN data; proof states ${proofInput.researchContext?.coverage?.missing?.join('; ') || 'no explicit coverage caveat'}.`,
      matchedTeammateSamples ? `Teammate-conditioned samples: ${matchedTeammateSamples}; not a causal usage estimate.`
        : 'No matched with/without teammate-availability samples; do not infer usage redistribution.',
      `Defensive scheme/assignment: ${opponent.defensiveScheme ?? 'UNKNOWN'}.`,
      schedule.rest ? `Schedule-derived rest is not player fatigue: ${schedule.rest.caveat}` : 'Schedule/rest evidence unavailable.',
      schedule.venueSequence ? `Travel itinerary is incomplete: ${schedule.venueSequence.caveat}` : 'Venue sequence evidence unavailable.',
    ];
    const support = [];
    if (gap !== null) support.push(`V1 projection ${round(projection)} vs nearest quoted line ${primary.line} (${gap > 0 ? '+' : ''}${gap}); descriptive gap only.`);
    if (recent.last5StatMean !== null) support.push(`Captured L5 mean ${recent.last5StatMean} ${market}; L5 observed range ${recent.last5ObservedRange.min}-${recent.last5ObservedRange.max}.`);
    if (recent.last10StatMean !== null) support.push(`Captured L10 mean ${recent.last10StatMean} ${market}.`);
    if (recent.last5MinutesMean !== null) support.push(`Captured L5 minutes mean ${recent.last5MinutesMean}; model expected ${round(modelOutput.expectedMinutes)} minutes.`);
    if (opponent.opponentAllowed) support.push(`Opponent allowed-stat descriptive mean ${opponent.opponentAllowed.mean} ${opponent.opponentAllowed.units} over ${opponent.opponentAllowed.sampleSize} team games (${opponent.opponentAllowed.reliability}); not position-specific or schedule-adjusted.`);
    if (opponent.paceProxy) support.push(`Opponent pace proxy ${opponent.paceProxy.mean} ${opponent.paceProxy.units} over ${opponent.paceProxy.sampleSize} games (${opponent.paceProxy.reliability}); not official pace or expected game total.`);
    if (schedule.rest) support.push(`Scheduled rest: ${schedule.rest.backToBack ? 'back-to-back' : `${schedule.rest.interveningDays} intervening day(s)`}; ${schedule.rest.hoursBetweenScheduledStarts} hours between scheduled starts, prior game completed by cutoff ${schedule.rest.previousCompletedByCutoff}. This is schedule evidence, not fatigue measurement.`);
    if (directTeammateAbsences.length) support.push(`Official report lists teammate absences: ${directTeammateAbsences.map(player => `${player.player} OUT`).join(', ')}; effect on this player is unquantified.`);
    const eligibility = status.status === 'OUT' ? 'EXCLUDE_OFFICIAL_OUT'
      : status.status === 'QUESTIONABLE' ? 'HOLD_QUESTIONABLE'
        : status.status.startsWith('UNKNOWN') ? 'HOLD_AVAILABILITY_UNKNOWN'
          : modelOutput.reliability === 'UNRELIABLE' ? 'HOLD_MODEL_UNRELIABLE' : 'CONDITIONAL_RESEARCH_ONLY';
    cards.push({ gameId: candidate.gameId, matchup: `${game.away} at ${game.home}`, providerEventId: game.eventId,
      playerId: candidate.playerId, player: candidate.playerName, teamId: candidate.teamId, market,
      lineMenu: lineGroups, nearestLine: primary.line, nearestLineBestOver: primary.bestOver,
      nearestLineBestUnder: primary.bestUnder, nearestLineBookCount: primary.bookCount,
      projection: projection === null ? null : round(projection), projectionMinutes: round(modelOutput.expectedMinutes),
      projectionPerMinute: Number.isFinite(modelOutput.expectedMinutes) && modelOutput.expectedMinutes > 0 && projection !== null
        ? round(projection / modelOutput.expectedMinutes) : null,
      modelUncertainty: { stat: Number.isFinite(modelOutput.statUncertainty) ? round(modelOutput.statUncertainty) : null,
        minutes: Number.isFinite(modelOutput.minutesUncertainty) ? round(modelOutput.minutesUncertainty) : null,
        capturedLast10SampleStdDev: recent.last10StatStdDev,
        interpretation: 'Model uncertainty and captured-sample spread are descriptive, uncalibrated, and not a predictive interval.' },
      projectionReliability: modelOutput.reliability ?? 'UNKNOWN', sampleSize: modelOutput.sampleSize ?? null,
      projectionLineGap: gap, projectionIndicatedSide: indicatedSide,
      recentHistory: recent, recentVolumeIsProxy: true,
      officialAvailability: { ...status, validUntil: new Date(Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart))).toISOString() },
      automatedAvailability: proofInput.injury ?? 'UNKNOWN',
      officialProjectedLineup: projectedLineup,
      recentRole: rotation.recentRole ?? 'UNKNOWN', currentStarter: rotation.currentStarter ?? 'UNKNOWN',
      minutesRestriction: rotation.restriction ?? 'UNKNOWN', playedGames: rotation.playedGames ?? null,
      dnpGames: rotation.dnpGames ?? null, missingGames: rotation.missingGames ?? null,
      directTeammateAbsences, teammateConditionedMatchedSamples: matchedTeammateSamples,
      opponentEvidence: opponent, scheduleEvidence: schedule, supportingEvidence: support, opposingEvidence: risks,
      modelEvaluations, qualification: 'RESEARCH_ONLY_UNVALIDATED_ENGINE_ESTIMATES', rankingStatus: eligibility,
      confidenceTier: null, lowThresholdLabel: 'LOW_THRESHOLD_RULE_NOT_CONFIGURED',
      quoteRegionsRequested: plan.regions, bookmakerRegionAttribution: 'Provider response does not label each quote by requested region.',
      priceSourceObservedAt: receipts.find(receipt => receipt.eventId === game.eventId)?.observedAt ?? null });
  }
}

const experimentalByMarket = Object.fromEntries(canonicalMarkets.map(market => {
  const evaluations = cards.filter(card => card.market === market).flatMap(card => card.modelEvaluations
    .map(evaluation => ({ ...evaluation, player: card.player, matchup: card.matchup, gameId: card.gameId })));
  return [market, {
    byProbability: evaluations.filter(item => item.estimatedProbability !== null)
      .sort((left, right) => right.estimatedProbability - left.estimatedProbability),
    byExpectedValue: evaluations.filter(item => item.expectedValuePercent !== null)
      .sort((left, right) => right.expectedValuePercent - left.expectedValuePercent),
    qualified: [],
  }];
}));
const rankedByMarket = Object.fromEntries(canonicalMarkets.map(market => [market, []]));
const coverage = Object.fromEntries(canonicalMarkets.map(market => [market, {
  finiteProjections: candidates.filter(candidate => Number.isFinite(candidate.unpricedMarkets?.[market]?.output?.expectedStat)).length,
  quotedCards: cards.filter(card => card.market === market).length,
  engineEvaluations: cards.filter(card => card.market === market).reduce((sum, card) => sum + card.modelEvaluations.length, 0),
  qualifiedRecommendations: 0,
}]));
const output = { generatedAt: new Date().toISOString(), researchOnly: true, v1: 'UNVALIDATED',
  lineAndReceiptSource: 'Supplied event-specific response bodies are hash-checked; offline origin is not authenticated.',
  planSha256: plan.planSha256, approvalScopeSha256: plan.approvalScope.scopeSha256,
  injuryReport: { reportTime: injuryOverlay.reportTime, sourceUrl: injuryOverlay.sourceUrl, sourceSha256: injuryPdfSha },
  receipts, candidateCount: candidates.length, coverage,
  rankingMethod: 'No qualified ranks: NBA_MODEL_V1 remains UNVALIDATED. Experimental engine evaluations are separately sorted by model probability and expected value for research inspection only; they are not picks, confidence, or authorized value rankings.',
  experimentalByMarket,
  bestValueResearchByMarket: Object.fromEntries(canonicalMarkets.map(market => [market, experimentalByMarket[market].byExpectedValue])),
  lowThresholdResearch: { label: 'LOW THRESHOLD', status: 'UNAVAILABLE_RULE_NOT_APPROVED', opportunities: [] },
  caveats: ['Offline injury overlays are not authenticated; all player availability remains unknown.',
    'Current starter confirmation and minutes restrictions are unknown for the automated candidate set.',
    'Engine probabilities and expected value are recomputed from proof inputs and authentic quotes but remain UNVALIDATED research; no card is qualified as a pick.',
    'No qualified ranking is published; every matched book line and best same-line Over/Under quote is retained on each card.',
    'Recent windows are captured ESPN summaries, not complete independently authenticated player logs.',
    'Market quotes are not attributed to a specific one of the requested regions because provider payloads omit that per-quote label.',
    'Opponent-allowed values are team-level descriptive samples, not position-specific or schedule-adjusted defense; pace is a low-reliability box-score proxy.',
    'No defensive scheme, assignment, official usage rate, or causal teammate-absence effect is available.'],
  rankedByMarket, allPricedResearchCards: cards };

const reportsDir = path.resolve('reports');
await mkdir(reportsDir, { recursive: true });
const reportBase = `AGENT_3A_NBA_PRICED_CANDIDATES_${plan.slateDate}`;
await writeFile(path.join(reportsDir, `${reportBase}.json`), `${JSON.stringify(output, null, 2)}\n`, { mode: 0o600, flag: 'wx' });

const lines = [`# NBA Priced Research Candidates - ${plan.slateDate}`, '',
  `Generated ${output.generatedAt}. Research only; V1 is ${output.v1}. Quote-specific probability and EV fields are unvalidated engine estimates; no qualified picks or confidence tiers are produced.`, '',
  `Verified receipts: ${receipts.length} events, ${receipts.reduce((sum, receipt) => sum + receipt.actualCredits, 0)} credits total; all raw response hashes and event identities validated.`, '',
  `Candidate-market coverage: ${Object.entries(coverage).map(([market, value]) => `${market} ${value.quotedCards} quoted / ${value.finiteProjections} finite projections`).join('; ')}.`, '',
  `No qualified ranking is available. The experimental sections sort existing-engine estimates by probability and EV, but these remain unvalidated research.`, ''];
for (const market of canonicalMarkets) {
  lines.push(`## ${market[0].toUpperCase()}${market.slice(1)}`, '');
  if (!rankedByMarket[market].length) { lines.push('No directly reported available/probable research candidates with usable projections and authentic lines.', ''); continue; }
  lines.push('| Rank | Candidate / matchup | V1 projection | Captured L5 / minutes | Nearest line | Best Over | Best Under | Gap | Official status / role | Main risk |');
  lines.push('| ---: | --- | ---: | --- | ---: | --- | --- | ---: | --- | --- |');
  for (const card of rankedByMarket[market].slice(0, 10)) {
    const over = card.nearestLineBestOver ? `${card.nearestLineBestOver.displayPrice} ${card.nearestLineBestOver.book}` : 'n/a';
    const under = card.nearestLineBestUnder ? `${card.nearestLineBestUnder.displayPrice} ${card.nearestLineBestUnder.book}` : 'n/a';
    const history = `${card.recentHistory.last5StatMean ?? 'n/a'} / ${card.recentHistory.last5MinutesMean ?? 'n/a'}m`;
    const risk = card.projectionReliability + '; starter unknown';
    lines.push(`| ${card.rank} | ${card.player}, ${card.matchup} | ${card.projection} | ${history} | ${card.nearestLine} | ${over} | ${under} | ${card.projectionLineGap > 0 ? '+' : ''}${card.projectionLineGap} | ${card.officialAvailability.status}; ${card.recentRole} | ${risk} |`);
  }
  lines.push('');
}
lines.push('## Availability Holds', '',
  `All other quoted cards remain in the JSON file but are unranked: OUT, QUESTIONABLE, not listed on a submitted team report, or unknown because a team did not submit. Report time: ${injuryReportTimeLabel}.`, '',
  injuryOverlay.projectedLineups?.observedAt
    ? `NBA.com projected lineup snapshot observed ${new Date(injuryOverlay.projectedLineups.observedAt).toISOString()}: ${Object.values(injuryOverlay.projectedLineups).filter(Array.isArray).flat().length} player entries. These are projected only and do not establish complete or confirmed starters.`
    : 'No projected lineup snapshot was supplied; starters remain unknown.', '',
  '## Evidence Limits', '', ...output.caveats.map(item => `- ${item}`), '');
await writeFile(path.join(reportsDir, `${reportBase}.md`), `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
console.log(JSON.stringify({ status: 'CARDS_BUILT', markdown: path.join(reportsDir, `${reportBase}.md`),
  json: path.join(reportsDir, `${reportBase}.json`), candidateCount: candidates.length,
  cardCount: cards.length, coverage, rankedCounts: Object.fromEntries(Object.entries(rankedByMarket).map(([key, value]) => [key, value.length])),
  credentialsStored: false }, null, 2));
