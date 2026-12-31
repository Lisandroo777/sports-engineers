import { isNBAPublicationEligible, nbaPublicationEligibility } from '../../publication';
import { NBA_RESEARCH_QUOTE_MAX_AGE_MS, nbaResearchRankingSummary, researchRankingExclusionsAt } from '../../researchRankings';
import { buildPickPresentation, type PickPresentationInput, type PresentationEvidence, type PresentationSort } from '../../presentation';
import { classifyPickTier } from '../../../ai/agent/pickTiers';
import type { ResearchSession, ResearchCandidateRecord } from '../../../ai/agent/session';
import { classifyGameRecommendation } from './recommendations';
import type { NBACandidate } from '../../../finder/nbaEngine';
import type { NBAEvidence } from '../../context/types';
import type { NBAMatchup, PickPresentation, PresentedPick } from '../../presentation/types';
import type { NBASeasonalResearchEvidence } from '../../seasonalResearch';
import { hasVerifiedObservedRole } from '../../presentation/researchEvidence';
import { NBA_MINIMUM_STAT_GAMES } from '../historyCoverage';
import { nbaResearchIdentityExclusions } from '../../evidenceCandidates';
import { createHash } from 'node:crypto';
import { espnNBASiteFetch } from '../../client';
import { resolveNBAMatchup, unresolvedNBAMatchup, type NBAMatchupReceipt, type NBAMatchupSchedule } from '../../presentation/matchup';
import type { NBASeasonPhase } from '../../presentation/types';
import { nbaProvisionalEstimateFromRecord } from '../../provisionalEstimates';
import { bestNBASportsbookSelections, isAllowedNBAAmericanOdds } from '../../researchMarkets';

const GAME_PROVIDER_PROOF_MISSING = 'Authenticated provider-event receipt binding unavailable.';

export async function loadNBAEvidenceMatchups(session: ResearchSession,
  events: readonly { id: string; homeTeam: string; awayTeam: string; commenceTime: string }[] = [], now = Date.now()) {
  const result = new Map<string, NBAMatchup>();
  const phases = new Map<string, NBASeasonPhase>();
  const observedAt = new Date(now).toISOString();
  const receipt = (path: string, data: unknown): NBAMatchupReceipt => {
    const body = JSON.stringify(data);
    return { url: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/${path}`, observedAt,
      body, sha256: createHash('sha256').update(body).digest('hex') };
  };
  const replayableCandidates = session.candidates.filter(record => record.playerId != null && record.team
    && record.nbaProjectionInput && record.nbaPrediction);
  const playerProps = (session.nbaPresentationResearch ?? []).filter(input => input.subject.kind === 'PLAYER_PROP');
  const hasPlayerCandidates = session.candidates.some(record => record.playerId != null && record.team) || playerProps.length > 0;
  // Plain events carry no authenticated provider receipt. Do not issue game-line
  // proofs from them; player identity resolution remains a separate path.
  if (!hasPlayerCandidates || (!events.length && !replayableCandidates.length)) return { matchups: result, phases };
  const scoreboard = await espnNBASiteFetch<{ events?: Array<{ id: string; date: string; season?: { type?: number; name?: string }; week?: { text?: string };
    competitions?: Array<{ competitors?: Array<{ homeAway: string; team: { id: string; displayName: string } }> }> }> }>(
    'scoreboard', { dates: session.date.replaceAll('-', '') }, 300).catch(() => null);
  if (!scoreboard) return { matchups: result, phases };
  const schedules: NBAMatchupSchedule[] = (scoreboard.events ?? []).flatMap(event => {
    const competitors = event.competitions?.[0]?.competitors ?? [];
    const home = competitors.find(team => team.homeAway === 'home')?.team;
    const away = competitors.find(team => team.homeAway === 'away')?.team;
    return home && away && Date.parse(event.date) > now ? [{ espnGameId: event.id, scheduledTipoffUTC: new Date(event.date).toISOString(),
      home: { id: Number(home.id), name: home.displayName }, away: { id: Number(away.id), name: away.displayName },
      receipt: receipt('scoreboard', scoreboard) }] : [];
  });
  const phaseFor = (gameId: string): NBASeasonPhase => {
    const event = scoreboard.events?.find(entry => entry.id === gameId);
    const metadata = `${event?.season?.name ?? ''} ${event?.week?.text ?? ''}`;
    return event?.season?.type === 1 || /preseason/i.test(metadata) ? 'PRESEASON'
      : /play.?in/i.test(metadata) ? 'PLAY_IN' : event?.season?.type === 3 || /postseason|playoffs/i.test(metadata) ? 'POSTSEASON'
        : event?.season?.type === 2 || /regular/i.test(metadata) ? 'REGULAR' : 'UNKNOWN';
  };
  const rosters = new Map<number, Promise<unknown>>();
  const rows = [...session.candidates.filter(record => record.playerId != null && record.team).map(record => ({ candidateId: record.candidateId, gameId: record.gameId ?? '',
    playerId: record.playerId, teamId: record.teamId, team: record.team, opponent: record.opponent, providerId: record.eventId })),
  ...playerProps.flatMap(input => input.subject.kind === 'PLAYER_PROP' ? [{ candidateId: input.candidateId,
    gameId: input.subject.gameId, playerId: input.subject.player.id, teamId: null,
    team: input.subject.player.team, opponent: input.researchCandidate?.opponent ?? null, providerId: input.subject.gameId }] : [])];
  await Promise.all(rows.map(async row => {
    if (row.playerId == null || !row.team) return;
    const provider = events.filter(event => event.id === row.providerId || event.id === row.gameId);
    const matches = schedules.filter(schedule => schedule.espnGameId === row.gameId
      || provider.length === 1 && provider[0].homeTeam === schedule.home.name && provider[0].awayTeam === schedule.away.name
        && Math.abs(Date.parse(provider[0].commenceTime) - Date.parse(schedule.scheduledTipoffUTC)) <= 15 * 60000);
    if (matches.length !== 1) return;
    const schedule = matches[0];
    const team = [schedule.home, schedule.away].find(team => team.name === row.team && (row.teamId == null || row.teamId === team.id));
    const opponent = team?.id === schedule.home.id ? schedule.away : schedule.home;
    if (!team || row.opponent != null && row.opponent !== opponent.name) return;
    if (!rosters.has(team.id)) rosters.set(team.id, espnNBASiteFetch(`teams/${team.id}/roster`, {}, 300).catch(() => null));
    const roster = await rosters.get(team.id)!;
    if (!roster) return;
    const boundProvider = provider.length === 1 ? provider[0] : null;
    const proof = resolveNBAMatchup({ kind: 'PLAYER_PROP', espnGameId: schedule.espnGameId, schedules,
      ...(boundProvider ? { providerEventId: boundProvider.id, providerEvents: [{ providerEventId: boundProvider.id,
        scheduledTipoffUTC: boundProvider.commenceTime, homeTeamId: schedule.home.id, awayTeamId: schedule.away.id }] } : {}),
      playerId: row.playerId, playerTeamFacts: [{ playerId: row.playerId, teamId: team.id, knownAt: observedAt,
        validFromUTC: observedAt, validUntilUTC: new Date(Date.parse(schedule.scheduledTipoffUTC) + 1).toISOString(),
        receipt: receipt(`teams/${team.id}/roster`, roster) }] });
    result.set(row.candidateId, proof);
    if (proof.status === 'VERIFIED') {
      phases.set(row.candidateId, phaseFor(schedule.espnGameId));
    }
  }));
  return { matchups: result, phases };
}

function seasonalResearch(record: ResearchCandidateRecord) {
  const seasonal = record.nbaSeasonalResearch ?? record.nbaSeasonalAnalysis?.seasonalEvidence;
  return seasonal && (seasonal.currentGames < 10 && seasonal.currentGames + seasonal.priorGames > 0
    || (record.nbaPrediction?.sampleSize ?? 0) < 10 || record.nbaPrediction?.expectedStat == null
    || record.nbaPrediction.statUncertainty == null) ? seasonal : null;
}

function seasonalQuality(seasonal: NBASeasonalResearchEvidence) {
  const observations = seasonal.provenance.records.flatMap(cohort => cohort.observations);
  const mass = observations.reduce((sum, observation) => sum + observation.weight, 0);
  const squares = observations.reduce((sum, observation) => sum + observation.weight ** 2, 0);
  const countsMatch = (['CURRENT', 'PRIOR_BASELINE'] as const).every(cohort => {
    const records = seasonal.provenance.records.filter(record => record.cohort === cohort);
    const expected = cohort === 'CURRENT' ? seasonal.currentGames : seasonal.priorGames;
    const weight = cohort === 'CURRENT' ? seasonal.currentWeight : seasonal.priorWeight;
    return records.every(record => record.games === record.observations.length
      && record.season === (cohort === 'CURRENT' ? seasonal.currentSeason : seasonal.priorSeason)
      && record.phase === (cohort === 'CURRENT' ? seasonal.currentPhase : seasonal.priorPhase))
      && records.reduce((sum, record) => sum + record.games, 0) === expected
      && Math.abs(records.flatMap(record => record.observations).reduce((sum, row) => sum + row.weight, 0) - weight) < 1e-6;
  });
  const valid = countsMatch && observations.every(row => Number.isFinite(row.weight) && row.weight > 0
    && Number.isFinite(row.stat) && row.stat >= 0 && Number.isFinite(row.minutes) && row.minutes >= 5
    && Number.isFinite(Date.parse(row.date)) && Date.parse(row.date) + 6 * 3600000 < Date.parse(seasonal.provenance.cutoff))
    && new Set(observations.map(row => row.gameId)).size === observations.length && Math.abs(mass - 1) < 1e-6;
  const { version, currentSeason, priorSeason, currentPhase, priorPhase, currentGames, priorGames, currentWeight,
    priorWeight, effectiveSampleSize, expectedMinutes, expectedStat, statUncertainty, eligibleForResearch, blockedReasons, limitations } = seasonal;
  const { rosterChange, coachingChange, roleStatus, injuryStatus } = seasonal.provenance;
  return { version, currentSeason, priorSeason, currentPhase, priorPhase, currentGames, priorGames, currentWeight,
    priorWeight, effectiveSampleSize, expectedMinutes, expectedStat, statUncertainty, eligibleForResearch,
    contextAsOf: seasonal.provenance.contextAsOf, eligibilityProof: seasonal.eligibilityProof,
    blockedReasons: [...blockedReasons], limitations: [...limitations], continuity: { rosterChange, coachingChange, roleStatus, injuryStatus },
    weightedEffectiveSampleSize: valid && squares > 0 ? mass * mass / squares : NaN };
}

function seasonalEvidence(record: ResearchCandidateRecord, seasonal: NBASeasonalResearchEvidence): PresentationEvidence[] {
  const quality = seasonalQuality(seasonal);
  const observations = seasonal.provenance.records.flatMap(cohort => cohort.observations);
  const mass = observations.reduce((sum, row) => sum + row.weight, 0);
  const hits = observations.reduce((sum, row) => sum + (record.line != null
    && (record.direction === 'over' ? row.stat > record.line : row.stat < record.line) ? row.weight : 0), 0);
  const supports = seasonal.eligibleForResearch && Number.isFinite(quality.weightedEffectiveSampleSize)
    && seasonal.expectedStat != null && record.line != null
    && (record.direction === 'over' ? seasonal.expectedStat > record.line : seasonal.expectedStat < record.line);
  return [{ id: 'seasonal.history', category: 'HISTORY', source: seasonal.provenance.source, observedAt: seasonal.provenance.cutoff,
    detail: `Seasonal weighted observations: ${seasonal.currentSeason} ${seasonal.currentPhase} n=${seasonal.currentGames}; baseline ${seasonal.priorSeason} ${seasonal.priorPhase} n=${seasonal.priorGames}; weights=${seasonal.currentWeight}/${seasonal.priorWeight}; effective N=${seasonal.effectiveSampleSize}; weighted exact-line hit mass=${mass > 0 ? hits / mass : 'unavailable'}. Caller-supplied source, not independently verified.`,
    stance: supports && hits / mass >= 0.5 ? 'SUPPORTING' : 'CONTEXT', supportable: supports && hits / mass >= 0.5 },
  { id: 'seasonal.projection', category: 'PROJECTION', source: seasonal.version, observedAt: seasonal.provenance.cutoff,
    detail: `${seasonal.version} research expectation=${seasonal.expectedStat ?? 'unavailable'}; expected minutes=${seasonal.expectedMinutes ?? 'unavailable'}; heuristic stat uncertainty=${seasonal.statUncertainty ?? 'unavailable'}. Not win probability.`,
    stance: supports ? 'SUPPORTING' : 'CONTEXT', supportable: supports }];
}

export interface NBAResearchPresentation extends PickPresentation {
  recommendedCandidateIds: string[];
  researchRankings: ReturnType<typeof nbaResearchRankingSummary>;
  researchRankingExclusions?: { candidateId: string; reasons: string[] }[];
  recommendations: PresentedPick[];
  researchedCandidates: PresentedPick[];
}

function contextEvidence(entry: NBAEvidence, asOf?: string | null): PresentationEvidence {
  const observedRole = hasVerifiedObservedRole(entry, asOf);
  const supportable = entry.state === 'AVAILABLE' && ['FACT', 'DERIVED'].includes(entry.kind)
    && entry.value != null && ['HIGH', 'MEDIUM'].includes(entry.reliability)
    && entry.sourceRefs.some(source => source.freshness === 'FRESH');
  const source = entry.sourceRefs.find(source => source.freshness === 'FRESH') ?? entry.sourceRefs[0];
  return { id: entry.id, category: entry.correlationGroup || entry.metric, source: source?.url ?? null,
    detail: observedRole ? `${entry.detail} Measured historical role supports research opportunity coverage, not the bet direction or the upcoming lineup.` : entry.detail,
    observedAt: source?.fetchedAt ?? null, supportable: supportable || observedRole,
    stance: observedRole || supportable && entry.direction === 'HELPS' ? 'SUPPORTING' : entry.direction === 'HURTS' ? 'COUNTER' : 'CONTEXT' };
}

function evidence(detail: string, index: number, category = 'RESEARCH', observedAt: string | null = null): PresentationEvidence {
  return { id: `${category}.${index}`, category, source: null, detail, observedAt, stance: category === 'RISK' ? 'COUNTER' : 'CONTEXT' };
}

function descriptiveNBAEvidence(record: ResearchCandidateRecord): PresentationEvidence[] {
  const result: PresentationEvidence[] = [];
  if (record.nbaPrediction) {
    const prediction = record.nbaPrediction;
    result.push({ id: 'history.minimum', category: 'HISTORY_COVERAGE', source: prediction.modelVersion,
      observedAt: prediction.asOf, stance: 'CONTEXT', supportable: false,
      detail: `Exact ${prediction.market} history for ${prediction.targetSeason} ${prediction.targetPhase}: ${prediction.sampleSize} stat observations; ${prediction.availableSampleSize}/${NBA_MINIMUM_STAT_GAMES} usable observations with at least five minutes; ${Math.max(0, NBA_MINIMUM_STAT_GAMES - prediction.availableSampleSize)} more required. Prior seasons do not satisfy this minimum. Model input audit, not a new source observation.` });
  }
  const seasonal = seasonalResearch(record);
  if (seasonal) result.push(...seasonalEvidence(record, seasonal));
  const history = record.nbaHistory;
  if (history) {
    for (const [name, window] of Object.entries(history.windows)) result.push(evidence(
      `${name} history: n=${window.total}; mean=${window.mean ?? 'unavailable'}; median=${window.median ?? 'unavailable'}; exact-line hit rate=${window.rate ?? 'unavailable'}.`,
      result.length, 'HISTORY'));
    for (const [venue, window] of Object.entries(history.splits ?? {})) result.push(evidence(
      `${venue} split: n=${window.total}; mean=${window.mean ?? 'unavailable'}; median=${window.median ?? 'unavailable'}; exact-line hit rate=${window.rate ?? 'unavailable'}.`,
      result.length, 'HISTORY'));
  }
  const window = history?.supported ? history.windows.season : null;
  if (!seasonal && window && window.total > 0 && window.mean != null && Number.isFinite(window.mean)
    && window.rate != null && window.rate >= 50 && record.line != null
    && (record.direction === 'over' ? window.mean > record.line : window.mean < record.line)) {
    result.push({ ...evidence(`Completed exact-line history: n=${window.total}; mean=${window.mean}; hit rate=${window.rate}.`,
      result.length, 'HISTORY'), source: 'ESPN completed game history', stance: 'SUPPORTING', supportable: true });
  }
  const prediction = seasonal ? null : record.nbaPrediction;
  if (prediction?.expectedStat != null && Number.isFinite(prediction.expectedStat) && record.line != null
    && (record.direction === 'over' ? prediction.expectedStat > record.line : prediction.expectedStat < record.line)) {
    result.push({ ...evidence(`NBA_MODEL_V1 expected stat=${prediction.expectedStat}; sample=${prediction.sampleSize}; uncertainty=${prediction.statUncertainty}.`,
      result.length, 'PROJECTION', prediction.asOf), source: prediction.modelVersion, stance: 'SUPPORTING', supportable: true });
  }
  const research = record.nbaResearchEvidence;
  if (!research) return result;
  result.push(evidence(`ESPN availability: ${research.context.availability?.status ?? 'UNKNOWN'}/${research.context.availability?.state ?? 'UNAVAILABLE'}. Observed rotation role: ${research.context.rotation?.recentRole ?? 'UNKNOWN'}; this does not confirm the next starting lineup.`,
    result.length, 'AVAILABILITY', research.context.asOf));
  for (const entry of research.context.evidence) result.push({ ...contextEvidence(entry, research.context.asOf), id: `nba.context.${entry.id}` });
  for (const report of research.intelligence.reports) result.push({ id: `nba.report.${report.claimId}`, category: report.topic,
    source: report.source.url, observedAt: report.source.fetchedAt,
    detail: `${report.verification}/${report.state}/${report.qualifier}: ${report.value}. Reported ${report.reportedAt ?? 'unknown'}; ${report.excerpt}`,
    stance: report.state === 'CONFLICTED' || report.state === 'STALE' ? 'COUNTER' : 'CONTEXT' });
  for (const [index, missing] of [...new Set([...research.context.missing, ...research.intelligence.missing])].entries()) result.push(
    evidence(missing, index, 'UNAVAILABLE'));
  return result;
}

function propInput(record: ResearchCandidateRecord, now = Date.now()): PickPresentationInput {
  const seasonal = seasonalResearch(record);
  const analysis = seasonal ? record.nbaSeasonalAnalysis : null;
  const quality = seasonal ? seasonalQuality(seasonal) : null;
  const quoteTimestamp = record.retrievedAt ?? null;
  const received = quoteTimestamp == null ? null : Date.parse(quoteTimestamp);
  const current = ['FRESH', 'LIVE'].includes(record.priceFreshness) && record.book != null && record.odds != null
    && received != null && Number.isFinite(received) && received <= now && now - received <= NBA_RESEARCH_QUOTE_MAX_AGE_MS;
  const modelCurrent = current && record.priceCurrent
    && (record.nbaPrediction?.quoteStatus == null || record.nbaPrediction.quoteStatus === 'CURRENT');
  const decision = classifyPickTier(modelCurrent ? record : { ...record, priceCurrent: false, valueQualified: false }, 'nba');
  const injuryStatuses = [record.nbaInjuryEvidence, record.nbaResearchEvidence?.context.availability?.status, seasonal?.provenance.injuryStatus];
  const official = record.nbaProjectionInput?.officialInjuryProvenance;
  const officialAt = Date.parse(official?.report.fetchedAt ?? '');
  const officialReportedAt = Date.parse(official?.report.publishedAt ?? '');
  const identityAt = Date.parse(official?.identity.fetchedAt ?? '');
  const evaluatedAt = Date.parse(record.nbaProjectionInput?.evaluatedAt ?? '');
  const officialTipoff = Date.parse(official?.tipoff ?? '');
  const officialEvidence: PresentationEvidence[] = official && official.gameId === record.gameId
    && official.playerId === record.playerId && official.teamId === record.teamId
    && official.report.provider === 'NBA' && official.identity.provider === 'ESPN'
    && /^https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf$/.test(official.report.url)
    && /^[a-f0-9]{64}$/.test(official.report.recordId ?? '') && /^[a-f0-9]{64}$/.test(official.identity.recordId ?? '')
    && [officialAt, officialReportedAt, identityAt, evaluatedAt, officialTipoff].every(Number.isFinite)
    && officialTipoff === Date.parse(record.nbaProjectionInput!.targetTipoff)
    && officialReportedAt <= officialAt && officialAt <= evaluatedAt && identityAt <= evaluatedAt
    && evaluatedAt <= now && evaluatedAt < officialTipoff && evaluatedAt - officialReportedAt < 6 * 3600000
    ? [{ id: 'official.injury', category: 'AVAILABILITY', source: official.report.url, observedAt: official.report.fetchedAt,
      detail: `Official report status: ${official.status}. Reported ${official.report.publishedAt}; report SHA-256 ${official.report.recordId}; roster SHA-256 ${official.identity.recordId}.`,
      stance: 'CONTEXT' }] : [];
  const injuryStatus = injuryStatuses.find(status => ['OUT', 'DOUBTFUL', 'MINUTES_RESTRICTED'].includes(status ?? ''))
    ?? record.nbaInjuryEvidence ?? record.nbaResearchEvidence?.context.availability?.status ?? seasonal?.provenance.injuryStatus ?? 'UNKNOWN';
  const roleStatus = record.roleContext?.status === 'MINUTES_RESTRICTED' ? 'MINUTES_RESTRICTED'
    : seasonal?.provenance.roleStatus ?? record.roleContext?.status ?? 'UNKNOWN';
  const matchingAnalysis = analysis && seasonal && analysis.candidateId === record.candidateId
    && analysis.sport === 'nba' && analysis.player === record.player && seasonal.playerId === record.playerId
    && analysis.line === record.line && analysis.direction === record.direction
    && (analysis.seasonalEvidence === seasonal || JSON.stringify(analysis.seasonalEvidence) === JSON.stringify(seasonal));
  return { publicationEligibility: nbaPublicationEligibility(seasonal?.version ?? record.nbaPrediction?.modelVersion),
    scoreSource: 'SHARED_RESEARCH_ANALYZER', quoteTimestamp,
    researchQuality: { ...(quality ? { seasonal: quality } : {}), dataQuality: seasonal ? analysis?.dataQuality ?? null : record.dataQuality,
      sampleSize: seasonal ? seasonal.currentGames + seasonal.priorGames : record.sampleSize ?? null,
      historySampleSize: seasonal ? seasonal.currentGames : record.nbaHistory?.supported ? record.nbaHistory.windows.season.total : record.nbaPrediction?.sampleSize ?? null,
      independentSignals: seasonal ? analysis?.signalsAvailable ?? null : record.signalsAvailable,
      evidenceCoverage: seasonal ? analysis?.evidenceCoverage ?? null : record.evidenceCoverage,
      trapRisk: seasonal ? analysis?.trapRisk ?? null : record.trapRisk,
      uncertainty: seasonal ? seasonal.statUncertainty : record.projectionUncertainty, roleStatus, injuryStatus,
      reasons: [...record.rejectionReasons, ...(record.roleContext?.reasons ?? []), ...(record.nbaPrediction?.reasons ?? []),
        ...(seasonal?.limitations ?? []), ...(seasonal?.blockedReasons ?? []), ...(analysis?.rejectedReasons ?? []),
        ...(seasonal && !matchingAnalysis ? ['Matching shared seasonal analysis unavailable'] : []),
        ...(record.nbaPrediction?.contextMissing ?? []),
        'Defensive scheme and individual defender matchup are not verified by the shared score.',
        'Matchup and role availability are evidence coverage signals, not measured matchup advantages.',
        ...(['UNKNOWN', 'FEED_UNAVAILABLE', 'REPORT_MISSING', 'NOT_REPORTED'].includes(injuryStatus) ? ['Player availability unverified'] : []),
        ...(roleStatus === 'UNKNOWN' ? ['Player role unverified'] : [])] },
    candidateId: record.candidateId, subject: { kind: 'PLAYER_PROP', gameId: record.gameId ?? '',
    player: { id: record.playerId, name: record.player, team: record.team },
    market: { key: record.marketKey, label: record.market, line: record.line, side: record.direction } }, tierDecision: decision,
    sportsbook: current ? record.book : null, americanOdds: current ? record.odds : null, quoteStatus: current ? 'CURRENT' : 'UNAVAILABLE',
    trueProbability: !seasonal && modelCurrent ? record.trueProbability : null, modelProbability: !seasonal && modelCurrent ? record.modelProbability : null,
    evPercent: !seasonal && modelCurrent ? record.evPercent : null,
    researchScore: seasonal ? matchingAnalysis ? analysis?.researchScore ?? null : null : current ? record.researchScore : null,
    seasonPhase: seasonal?.currentPhase ?? record.nbaPrediction?.targetPhase ?? null,
    seasonPhaseCertainty: (seasonal?.currentPhase ?? record.nbaPrediction?.targetPhase)
      && (seasonal?.currentPhase ?? record.nbaPrediction?.targetPhase) !== 'UNKNOWN' ? 'VERIFIED' : 'MISSING',
    researchEvidence: [evidence(`Original sportsbook quote: ${record.book ?? 'unavailable'}; ${record.odds ?? 'unavailable'}; quote timestamp ${record.retrievedAt ?? 'unavailable'}.`,
      0, 'VERIFIED_QUOTE', record.retrievedAt ?? null), ...officialEvidence, ...(record.nbaPrediction?.contextEvidence ?? []).map(entry => contextEvidence(entry, record.nbaResearchEvidence?.context.asOf)),
      ...record.howItLoses.map((reason, index) => evidence(reason, index, 'RISK')), ...descriptiveNBAEvidence(record)],
    missing: [...record.rejectionReasons, ...(record.nbaResearchEvidence?.context.missing ?? []),
      ...(record.nbaResearchEvidence?.intelligence.missing ?? [])] };
}

export function unclassifiedNBAPropResearch(candidates: NBACandidate[]): PickPresentationInput[] {
  return candidates.filter(candidate => candidate.playerMatch !== 'MATCHED' || !candidate.eliteAnalysis).map(candidate => {
    const current = candidate.priceTimestamp != null && Number.isFinite(Date.parse(candidate.priceTimestamp))
      && Date.parse(candidate.priceTimestamp) <= Date.now() && Date.now() - Date.parse(candidate.priceTimestamp) <= 3600000;
    return { candidateId: candidate.id, quoteTimestamp: candidate.priceTimestamp ?? null, subject: { kind: 'PLAYER_PROP', gameId: candidate.gameId,
      player: { id: candidate.playerId, name: candidate.playerName, team: candidate.team },
      market: { key: candidate.market, label: candidate.marketLabel, line: candidate.line, side: candidate.side } },
      tierDecision: null, sportsbook: current ? candidate.book : null, americanOdds: current ? candidate.oddsAmerican : null,
      quoteStatus: current ? 'CURRENT' : 'UNAVAILABLE', trueProbability: null, modelProbability: null, evPercent: null, researchScore: null,
      seasonPhase: candidate.nbaPrediction?.targetPhase ?? null, seasonPhaseCertainty: 'MISSING',
      researchEvidence: [evidence(`Player matching: ${candidate.playerMatch}. No supported qualified model output.`, 0),
        ...(candidate.researchEvidence?.context.evidence ?? []).map(entry => ({ id: `nba.context.${entry.id}`, category: entry.metric,
          source: entry.sourceRefs[0]?.url ?? null, observedAt: entry.sourceRefs[0]?.fetchedAt ?? null,
          detail: `${entry.state}: ${entry.detail}`, stance: 'CONTEXT' as const }))],
      missing: ['Verified player/model evidence incomplete'] };
  });
}

export function buildNBAResearchPresentation(session: ResearchSession, query: string, recommendedIds: string[], now = Date.now(),
  matchupByCandidateId?: ReadonlyMap<string, NBAMatchup>,
  options?: { summarizeRankings?: boolean; summarizeExclusions?: boolean; preserveBooks?: boolean }): NBAResearchPresentation {
  const mode: PresentationSort = /best\s+value|highest\s+ev/i.test(query) ? 'BEST_VALUE'
    : /most\s+likely|safest|highest\s+probability/i.test(query) ? 'MOST_LIKELY' : 'BEST';
  const firstById = <T>(records: readonly T[], id: (record: T) => string) => {
    const result = new Map<string, T>();
    for (const record of records) if (!result.has(id(record))) result.set(id(record), record);
    return result;
  };
  const candidatesById = firstById(session.candidates, record => record.candidateId);
  const researchById = firstById(session.nbaPresentationResearch ?? [], record => record.candidateId);
  const gameCandidatesById = firstById(session.gameCandidates ?? [], record => record.candidateId);
  const modeledGamesById = firstById(session.modeledGames ?? [], record => record.gameId);
  const inputs: PickPresentationInput[] = session.candidates.map(record => propInput(record, now));
  inputs.push(...(session.nbaPresentationResearch ?? []).filter(input => !candidatesById.has(input.candidateId)).map(input => {
    const stamp = input.quoteTimestamp;
    const stale = stamp == null || !Number.isFinite(Date.parse(stamp)) || Date.parse(stamp) > now
      || now - Date.parse(stamp) > NBA_RESEARCH_QUOTE_MAX_AGE_MS;
    return stale ? { ...input, americanOdds: null, sportsbook: null, quoteStatus: 'STALE', trueProbability: null,
      modelProbability: null, evPercent: null, researchScore: null } : input;
  }));
  for (const record of session.gameCandidates ?? []) {
    const decision = classifyGameRecommendation(record);
    const quote = record.quote;
    const current = now < Date.parse(quote.commenceTime) && Date.parse(quote.observedAt) <= now
      && Date.parse(quote.updatedAt) <= Date.parse(quote.observedAt) && now - Date.parse(quote.updatedAt) <= 3600000;
    inputs.push({ publicationEligibility: nbaPublicationEligibility('NBA_GAME_LINES_V1'),
      scoreSource: 'GAME_LINE_HEURISTIC', quoteTimestamp: quote.updatedAt,
      candidateId: record.candidateId, subject: { kind: 'GAME_LINE', gameId: record.gameId, home: record.home, away: record.away,
      market: { key: record.marketKey, label: record.marketKey, type: record.marketKey, line: record.line,
        selection: record.selection, team: record.selectedTeam } }, tierDecision: decision,
      sportsbook: current ? quote.sportsbook : null, americanOdds: current ? quote.americanOdds : null, quoteStatus: current ? 'CURRENT' : 'STALE',
      trueProbability: current ? record.trueProbability : null, modelProbability: current ? record.trueProbability : null,
      evPercent: current ? record.evPercent : null, researchScore: current ? record.researchScore : null,
      seasonPhase: record.projection.phase, seasonPhaseCertainty: record.availability?.phase.verified ? 'VERIFIED' : 'UNCERTAIN',
      researchEvidence: [evidence(`Original quote updated ${quote.updatedAt}; provider receipt ${quote.observedAt}.`, 0, 'VERIFIED_QUOTE', quote.observedAt),
        ...record.evidence.map((text, index) => evidence(text, index)), ...record.risks.map((text, index) => evidence(text, index, 'RISK'))],
      missing: decision.tierRequirementsFailed });
  }
  for (const game of session.modeledGames ?? []) {
    const represented = (session.gameCandidates ?? []).filter(record => record.gameId === game.gameId);
    const quotes = (game.quotes ?? []).filter(quote => !represented.some(record => JSON.stringify(record.quote) === JSON.stringify(quote)));
    for (const [index, quote] of quotes.entries()) {
      const current = now < Date.parse(quote.commenceTime) && Date.parse(quote.observedAt) <= now
        && Date.parse(quote.updatedAt) <= Date.parse(quote.observedAt) && now - Date.parse(quote.updatedAt) <= 3600000;
      inputs.push({ candidateId: `research.${game.gameId}.${index}.${quote.market}.${quote.sportsbookKey}`, subject: {
        kind: 'GAME_LINE', gameId: game.gameId, home: game.home, away: game.away,
        market: { key: quote.market, label: quote.market, type: quote.market, line: quote.line, selection: quote.selection, team: quote.team } },
        tierDecision: null, quoteTimestamp: quote.updatedAt, sportsbook: current ? quote.sportsbook : null, americanOdds: current ? quote.americanOdds : null,
        quoteStatus: current ? 'CURRENT' : 'STALE', trueProbability: null, modelProbability: null, evPercent: null, researchScore: null,
        seasonPhase: game.projection?.phase ?? game.availability?.phase.modelPhase ?? null,
        seasonPhaseCertainty: game.availability?.phase.verified ? 'VERIFIED' : 'MISSING',
        researchEvidence: [evidence(`Original quote updated ${quote.updatedAt}; provider receipt ${quote.observedAt}.`, 0, 'VERIFIED_QUOTE', quote.observedAt),
          evidence(game.reason, 0), ...(game.availability?.blockers ?? []).map((reason, ordinal) => evidence(reason, ordinal, 'RISK'))],
        missing: ['Qualified model output unavailable'] });
    }
    if (!represented.length && !quotes.length) inputs.push({ candidateId: `research.${game.gameId}`, subject: {
      kind: 'GAME_LINE', gameId: game.gameId, home: game.home, away: game.away,
      market: { key: 'TOTAL', label: 'Team research (no priced selection)', type: 'TOTAL', line: null, selection: 'OVER', team: null } },
      tierDecision: null, americanOdds: null, sportsbook: null, trueProbability: null, modelProbability: null, evPercent: null,
      researchScore: null, seasonPhase: game.projection?.phase ?? null,
      seasonPhaseCertainty: game.availability?.phase.verified ? 'VERIFIED' : 'MISSING',
      researchEvidence: [evidence(game.reason, 0), ...(game.availability?.blockers ?? []).map((reason, index) => evidence(reason, index, 'RISK'))] });
  }
  const identity = (input: PickPresentationInput) => JSON.stringify([input.subject.kind,
    input.subject.kind === 'GAME_LINE' ? [input.subject.home.name, input.subject.away.name] : input.subject.player.name,
    input.subject.market, input.sportsbook, input.americanOdds]);
  const modeledQuotes = new Set(inputs.filter(input => !input.candidateId.startsWith('provider.')).map(identity));
  const uniqueInputs = inputs.filter(input => isAllowedNBAAmericanOdds(input.americanOdds)
    && (!input.candidateId.startsWith('provider.') || !modeledQuotes.has(identity(input))))
    .map(input => {
      if (input.subject.kind === 'GAME_LINE') return { ...input,
        matchup: unresolvedNBAMatchup(GAME_PROVIDER_PROOF_MISSING),
        tierDecision: input.tierDecision?.pickTier === 'PASS' ? input.tierDecision : null,
        publicationEligibility: nbaPublicationEligibility('NBA_GAME_LINES_V1'),
        researchEvidence: input.researchEvidence?.map(entry => entry.category === 'VERIFIED_QUOTE' ? {
          ...entry, category: 'QUOTE_UNVERIFIED', source: null, observedAt: null, stance: 'CONTEXT' as const,
          supportable: false, detail: `Provider receipt authenticity is unverified. Reported quote: ${entry.detail}`,
        } : entry),
        missing: [...new Set([...(input.missing ?? []), GAME_PROVIDER_PROOF_MISSING])] };
      const stored = researchById.get(input.candidateId);
      const matchup = input.matchup ?? matchupByCandidateId?.get(input.candidateId) ?? stored?.matchup;
      return { ...input, ...(matchup ? { matchup } : {}),
        ...(input.seasonPhase == null && stored?.seasonPhase ? { seasonPhase: stored.seasonPhase, seasonPhaseCertainty: stored.seasonPhaseCertainty } : {}) };
    }).map(input => {
      const proof = input.matchup;
      const record = candidatesById.get(input.candidateId);
      const playerTeam = proof?.playerTeamId === proof?.home?.id ? proof?.home : proof?.away;
      const playerOpponent = proof?.playerTeamId === proof?.home?.id ? proof?.away : proof?.home;
      const team = input.subject.kind === 'PLAYER_PROP' ? playerTeam?.name ?? null : input.subject.home.name;
      const opponent = input.subject.kind === 'PLAYER_PROP' ? playerOpponent?.name ?? null : input.subject.away.name;
      const game = gameCandidatesById.get(input.candidateId);
      const modeled = modeledGamesById.get(input.subject.gameId);
      const projection = game?.projection ?? modeled?.projection;
      const conflicting = record && proof?.status === 'VERIFIED'
        && (record.teamId !== proof.playerTeamId || record.team !== team || record.opponent !== opponent);
      const evidence = input.researchEvidence ?? [];
      const history = evidence.filter(entry => ['HISTORY', 'DESCRIPTIVE_HISTORY', 'OPPONENT_HISTORY'].includes(entry.category)
        && !/unavailable|no .*observations|n=0\b/i.test(entry.detail)).map(entry => entry.detail);
      const context = evidence.filter(entry => !['PROJECTION', 'HISTORY', 'HISTORY_COVERAGE', 'VERIFIED_QUOTE', 'RISK', 'UNAVAILABLE', 'AVAILABILITY'].includes(entry.category)
        && entry.source && entry.detail && entry.supportable === true).map(entry => entry.detail);
      const suppliedCandidate = input.researchCandidate ?? {
        identityStatus: conflicting ? 'CONFLICTED' as const : proof?.status === 'VERIFIED' ? 'VERIFIED' as const : 'UNRESOLVED' as const,
        team, opponent, gameTime: proof?.scheduledTipoffUTC ?? null,
        history: projection?.profiles ? [`Completed team history: home n=${projection.profiles.home.sampleSize}; away n=${projection.profiles.away.sampleSize}.`] : history,
        matchup: context, injuryStatus: input.researchQuality?.injuryStatus ?? 'UNKNOWN', missing: [...(input.missing ?? [])],
      };
      const candidate = input.subject.kind === 'GAME_LINE' ? { ...suppliedCandidate,
        identityStatus: suppliedCandidate.identityStatus === 'CONFLICTED' ? 'CONFLICTED' as const : 'UNRESOLVED' as const,
        missing: [...new Set([...suppliedCandidate.missing, GAME_PROVIDER_PROOF_MISSING])] } : suppliedCandidate;
      const next = { ...input, researchCandidate: candidate };
      const presented = buildPickPresentation({ picks: [next], requestedSort: 'BEST', includePasses: true }).picks[0];
      const identityReasons = nbaResearchIdentityExclusions(presented, now);
      if (identityReasons.length) next.researchCandidate = { ...candidate,
        identityStatus: conflicting || candidate.identityStatus === 'CONFLICTED' ? 'CONFLICTED' : 'UNRESOLVED',
        missing: [...new Set([...candidate.missing, ...identityReasons])] };
      const provisionalModel = record && input.subject.kind === 'PLAYER_PROP'
        ? nbaProvisionalEstimateFromRecord(record, next.researchCandidate.identityStatus === 'VERIFIED' ? proof : undefined, now) : undefined;
      return { ...next, ...(provisionalModel ? { provisionalModel } : {}) };
    });
  const deduplicated = options?.preserveBooks ? uniqueInputs : bestNBASportsbookSelections(uniqueInputs, input => ({
    subject: input.subject, odds: input.americanOdds, book: input.sportsbook, status: input.quoteStatus,
  }));
  const ordered = [...deduplicated].sort((first, second) => first.candidateId.localeCompare(second.candidateId));
  const presentation = buildPickPresentation({ picks: deduplicated, requestedSort: mode, includePasses: true,
    upstreamRankings: { [mode]: ordered.map(input => input.candidateId) } });
  for (const pick of presentation.picks) {
    const availability = candidatesById.get(pick.candidateId)?.nbaProjectionInput?.availabilityEvidence;
    if (availability) pick.availabilityEvidence = availability;
  }
  const ids = new Set(presentation.picks.filter(pick => recommendedIds.includes(pick.candidateId)
    && pick.availabilityEvidence?.actionable !== false
    && (pick.subject.kind !== 'GAME_LINE' || nbaResearchIdentityExclusions(pick, now).length === 0)
    && isNBAPublicationEligible(pick.publicationEligibility) && ['RECOMMENDED', 'LEAN'].includes(pick.disposition)).map(pick => pick.candidateId));
  return { ...presentation, outcome: ids.size ? 'PICKS_AVAILABLE' as const
    : presentation.picks.some(pick => pick.disposition === 'RESEARCH_ONLY' || pick.pricing.state === 'UNPRICED') ? 'RESEARCH_ONLY' as const : 'NO_QUALIFIED_PICKS' as const,
    recommendedCandidateIds: [...ids],
    researchRankings: options?.summarizeRankings === false ? [] : nbaResearchRankingSummary(presentation.picks.filter(pick => !ids.has(pick.candidateId)), now, mode),
    researchRankingExclusions: options?.summarizeExclusions === false ? [] : presentation.picks.filter(pick => !ids.has(pick.candidateId))
      .map(pick => ({ candidateId: pick.candidateId, reasons: researchRankingExclusionsAt(pick, now) })).filter(entry => entry.reasons.length > 0),
    recommendations: presentation.picks.filter(pick => ids.has(pick.candidateId) && pick.tierDecision?.pickTier !== 'PASS'),
    researchedCandidates: presentation.picks.filter(pick => !ids.has(pick.candidateId)) };
}