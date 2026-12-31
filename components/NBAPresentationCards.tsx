'use client';

import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { hasNBAPublicationMetrics, isNBAPublicationEligible } from '../lib/nba/publication';
import { NBA_EVIDENCE_SCORE_WEIGHTS, hasSupportedProvisionalProbability, hasSupportedProvisionalValue,
  nbaEvidenceScoringBreakdown, type NBAEvidenceResearchSort } from '../lib/nba/evidenceCandidates';
import { filterNBAResearchStraights, hasCurrentNBAResearchQuote, hasExpiredNBAResearchQuote, rankNBAResearchCandidates, researchRankingExclusions, type NBAResearchRanking } from '../lib/nba/researchRankings';
import { isLowThresholdNBAMarket } from '../lib/nba/researchMarkets';
import { PlayerHeadshot } from './PlayerHeadshot';
import { isSavedNBAResearchPage, savedNBAResearchAccess, type SavedNBAResearchPage } from './researchRecovery';
import type { PickPresentation, PresentedPick, PresentationSort, PresentationTier } from '../lib/nba/presentation';

export type NBAClientPresentation = PickPresentation & { recommendedCandidateIds?: string[];
  researchRankings?: ReturnType<typeof import('../lib/nba/researchRankings').nbaResearchRankingSummary>;
  pageDiagnostics?: NBAResearchPageDiagnostics;
  delivery?: { totalCandidates: number; returnedCandidates: number } };

const tierStyles: Record<PresentationTier, string> = {
  NUKE: 'border-amber-300/60 bg-amber-300/15 text-amber-100',
  ELITE: 'border-purple-400/45 bg-purple-400/10 text-purple-200',
  SHARP: 'border-cyan-400/40 bg-cyan-400/10 text-cyan-100',
  EDGE: 'border-sky-400/35 bg-sky-400/10 text-sky-100',
  LEAN: 'border-white/20 bg-white/5 text-slate-200',
  PASS: 'border-rose-400/30 bg-rose-400/5 text-rose-200',
};

const SORTS: Array<{ id: PresentationSort; label: string }> = [
  { id: 'BEST', label: 'Best' }, { id: 'MOST_LIKELY', label: 'Most likely' }, { id: 'BEST_VALUE', label: 'Best value' },
];
const RESEARCH_SORTS: Array<{ id: NBAEvidenceResearchSort; label: string }> = [
  { id: 'BEST', label: 'Best · unvalidated' }, { id: 'MOST_LIKELY', label: 'Most likely · unvalidated' },
  { id: 'BEST_VALUE', label: 'Best value · unvalidated' },
];

function hasSavedPrice(pick: PresentedPick): boolean {
  return pick.pricing.state === 'PRICED' && Boolean(pick.pricing.sportsbook?.trim()) && pick.pricing.americanOdds != null
    && Number.isInteger(pick.pricing.americanOdds) && Math.abs(pick.pricing.americanOdds) >= 100;
}

function isPriced(pick: PresentedPick): boolean {
  return hasSavedPrice(pick) && hasCurrentNBAResearchQuote(pick);
}

function hasValidatedMetrics(pick: PresentedPick): boolean {
  return !pick.researchQuality?.seasonal && isNBAPublicationEligible(pick.publicationEligibility)
    && hasNBAPublicationMetrics({ ...pick.metrics, americanOdds: pick.pricing.americanOdds,
      tier: pick.tierDecision?.pickTier, tierScore: pick.tierDecision?.tierScore });
}

function canShowMetrics(pick: PresentedPick): boolean {
  return hasValidatedMetrics(pick) && !['RESEARCH_ONLY', 'UNPRICED'].includes(pick.disposition)
    && isPriced(pick) && isSupportedPhase(pick);
}

function quoteLabel(pick: PresentedPick): string {
  if (hasExpiredNBAResearchQuote(pick) || ['STALE', 'EXPIRED'].includes(pick.pricing.quoteStatus ?? '')) return 'stale';
  return hasCurrentNBAResearchQuote(pick) ? pick.pricing.quoteStatus!.toLowerCase() : 'unverified';
}

function isSupportedPhase(pick: PresentedPick): boolean {
  return pick.season.certainty === 'VERIFIED' && ['REGULAR', 'PLAY_IN', 'POSTSEASON'].includes(pick.season.phase ?? '');
}

export function isLowThresholdNBAPlayerProp(pick: PresentedPick): boolean {
  if (pick.availabilityEvidence?.actionable === false) return false;
  if (pick.subject.kind !== 'PLAYER_PROP') return false;
  const { key, line } = pick.subject.market;
  return isLowThresholdNBAMarket(key, line);
}

function marketLabel(pick: PresentedPick): string {
  const { subject } = pick;
  const line = subject.market.line;
  if (subject.kind === 'PLAYER_PROP') return `${subject.market.label} ${subject.market.side}${line == null ? '' : ` ${line}`}`;
  const team = subject.market.team === 'HOME' ? subject.home.name : subject.market.team === 'AWAY' ? subject.away.name : '';
  if (subject.market.type === 'MONEYLINE') return `${subject.market.label} · ${team || (subject.market.selection === 'HOME' ? subject.home.name : subject.away.name)}`;
  if (subject.market.type === 'SPREAD') return `${subject.market.label} · ${team || (subject.market.selection === 'HOME' ? subject.home.name : subject.away.name)}${line == null ? '' : ` ${line >= 0 ? '+' : ''}${line}`}`;
  if (line == null) return subject.market.label;
  return `${subject.market.label}${subject.market.type === 'TEAM_TOTAL' ? ` · ${team}` : ''} ${subject.market.selection.toLowerCase()} ${line}`;
}

function verifiedMatchupLabel(pick: PresentedPick): string {
  const matchup = pick.matchup;
  if (!matchup || matchup.status !== 'VERIFIED' || !matchup.home || !matchup.away || !matchup.source
    || !matchup.home.name.trim() || !matchup.away.name.trim()
    || !Number.isSafeInteger(matchup.home.id) || !Number.isSafeInteger(matchup.away.id)
    || matchup.home.id === matchup.away.id || !/^\d+$/.test(matchup.espnGameId ?? '')
    || !Number.isFinite(Date.parse(matchup.scheduledTipoffUTC ?? ''))
    || matchup.source.provider !== 'ESPN' || !matchup.source.url.trim()
    || !Number.isFinite(Date.parse(matchup.source.observedAt)) || !/^[a-f0-9]{64}$/i.test(matchup.source.sha256)) {
    return 'Opponent unverified';
  }
  if (pick.subject.kind === 'GAME_LINE') return `Verified matchup: ${matchup.away.name} at ${matchup.home.name}`;
  const playerIsHome = matchup.homeAway === 'HOME' && matchup.playerTeamId === matchup.home.id
    && matchup.opponentTeamId === matchup.away.id;
  const playerIsAway = matchup.homeAway === 'AWAY' && matchup.playerTeamId === matchup.away.id
    && matchup.opponentTeamId === matchup.home.id;
  if (!playerIsHome && !playerIsAway) return 'Opponent unverified';
  return `Verified matchup: ${matchup.away.name} at ${matchup.home.name} · Player ${playerIsHome ? 'home' : 'away'}`;
}

function safeResearchSource(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
      || !(host === 'espn.com' || host.endsWith('.espn.com') || host === 'nba.com' || host.endsWith('.nba.com'))
      || [...url.searchParams.keys()].some(key => /api[_-]?key|token|secret|authorization/i.test(key))) return null;
    return url.href;
  } catch { return null; }
}

function impliedProbability(odds: number): number {
  return odds > 0 ? 100 / (odds + 100) * 100 : -odds / (-odds + 100) * 100;
}

function statusLabel(pick: PresentedPick, recommended: boolean): string {
  if (quoteLabel(pick) === 'stale') return 'STALE PRICE · RESEARCH ONLY';
  if (!isPriced(pick)) return 'UNPRICED · RESEARCH ONLY';
  if (recommended) return 'QUALIFIED';
  return pick.disposition === 'PASS' ? 'PASS · NOT A WAGER' : 'RESEARCH ONLY';
}

function Metric({ label, value, tone }: { label: string; value: string; tone?: 'good' | 'bad' }) {
  return <div className="min-w-0"><dt className="text-[10px] uppercase tracking-wide text-slate-500">{label}</dt>
    <dd className={`truncate text-sm font-bold ${tone === 'good' ? 'text-emerald-300' : tone === 'bad' ? 'text-rose-300' : 'text-white'}`}>{value}</dd></div>;
}

function SeasonalSummary({ pick }: { pick: PresentedPick }) {
  const seasonal = pick.researchQuality?.seasonal;
  if (!seasonal) return null;
  const number = (value: number | null, digits = 1) => value != null && Number.isFinite(value) ? value.toFixed(digits) : 'unavailable';
  const seasonName = (year: number | null) => year == null ? 'unknown' : `${year - 1}-${year}`;
  return <div className="mt-2 space-y-1 break-words text-xs text-slate-300" data-seasonal-research={seasonal.version}>
    <p className="text-[10px] font-semibold text-amber-200">UNVALIDATED EARLY-SEASON RESEARCH</p>
    <details><summary className="cursor-pointer py-1">Seasonal sample and uncertainty</summary>
    <p>Current {seasonName(seasonal.currentSeason)} {seasonal.currentPhase}: {seasonal.currentGames} games; baseline {seasonName(seasonal.priorSeason)} {seasonal.priorPhase ?? 'unknown'}: {seasonal.priorGames} games.</p>
    <p>Weighting: current {number(seasonal.currentWeight * 100)}%, baseline {number(seasonal.priorWeight * 100)}%; effective N {number(seasonal.effectiveSampleSize, 2)}.</p>
    <p>Projected minutes {number(seasonal.expectedMinutes)}; research expectation {number(seasonal.expectedStat)}; heuristic stat uncertainty {number(seasonal.statUncertainty)}.</p>
    <p>Continuity: roster {seasonal.continuity.rosterChange.toLowerCase()}, coaching {seasonal.continuity.coachingChange.toLowerCase()}, role {seasonal.continuity.roleStatus.toLowerCase()}; availability {seasonal.continuity.injuryStatus.toLowerCase()}.</p>
    <p className="text-amber-200">{seasonal.eligibleForResearch ? 'Research only, not calibrated win probability or an official tier.' : `Module blocked: ${seasonal.blockedReasons.join('; ') || 'eligibility unavailable'}.`}</p>
    <details className="text-amber-200"><summary className="cursor-pointer">Seasonal research limitations</summary>
      <ul className="mt-1 list-disc space-y-1 pl-4">{seasonal.limitations.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
    </details>
    </details>
  </div>;
}

function Card({ pick, recommended, rank, researchRow }: { pick: PresentedPick; recommended: boolean; rank?: number; researchRow?: NBAResearchRanking }) {
  const [clock, setClock] = useState(0);
  useEffect(() => { const tick = () => setClock(Date.now()); tick();
    const timer = window.setInterval(tick, 1000); return () => window.clearInterval(timer); }, []);
  const observedClock = clock || Date.parse(pick.provisionalModel?.provenance.evaluatedAt ?? pick.pricing.quoteTimestamp ?? '');
  const tipoff = Date.parse(pick.researchCandidate?.gameTime ?? pick.matchup?.scheduledTipoffUTC ?? '');
  const minutesUntilTipoff = Number.isFinite(tipoff) && Number.isFinite(observedClock) ? Math.ceil((tipoff - observedClock) / 60000) : null;
  const earlyResearch = minutesUntilTipoff != null && minutesUntilTipoff > 60;
  const evidenceTime = Date.parse(pick.matchup?.source?.observedAt ?? '');
  const evidenceFresh = Number.isFinite(evidenceTime) && evidenceTime <= observedClock && observedClock - evidenceTime <= 300000;
  const candidate = !recommended ? pick.researchCandidate : undefined;
  const researchOnly = Boolean(researchRow || candidate);
  const breakdown = candidate ? nbaEvidenceScoringBreakdown(pick) : null;
  const authorized = !researchOnly && !pick.researchQuality?.seasonal && isNBAPublicationEligible(pick.publicationEligibility);
  const tier = authorized ? pick.tierDecision?.pickTier : undefined;
  const priced = isPriced(pick);
  const showNumbers = !researchOnly && canShowMetrics(pick);
  const name = pick.subject.kind === 'PLAYER_PROP' ? pick.subject.player.name : `${pick.subject.away.name} @ ${pick.subject.home.name}`;
  const odds = pick.pricing.americanOdds;
  const probability = showNumbers ? pick.metrics.trueProbability : null;
  const edge = probability != null && odds != null ? probability - impliedProbability(odds) : null;
  const ev = showNumbers ? pick.metrics.evPercent : null;
  const modelSupport = pick.scoreSource === 'SHARED_RESEARCH_ANALYZER' && pick.metrics.researchScore != null
    && Number.isFinite(pick.metrics.researchScore) && pick.metrics.researchScore >= 0 && pick.metrics.researchScore <= 100
    ? pick.metrics.researchScore : null;
  const lowThreshold = isLowThresholdNBAPlayerProp(pick);
  const risk = pick.researchEvidence.find(entry => entry.stance === 'COUNTER')?.detail
    ?? pick.missing[0] ?? pick.tierDecision?.tierRequirementsFailed[0] ?? null;
  return <article data-candidate-id={pick.candidateId} data-market-key={pick.subject.market.key} data-tier={researchRow ? undefined : tier ?? 'RESEARCH_ONLY'}
    className={`min-w-0 rounded-lg border bg-[#060c1a]/90 p-3 transition hover:border-cyan-300/40 ${recommended ? 'border-cyan-400/25' : 'border-white/10'}`}>
    <div className="flex items-center gap-3">
      {pick.subject.kind === 'PLAYER_PROP' ? <PlayerHeadshot sport="NBA" playerId={pick.subject.player.id} playerName={name} size={44} />
        : <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/10 text-[10px] font-bold text-slate-300">NBA</span>}
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-bold text-white">{rank != null && <span className="mr-1 text-slate-500">#{rank}</span>}{name}</p>
        <p className="break-words text-xs text-slate-400">{candidate ? `${candidate.team ?? 'Team unknown'} · Opponent: ${candidate.opponent ?? 'unknown'}` : pick.subject.kind === 'PLAYER_PROP' ? pick.subject.player.team ?? 'Team unverified' : 'Game line'}</p>
      </div>
      {tier && <span className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-black ${tierStyles[tier]}`}>{tier}</span>}
    </div>
    <p className="mt-1 break-words text-xs text-slate-400">{verifiedMatchupLabel(pick)}</p>
    <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <p className="min-w-0 break-words text-base font-bold text-white">{marketLabel(pick)}{lowThreshold && <span className="ml-2 inline-flex align-middle rounded-sm border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-200">LOW THRESHOLD</span>}</p>
      <p className="text-sm text-slate-200">{hasSavedPrice(pick) ? <>{pick.pricing.sportsbook} <span className="font-bold text-cyan-200">{odds! > 0 ? '+' : ''}{odds}</span>{!priced && ' · Saved quote · Not current'}</> : 'Verified price unavailable'}</p>
    </div>
    {researchOnly ? <div className="mt-2 border-t border-white/5 pt-2 text-xs text-slate-300">
      <p>{candidate ? 'Evidence completeness' : 'Source research score'}: {researchRow?.score ?? (breakdown ? Object.values(breakdown).reduce((total, value) => total + value, 0) : 'unknown')}/100</p>
      <details className="mt-1 text-[10px] text-slate-500">
        <summary className="cursor-pointer">Scoring details · Not win probability</summary>
        {breakdown && <p className="mt-1 break-words text-slate-400">{(Object.keys(NBA_EVIDENCE_SCORE_WEIGHTS) as Array<keyof typeof NBA_EVIDENCE_SCORE_WEIGHTS>).map(key => `${key} ${breakdown[key]}/${NBA_EVIDENCE_SCORE_WEIGHTS[key]}`).join(' · ')}</p>}
        <p>Not confidence or win probability.</p>
      </details>
      {candidate && modelSupport != null && <p className="mt-1 text-xs text-slate-300">Shared model research support: {modelSupport}/100 · Unvalidated</p>}
      {researchOnly && pick.provisionalModel && <details className="mt-1 text-xs text-amber-100">
        <summary className="cursor-pointer py-1">Existing model estimate · UNVALIDATED</summary>
        <p>Expected stat: {pick.provisionalModel.expectedStat ?? 'unavailable'} ± {pick.provisionalModel.statUncertainty ?? 'unavailable'}; expected minutes: {pick.provisionalModel.expectedMinutes ?? 'unavailable'} ± {pick.provisionalModel.minutesUncertainty ?? 'unavailable'}.</p>
        <p>{hasSupportedProvisionalProbability(pick)
          ? `UNVALIDATED model probability for ${pick.subject.kind === 'PLAYER_PROP' ? pick.subject.market.side : 'selected outcome'}: ${(pick.provisionalModel.probability! * 100).toFixed(1)}%. Not calibrated; not a recommendation.`
          : `Probability unavailable: ${pick.provisionalModel.probabilityBlockedReasons.join('; ') || 'model provenance gate failed'}.`}</p>
        <p>{hasSupportedProvisionalValue(pick)
          ? `UNVALIDATED push-aware EV: ${pick.provisionalModel.evPercent!.toFixed(1)}% against exact ${pick.pricing.sportsbook} ${pick.pricing.americanOdds} price; same-book no-vig market probability ${(pick.provisionalModel.noVigMarketProbability! * 100).toFixed(1)}%.`
          : 'EV/value comparison unavailable: supported probability and exact paired price provenance required.'}</p>
        <p>Model {pick.provisionalModel.provenance.modelVersion}; input replay {pick.provisionalModel.provenance.originalInputReproduced ? 'matched' : 'not matched'}; usable current games {pick.provisionalModel.provenance.availableSampleSize}; evaluated {pick.provisionalModel.provenance.evaluatedAt}.</p>
        <p>{pick.provisionalModel.provenance.limitations.join(' ')}</p>
      </details>}
    </div> : <dl className="mt-2 grid grid-cols-4 gap-2 border-t border-white/5 pt-2">
      <Metric label="Prob" value={probability != null ? `${probability.toFixed(1)}%` : '—'} />
      <Metric label="EV" value={ev != null ? `${ev.toFixed(1)}%` : '—'} tone={ev == null ? undefined : ev > 0 ? 'good' : 'bad'} />
      <Metric label="Edge" value={edge != null ? `${edge > 0 ? '+' : ''}${edge.toFixed(1)}%` : '—'} tone={edge == null ? undefined : edge > 0 ? 'good' : 'bad'} />
      <Metric label="Research score" value={pick.metrics.researchScore != null && Number.isFinite(pick.metrics.researchScore)
        && pick.metrics.researchScore >= 0 && pick.metrics.researchScore <= 100 ? `${pick.metrics.researchScore}/100` : '—'} />
    </dl>}
    {candidate && <div className="mt-2 space-y-1 break-words text-xs text-slate-300">
      <p className="line-clamp-2">History: {candidate.history.filter(detail => detail.trim()).join('; ') || 'unknown'}</p>
      <p className="line-clamp-2">Matchup: {candidate.matchup.filter(detail => detail.trim()).join('; ') || 'unknown'}</p>
      <p>Injury status: {candidate.injuryStatus?.trim() || 'UNKNOWN'}</p>
    </div>}
    <SeasonalSummary pick={pick} />
    <p className="mt-2 flex flex-wrap gap-x-2 text-[10px] font-semibold uppercase tracking-wide">
      <span className={recommended ? 'text-emerald-300' : 'text-amber-200'}>{researchRow && candidate ? 'RESEARCH CANDIDATE' : statusLabel(pick, recommended)}</span>
      {recommended && <span className="text-emerald-300">VALIDATED RECOMMENDATION</span>}
      <span className="text-slate-500">Quote {quoteLabel(pick)}</span>
      <span className="text-slate-500">{pick.season.phase ?? 'UNKNOWN'} · {authorized ? 'Validated model' : 'Unvalidated model'}</span>
    </p>
    {(authorized ? pick.tierDecision?.tierReason : pick.publicationEligibility?.reason) && <p className="mt-1.5 line-clamp-2 text-xs text-slate-300">{authorized ? pick.tierDecision?.tierReason : pick.publicationEligibility?.reason}</p>}
    {risk && <p className="mt-1 line-clamp-1 text-xs text-amber-200/90">Risk: {risk}</p>}
    <details className="mt-1 text-xs text-slate-300"><summary className="cursor-pointer py-1 text-slate-400 hover:text-white">Evidence and risks</summary>
      {pick.availabilityEvidence && <div className="my-2 space-y-1" aria-label="Player availability evidence">
        <p>Availability: {pick.availabilityEvidence.state.replaceAll('_', ' ')}.</p>
        <p>Team report: {pick.availabilityEvidence.teamSubmission}. Participation {pick.availabilityEvidence.participationConfirmed ? 'explicitly confirmed' : 'not confirmed'}.</p>
        {!pick.availabilityEvidence.actionable && <p>Research only: unresolved availability risk excludes actionable rankings.</p>}
        {pick.availabilityEvidence.sources.map((source, index) => <p key={`${source.recordId}-${index}`}>
          <a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.provider} availability evidence</a> · observed {source.fetchedAt}
        </p>)}
      </div>}
      {candidate && <p>Game time: {candidate.gameTime ?? 'unknown'}</p>}
      {pick.matchup?.status === 'VERIFIED' && pick.matchup.source && safeResearchSource(pick.matchup.source.url)
        && <p className="mt-1 break-words text-[10px]"><a href={safeResearchSource(pick.matchup.source.url)!} target="_blank" rel="noopener noreferrer"
          className="text-cyan-200 underline">Matchup source · {pick.matchup.source.provider}</a>
          <span className="ml-1 text-slate-500">{pick.matchup.source.observedAt}</span></p>}
      <p className="mt-1 break-words text-[10px] text-slate-500">Quote timestamp: {pick.pricing.quoteTimestamp ?? 'unknown'}</p>
      <p className="mt-1 break-words text-[10px] text-slate-400">{minutesUntilTipoff == null ? 'Tipoff timing unverified'
        : minutesUntilTipoff <= 0 ? 'Game started; pregame research unavailable'
          : `${earlyResearch ? 'Early research' : 'Near-tipoff research'} · ${Math.floor(minutesUntilTipoff / 60)}h ${minutesUntilTipoff % 60}m until tipoff`}</p>
      <p className="mt-1 break-words text-[10px] text-slate-400">Evidence freshness: {evidenceFresh ? 'Matchup identity recently observed' : 'Matchup identity stale or unverified'}
        {' · '}Injury/role: {pick.researchQuality?.injuryStatus ?? pick.researchCandidate?.injuryStatus ?? 'UNKNOWN'} / {pick.researchQuality?.roleStatus ?? 'UNKNOWN'}</p>
      {earlyResearch && <p className="mt-1 break-words text-[10px] text-amber-200">Lineups, injuries and rotation may change before tipoff; availability and role require revalidation.</p>}
      {pick.researchQuality?.uncertainty != null && Number.isFinite(pick.researchQuality.uncertainty)
        && pick.researchQuality.uncertainty >= 0 && !pick.researchQuality.seasonal
        && <p>Supplied stat uncertainty: {pick.researchQuality.uncertainty} · Not calibrated confidence</p>}
      {candidate && <ul className="mt-1 list-disc space-y-1 break-words pl-4">
        {candidate.history.map((detail, index) => <li key={`history.${index}`}>History: {detail}</li>)}
        {candidate.matchup.map((detail, index) => <li key={`matchup.${index}`}>Matchup: {detail}</li>)}
      </ul>}
      <ul className="mt-1 list-disc space-y-1.5 pl-4">{pick.researchEvidence.map(entry => <li key={entry.id} className="break-words">
        <span className={entry.stance === 'COUNTER' ? 'text-amber-200' : ''}>{entry.detail}</span>
        {entry.observedAt && <span className="text-slate-500"> · {entry.observedAt}</span>}
        {safeResearchSource(entry.source) && <a className="ml-1 text-cyan-200 underline" href={safeResearchSource(entry.source)!}
          target="_blank" rel="noopener noreferrer">Source</a>}
      </li>)}{[...new Set([...pick.missing, ...(candidate?.missing ?? []), ...(researchRow?.limitations ?? []), ...(pick.tierDecision?.tierRequirementsFailed ?? [])])].map((reason, index) => <li key={`missing.${index}`} className="break-words text-amber-200">{reason}</li>)}</ul>
      {pick.season.reason && <p className="mt-1 text-slate-500">{pick.season.reason}</p>}
    </details>
  </article>;
}

export const NBA_CARD_PAGE_SIZE = 20;

export function SavedNBAResearchSnapshot({ snapshot }: { snapshot: SavedNBAResearchPage }) {
  const start = (snapshot.page - 1) * snapshot.pageSize;
  return <div data-saved-nba-snapshot="SAVED_SNAPSHOT" className="space-y-3">
    <p className="text-xs font-semibold text-amber-200">EXPIRED · Historical research · Not a wager</p>
    <p className="break-words text-xs text-slate-400">Snapshot retained <time dateTime={snapshot.snapshotAt}>{snapshot.snapshotAt}</time> · Slate {snapshot.date}</p>
    <p className="text-xs text-slate-400">{snapshot.exactTotal} displayed research rows
      {snapshot.archivedCandidateCount != null && ` of ${snapshot.archivedCandidateCount} archived candidates`}
      {' '}· Odds below -600 and duplicate sportsbook selections excluded · 0 currently eligible · No validated probability, EV or betting tier.</p>
    {snapshot.straightOnly && <p className="text-xs text-slate-400">STRAIGHTS: American odds of -180 or better · one selection per player and market.</p>}
    <ol start={start + 1} className="grid list-none grid-cols-1 gap-3 xl:grid-cols-2">
      {snapshot.nbaPresentation.picks.map((pick, index) => {
        const score = pick.metrics.researchScore;
        const name = pick.subject.kind === 'PLAYER_PROP' ? pick.subject.player.name : `${pick.subject.away.name} @ ${pick.subject.home.name}`;
        return <li key={pick.candidateId} data-historical-candidate-id={pick.candidateId}
          className="min-w-0 rounded-lg border border-amber-200/15 bg-[#060c1a]/90 p-3">
          <div className="flex min-w-0 items-center gap-3">
            {pick.subject.kind === 'PLAYER_PROP' && <PlayerHeadshot sport="NBA" playerId={pick.subject.player.id} playerName={name} size={36} />}
            <h3 className="min-w-0 flex-1 break-words text-sm font-bold text-white">#{start + index + 1} {name}</h3>
            {score != null && Number.isFinite(score) && score >= 0 && score <= 100 && <span className="shrink-0 text-xs text-amber-100">{score}/100</span>}
          </div>
          <p className="mt-2 break-words text-xs font-semibold text-slate-200">{marketLabel(pick)}</p>
          <p className="mt-1 break-words text-xs text-slate-400">{verifiedMatchupLabel(pick)}</p>
          <p className="mt-1 break-words text-xs text-slate-400">{hasSavedPrice(pick)
            ? `${pick.pricing.sportsbook} ${pick.pricing.americanOdds! > 0 ? '+' : ''}${pick.pricing.americanOdds} · Saved quote · EXPIRED`
            : 'Saved price unavailable · EXPIRED'}</p>
          <p className="mt-1 break-words text-[11px] text-slate-500">Original quote: {pick.pricing.quoteTimestamp ?? 'Timestamp unavailable'}</p>
          {pick.historicalModelEstimate && <p className="mt-1 break-words text-[11px] text-amber-100">
            Captured estimates · UNVALIDATED: projection {pick.historicalModelEstimate.projection ?? 'unavailable'}
            {pick.historicalModelEstimate.projectionUncertainty == null ? '' : ` ±${pick.historicalModelEstimate.projectionUncertainty}`}
            · n={pick.historicalModelEstimate.sampleSize}
            {pick.historicalModelEstimate.overProbability == null ? '' : ` · over ${ (pick.historicalModelEstimate.overProbability * 100).toFixed(1)}%`}
            {pick.historicalModelEstimate.underProbability == null ? '' : ` · under ${(pick.historicalModelEstimate.underProbability * 100).toFixed(1)}%`}
            {pick.historicalModelEstimate.pushProbability == null ? '' : ` · push ${(pick.historicalModelEstimate.pushProbability * 100).toFixed(1)}%`}
            {pick.historicalModelEstimate.expectedValuePercent == null ? '' : ` · captured EV ${pick.historicalModelEstimate.expectedValuePercent.toFixed(1)}% at expired quote`}
            {pick.historicalModelEstimate.analyzedAt ? ` · analyzed ${pick.historicalModelEstimate.analyzedAt}` : ''}
          </p>}
          <details className="mt-2 text-xs text-slate-400"><summary className="cursor-pointer py-1">Historical evidence and limitations</summary>
            <ul className="mt-2 list-disc space-y-1 break-words pl-4">
              {pick.researchEvidence.map(entry => <li key={entry.id}>{entry.detail}{entry.observedAt ? ` Observed: ${entry.observedAt}.` : ''}
                {entry.source?.startsWith('https://') && <> <a href={entry.source} target="_blank" rel="noreferrer" className="underline">Source</a></>}</li>)}
              {pick.missing.map((reason, index) => <li key={index} className="text-amber-200">{reason}</li>)}
            </ul>
          </details>
        </li>;
      })}
    </ol>
    {!snapshot.nbaPresentation.picks.length && <p role="status" className="text-xs text-slate-400">No historical ranking rows retained for this page.</p>}
  </div>;
}

export function SavedNBAResearchHistory({ researchSessionId, date, disabled = false, autoOpen = false,
  embedded = false, initialSort = 'BEST', initialLowOnly = false, maxResults, includeStraightsTab = false }: {
  researchSessionId?: string | null; date: string; disabled?: boolean; autoOpen?: boolean; embedded?: boolean;
  initialSort?: PresentationSort; initialLowOnly?: boolean; maxResults?: number | null; includeStraightsTab?: boolean;
}) {
  const [sessionId, setSessionId] = useState(researchSessionId ?? '');
  const [snapshot, setSnapshot] = useState<SavedNBAResearchPage | null>(null);
  const [receiptPage, setReceiptPage] = useState<{ nbaPresentation: NBAClientPresentation; exactTotal: number;
    page: number; pageSize: number; hasMore: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [historicalSort, setHistoricalSort] = useState<PresentationSort>(initialSort);
  const [lowOnly, setLowOnly] = useState(initialLowOnly);
  const [straightMode, setStraightMode] = useState(false);
  const [showAllResults, setShowAllResults] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const linkedReadStarted = useRef(false);
  useEffect(() => () => {
    activeRequest.current?.abort();
    activeRequest.current = null;
    linkedReadStarted.current = false;
  }, []);
  const openLinkedSession = useEffectEvent(() => {
    if (researchSessionId && (embedded || savedNBAResearchAccess(researchSessionId))) void load(1);
    else if (new URLSearchParams(window.location.search).has('researchAccess')) {
      setError('Access denied: a saved research access link is required.');
    }
  });
  useEffect(() => {
    if (!autoOpen || !researchSessionId || disabled || linkedReadStarted.current) return;
    linkedReadStarted.current = true;
    openLinkedSession();
  }, [autoOpen, researchSessionId, disabled, embedded]);
  async function load(page: number, nextSort = historicalSort, nextLowOnly = lowOnly, nextStraightOnly = straightMode) {
    if (disabled || activeRequest.current) return;
    const id = sessionId.trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      setError('Enter a valid saved session ID.');
      return;
    }
    if (researchSessionId && id !== researchSessionId) {
      setError('Access denied: a saved research access link is required.');
      return;
    }
    const access = savedNBAResearchAccess(id);
    const controller = new AbortController();
    activeRequest.current = controller;
    setLoading(true); setError(null);
    const pageSize = maxResults && maxResults > 0 ? Math.min(NBA_CARD_PAGE_SIZE, maxResults) : NBA_CARD_PAGE_SIZE;
    const requested = { researchSessionId: id, date, page, pageSize };
    const recoverReceipt = id === '710b0349-adef-4e93-9998-3150bfbe6352' && date === '2026-11-08';
    try {
      const response = await fetch('/api/nba/research/rankings', { method: 'POST', headers: {
        'content-type': 'application/json', ...(access ? { 'x-deepside-research-share': access } : {}) },
        signal: controller.signal, body: JSON.stringify({ ...requested, mode: recoverReceipt ? 'CURRENT' : 'SAVED_SNAPSHOT',
          ...(!recoverReceipt ? { sort: nextSort, lowThreshold: nextLowOnly, straightOnly: nextStraightOnly } : {}) }) });
      if (!response.ok) throw new Error(response.status === 404
        ? 'Saved historical session not found for this date or no longer retained. No refresh was started.'
        : 'Saved historical research is unavailable or access was denied. No refresh was started.');
      const payload: unknown = await response.json();
      if (recoverReceipt) {
        const result = payload as { recoveryMode?: string; researchSessionId?: string; date?: string; page: number;
          pageSize: number; exactTotal: number; hasMore: boolean; nbaPresentation: NBAClientPresentation };
        if (result.recoveryMode !== 'ORIGINAL_RECEIPT_ONLY' || result.researchSessionId !== id || result.date !== date
          || result.page !== page || result.pageSize !== requested.pageSize || !Number.isSafeInteger(result.exactTotal)
          || result.exactTotal < 0 || typeof result.hasMore !== 'boolean' || !Array.isArray(result.nbaPresentation?.picks)
          || result.nbaPresentation.picks.length > requested.pageSize || !result.nbaPresentation.picks.every(pick =>
            pick.disposition === 'RESEARCH_ONLY' && pick.metrics.trueProbability === null
            && pick.metrics.modelProbability === null && pick.metrics.evPercent === null
            && ['CURRENT', 'STALE', 'EXPIRED'].includes(pick.pricing.quoteStatus ?? ''))) {
          throw new Error('Saved receipt page could not be verified. No refresh was started.');
        }
        if (!controller.signal.aborted) { setReceiptPage(result); setSnapshot(null); }
        return;
      }
      if (!isSavedNBAResearchPage(payload, requested) || (snapshot && payload.snapshotAt !== snapshot.snapshotAt)) {
        throw new Error('Historical snapshot could not be verified. No refresh was started.');
      }
      if (payload.sort !== nextSort || payload.lowThreshold !== nextLowOnly || payload.straightOnly !== nextStraightOnly) {
        throw new Error('Historical ranking could not be verified. No refresh was started.');
      }
      if (!controller.signal.aborted) { setSnapshot(payload); setHistoricalSort(nextSort); setLowOnly(nextLowOnly);
        setStraightMode(nextStraightOnly); }
    } catch (issue) {
      if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : 'Saved historical research is unavailable. No refresh was started.');
    } finally {
      if (!controller.signal.aborted) { activeRequest.current = null; setLoading(false); }
    }
  }
  const shareAccess = savedNBAResearchAccess(sessionId.trim());
  const shareHref = `/ai?${new URLSearchParams({ sport: 'nba', date, researchSessionId: sessionId.trim() }).toString()}`
    + (shareAccess ? `#${new URLSearchParams({ researchAccess: shareAccess }).toString()}` : '');
  const resultLimit = maxResults && !showAllResults ? maxResults : null;
  return <section aria-label="Saved Historical Research" className="min-w-0 space-y-3 border-b border-amber-200/20 py-4">
    <h2 className="text-sm font-bold text-white">Saved Historical Research</h2>
    {!embedded && <form className="flex min-w-0 flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void load(1); }}>
      <label className="min-w-0 flex-1 text-xs text-slate-400">Historical session ID
        <input aria-label="Historical NBA session ID" value={sessionId} disabled={disabled || loading} autoComplete="off" spellCheck={false}
          onChange={event => { setSessionId(event.target.value); setSnapshot(null); setReceiptPage(null); setError(null);
            setHistoricalSort('BEST'); setLowOnly(false); setStraightMode(false); }}
          className="mt-1 h-10 w-full min-w-0 rounded-md border border-white/15 bg-[#050b18] px-2 text-sm text-white" />
      </label>
      <button type="submit" disabled={disabled || loading || !sessionId.trim()}
        className="min-h-10 rounded-md border border-amber-200/30 px-3 text-xs font-semibold text-amber-200 disabled:opacity-40">Load saved research</button>
    </form>}
    <p className="text-xs text-slate-500">Historical evidence only · Slate {date} · No new research or quote refresh.</p>
    {receiptPage && <>
      <p className="text-xs font-semibold text-amber-200">Original saved sportsbook receipt · {receiptPage.exactTotal} priced selections · Research only</p>
      <NBAPresentationCards presentation={receiptPage.nbaPresentation} />
      <nav aria-label="Saved receipt pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
        <button type="button" disabled={loading || receiptPage.page <= 1} onClick={() => void load(receiptPage.page - 1)} className="min-h-10 disabled:opacity-30">Previous receipt page</button>
        <span>Page {receiptPage.page} of {Math.max(1, Math.ceil(receiptPage.exactTotal / receiptPage.pageSize))}</span>
        <button type="button" disabled={loading || !receiptPage.hasMore} onClick={() => void load(receiptPage.page + 1)} className="min-h-10 disabled:opacity-30">Next receipt page</button>
      </nav>
    </>}
    {snapshot && <>
      {snapshot.historicalModelEstimates && <div className="flex flex-wrap items-center gap-3 text-xs" aria-label="Historical research sorting">
        <span className="text-amber-200">Unvalidated historical estimates · expired prices</span>
        <div role="tablist" aria-label="Historical NBA result tabs" className="flex flex-wrap gap-1">
          {SORTS.map(option => <button key={option.id} type="button" role="tab" disabled={loading || disabled}
            aria-selected={!straightMode && !lowOnly && historicalSort === option.id}
            onClick={() => { setStraightMode(false); void load(1, option.id, false, false); }}
            className="min-h-9 rounded-md border border-white/15 px-3 text-slate-200 aria-selected:border-amber-200 disabled:opacity-40">
            {option.label.toUpperCase()}
          </button>)}
          <button type="button" role="tab" disabled={loading || disabled} aria-selected={!straightMode && lowOnly}
            onClick={() => { setStraightMode(false); void load(1, 'BEST', true, false); }}
            className="min-h-9 rounded-md border border-white/15 px-3 text-slate-200 aria-selected:border-amber-200 disabled:opacity-40">
            LOW THRESHOLD
          </button>
          {includeStraightsTab && <button type="button" role="tab" disabled={loading || disabled}
            aria-selected={straightMode} onClick={() => { setStraightMode(true); void load(1, 'MOST_LIKELY', false, true); }}
            className="min-h-9 rounded-md border border-white/15 px-3 text-slate-200 aria-selected:border-amber-200 disabled:opacity-40">
            STRAIGHTS
          </button>}
        </div>
      </div>}
      {snapshot.historicalModelEstimates && historicalSort === 'BEST' && !straightMode && <p className="text-xs text-slate-400">
        BEST is an unvalidated, equal-weight percentile ordering of captured probability, EV, sample size,
        relative projection uncertainty and sourced opponent evidence. Missing factors rank lowest; it is not a betting recommendation.
      </p>}
      {includeStraightsTab && straightMode && <p className="text-xs text-slate-400">
        STRAIGHTS shows individual researched selections at -180 or better, ranked by unvalidated probability; duplicate player-market lines are suppressed.
      </p>}
      <SavedNBAResearchSnapshot snapshot={resultLimit ? { ...snapshot, nbaPresentation: { ...snapshot.nbaPresentation,
        picks: snapshot.nbaPresentation.picks.slice(0, Math.max(0, resultLimit - (snapshot.page - 1) * snapshot.pageSize)) } } : snapshot} />
      <nav aria-label="Historical research pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
        <button type="button" disabled={loading || disabled || snapshot.page <= 1} onClick={() => void load(snapshot.page - 1)} className="min-h-10 disabled:opacity-30">Previous historical page</button>
        <span role="status" aria-live="polite">Page {snapshot.page} of {Math.max(1, Math.ceil(Math.min(snapshot.exactTotal, resultLimit ?? snapshot.exactTotal) / snapshot.pageSize))} · {snapshot.exactTotal} eligible researched plays</span>
        <button type="button" disabled={loading || disabled || !snapshot.hasMore || Boolean(resultLimit && snapshot.page * snapshot.pageSize >= resultLimit)} onClick={() => void load(snapshot.page + 1)} className="min-h-10 disabled:opacity-30">Next historical page</button>
      </nav>
      {maxResults && snapshot.exactTotal > maxResults && <button type="button" disabled={loading || disabled}
        onClick={() => { setShowAllResults(value => !value); void load(1); }}
        className="min-h-9 font-semibold text-amber-200 disabled:opacity-40">
        {showAllResults ? `Show top ${maxResults}` : `Show all ${snapshot.exactTotal} eligible researched plays`}
      </button>}
      {!embedded && <a href={shareHref} className="inline-block min-h-9 break-all py-2 text-xs text-cyan-200">Saved session link</a>}
    </>}
    {loading && <p role="status" className="text-xs text-slate-400">Loading historical research</p>}
    {error && <p role="alert" className="text-xs text-amber-200">{error}</p>}
  </section>;
}

export interface NBAResearchPageDiagnostics {
  totalCandidates: number;
  excludedCandidates: number;
  quoteMaxAgeMs: number;
  exclusionReasons: Array<{ reason: string; count: number }>;
  incompleteGames?: Array<{ gameId: string; reason?: string | null }>;
  snapshotExclusions?: number;
  researchComplete?: boolean;
  currentCoverageComplete?: boolean;
  quoteRefreshRequired?: boolean;
}

export function NBAResearchPageExclusions({ diagnostics }: { diagnostics?: NBAResearchPageDiagnostics }) {
  if (!diagnostics || !diagnostics.exclusionReasons.length && !diagnostics.incompleteGames?.length
    && !diagnostics.snapshotExclusions && diagnostics.researchComplete !== false && diagnostics.currentCoverageComplete !== false) return null;
  return <div aria-label="Saved research exclusion reasons" className="space-y-1 text-xs text-slate-400">
    {diagnostics.exclusionReasons.length > 0 && <p>{diagnostics.excludedCandidates} of {diagnostics.totalCandidates} saved candidates excluded from current rankings. Reasons may overlap.</p>}
    <ul className="space-y-1 break-words">{diagnostics.exclusionReasons.map(({ reason, count }) =>
      <li key={reason}>{reason} ({count})</li>)}</ul>
    {Boolean(diagnostics.snapshotExclusions) && <p>{diagnostics.snapshotExclusions} snapshot selections excluded because required evidence, eligibility or freshness could not be verified.</p>}
    {diagnostics.researchComplete === false && <p>Complete research coverage has not been independently verified.</p>}
    {diagnostics.currentCoverageComplete === false && <p>Complete current slate coverage has not been independently verified.</p>}
    {Boolean(diagnostics.incompleteGames?.length) && <><p>Incomplete slate coverage:</p>
      <ul className="space-y-1 break-words">{diagnostics.incompleteGames?.map(game =>
        <li key={game.gameId}>{game.reason || `Game ${game.gameId} could not be researched.`}</li>)}</ul></>}
    <p>No new research or quote refresh was started.</p>
  </div>;
}

function ResearchRankings({ rows, candidates, initialSort, sessionId, date, total, expiredQuotes, initialDiagnostics, operatorSession,
  maxResults, initialLowOnly, verifiedInitialRankings, onQuoteRefresh }: {
  rows: NBAResearchRanking[]; candidates: PresentedPick[]; initialSort: PresentationSort;
  sessionId?: string | null; date?: string; total?: number; expiredQuotes: number;
  initialDiagnostics?: NBAResearchPageDiagnostics; operatorSession?: boolean; maxResults?: number | null; initialLowOnly?: boolean;
  verifiedInitialRankings?: boolean;
  onQuoteRefresh?: (sort: PresentationSort, lowOnly: boolean) => Promise<void> | void;
}) {
  const [page, setPage] = useState(0);
  const [sort, setSort] = useState<NBAEvidenceResearchSort>(initialSort);
  const [lowOnly, setLowOnly] = useState(initialLowOnly === true);
  const [straightOnly, setStraightOnly] = useState(false);
  const [now, setNow] = useState(0);
  const [savedPage, setSavedPage] = useState<{ page: number; total: number; hasMore: boolean; rows: NBAResearchRanking[];
    diagnostics?: NBAResearchPageDiagnostics } | null>(null);
  const [loading, setLoading] = useState(Boolean(operatorSession && sessionId && date
    && (!verifiedInitialRankings || initialLowOnly)));
  const [error, setError] = useState<string | null>(null);
  const requestInFlight = useRef(false);
  const pendingPageRequest = useRef<{ page: number; sort: NBAEvidenceResearchSort; lowOnly: boolean; straightOnly: boolean } | null>(null);
  useEffect(() => {
    const updateClock = () => setNow(Date.now());
    updateClock();
    const timer = window.setInterval(updateClock, 1000);
    return () => window.clearInterval(timer);
  }, []);
  const localCandidates = lowOnly ? candidates.filter(isLowThresholdNBAPlayerProp) : candidates;
  const rankedRows = now === 0 ? rows : savedPage
    ? savedPage.rows.filter(row => researchRankingExclusions(row.pick).length === 0)
    : verifiedInitialRankings && sort === initialSort && !lowOnly && !straightOnly
      ? rows.filter(row => researchRankingExclusions(row.pick).length === 0)
      : rankNBAResearchCandidates(localCandidates, now, sort);
  const activeRows = straightOnly && !savedPage ? filterNBAResearchStraights(rankedRows) : rankedRows;
  const expiredSavedQuotes = savedPage?.rows.filter(row => hasExpiredNBAResearchQuote(row.pick)).length ?? 0;
  const limit = maxResults == null ? null : Math.max(1, Math.min(25, maxResults));
  const lastPage = Math.max(0, Math.ceil(Math.min(activeRows.length, limit ?? activeRows.length) / NBA_CARD_PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  const start = savedPage ? (savedPage.page - 1) * NBA_CARD_PAGE_SIZE : current * NBA_CARD_PAGE_SIZE;
  const pageSize = limit == null ? NBA_CARD_PAGE_SIZE : Math.min(NBA_CARD_PAGE_SIZE, limit);
  async function loadSavedPage(nextPage: number, requestedSort = sort, requestedLowOnly = lowOnly, requestedStraightOnly = straightOnly) {
    if (!sessionId || !date) return;
    if (requestInFlight.current) {
      pendingPageRequest.current = { page: nextPage, sort: requestedSort, lowOnly: requestedLowOnly, straightOnly: requestedStraightOnly };
      return;
    }
    const access = savedNBAResearchAccess(sessionId);
    if (!access && !operatorSession) {
      setError('Access denied: a saved research access link is required. No new research or quote refresh was started.');
      return;
    }
    requestInFlight.current = true;
    setLoading(true); setError(null); setSavedPage(null);
    try {
      const response = await fetch('/api/nba/research/rankings', { method: 'POST', headers: {
        'content-type': 'application/json', ...(access ? { 'x-deepside-research-share': access } : {}) },
        body: JSON.stringify({ researchSessionId: sessionId, date, page: nextPage, pageSize, sort: requestedSort,
          lowThreshold: requestedLowOnly, straightOnly: requestedStraightOnly }) });
      const payload = await response.json() as { page: number; exactTotal: number; hasMore: boolean;
        code?: string; diagnostics?: NBAResearchPageDiagnostics; nbaPresentation: NBAClientPresentation };
      if (!response.ok && response.status === 503 && payload.code === 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE'
        && operatorSession && onQuoteRefresh) {
        await onQuoteRefresh(requestedSort, requestedLowOnly);
        return;
      }
      if (!response.ok) throw new Error(payload.code === 'NBA_SLATE_QUOTE_REFRESH_CANDIDATE'
        ? 'Current NBA quotes expired. A separately authorized refresh is required; no quote request was made.'
        : 'Saved research is unavailable or access was denied. No new research or quote refresh was started.');
      if (payload.diagnostics?.quoteRefreshRequired) {
        if (!operatorSession || !onQuoteRefresh) {
          throw new Error('Current NBA quotes expired. A separately authorized refresh is required; no quote request was made.');
        }
        await onQuoteRefresh(requestedSort, requestedLowOnly);
        return;
      }
      if (!Array.isArray(payload.nbaPresentation.researchRankings)) throw new Error('Saved research ranking proof is unavailable.');
      const ranked = new Map(payload.nbaPresentation.researchRankings.map(row => [row.candidateId, row]));
      setSavedPage({ page: payload.page, total: payload.exactTotal, hasMore: payload.hasMore,
        diagnostics: payload.diagnostics, rows: payload.nbaPresentation.picks.flatMap(pick => {
          const row = ranked.get(pick.candidateId);
          return row ? [{ pick, score: row.researchScore, supportingEvidence: row.supportingEvidence,
            counterEvidence: row.counterEvidence, limitations: row.limitations }] : [];
        }) });
      setPage(0);
    } catch (issue) { setError(issue instanceof Error ? issue.message : 'Saved research is unavailable.'); }
    finally {
      requestInFlight.current = false;
      setLoading(false);
      const pending = pendingPageRequest.current;
      pendingPageRequest.current = null;
      if (pending && (pending.page !== nextPage || pending.sort !== requestedSort || pending.lowOnly !== requestedLowOnly
        || pending.straightOnly !== requestedStraightOnly)) {
        void loadSavedPage(pending.page, pending.sort, pending.lowOnly, pending.straightOnly);
      }
    }
  }
  const loadInitialPage = useEffectEvent(() => { void loadSavedPage(1); });
  useEffect(() => {
    if (!operatorSession || !sessionId || !date) return;
    if (verifiedInitialRankings && !initialLowOnly) return;
    const timer = window.setTimeout(loadInitialPage, 0);
    return () => window.clearTimeout(timer);
  }, [operatorSession, sessionId, date, verifiedInitialRankings, initialLowOnly]);
  const pageRows = operatorSession && !savedPage && !(verifiedInitialRankings && sort === initialSort && !lowOnly && !straightOnly)
    ? [] : activeRows;
  const visibleRows = limit == null ? pageRows : pageRows.slice(0, savedPage ? Math.max(0, limit - start) : limit);
  return <section aria-label="Research Rankings" className="space-y-3 border-b border-white/10 pb-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-sm font-bold text-white">BEST</h2>
      <span className="text-[10px] font-semibold text-amber-200">PROVISIONAL RESEARCH · UNVALIDATED RESEARCH</span>
    </div>
    <p className="text-xs text-slate-400">BEST uses an unvalidated, equal-weight percentile heuristic combining supported probability, hypothetical value, evidence completeness, relative uncertainty and matchup evidence. Missing factors rank lowest. Not approved betting recommendations.</p>
    <div role="tablist" aria-label="Rank NBA research candidates" className="flex flex-wrap gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-1">
      {RESEARCH_SORTS.map(option => {
        const enabled = operatorSession || option.id === 'BEST' || (option.id === 'MOST_LIKELY'
          ? candidates.some(pick => hasSupportedProvisionalProbability(pick, now || undefined))
          : candidates.some(pick => hasSupportedProvisionalValue(pick, now || undefined)));
        return <button key={option.id} type="button" role="tab" aria-selected={!straightOnly && sort === option.id} disabled={!enabled}
          onClick={() => { setStraightOnly(false); setSort(option.id); setPage(0);
            if (operatorSession || savedPage || (total ?? 0) > rows.length) void loadSavedPage(1, option.id, lowOnly, false); }}
          className={`min-h-8 rounded-md px-3 text-xs font-semibold ${!straightOnly && sort === option.id ? 'bg-cyan-400/15 text-cyan-100' : 'text-slate-400 hover:text-white'} disabled:cursor-not-allowed disabled:opacity-30`}>{option.label}</button>;
      })}
      <button type="button" role="tab" aria-selected={straightOnly}
        disabled={!operatorSession && !candidates.some(pick => hasSupportedProvisionalProbability(pick, now || undefined))}
        onClick={() => { setStraightOnly(true); setLowOnly(false); setSort('MOST_LIKELY'); setPage(0);
          if (operatorSession || savedPage || (total ?? 0) > rows.length) void loadSavedPage(1, 'MOST_LIKELY', false, true); }}
        className={`min-h-8 rounded-md px-3 text-xs font-semibold ${straightOnly ? 'bg-cyan-400/15 text-cyan-100' : 'text-slate-400 hover:text-white'} disabled:cursor-not-allowed disabled:opacity-30`}>Straights</button>
    </div>
    <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={lowOnly}
      onChange={event => { const checked = event.target.checked; setLowOnly(checked); setPage(0);
        if (operatorSession || savedPage || (total ?? 0) > rows.length) void loadSavedPage(1, sort, checked); }} />LOW THRESHOLD</label>
    {visibleRows.length ? <ol start={start + 1} className="grid list-none grid-cols-1 gap-3 xl:grid-cols-2">
      {visibleRows.slice(savedPage ? 0 : start, savedPage ? pageSize : start + pageSize).map((row, index) => {
        const { pick } = row;
        return <li key={pick.candidateId} data-research-candidate-id={pick.candidateId} className="min-w-0">
          <Card pick={pick} recommended={false} rank={start + index + 1} researchRow={row} />
        </li>;
      })}
    </ol> : <p role="status" className="text-xs text-slate-400">{loading ? 'Loading current research rankings.' : straightOnly
      ? 'No current player-market selections at -180 or better have a supported provisional probability.' : sort !== 'BEST' ? sort === 'MOST_LIKELY'
      ? 'No current research candidates have a supported provisional probability; MOST LIKELY ordering is unavailable.'
      : 'No current research candidates have supported probability and exact-price value comparisons; BEST VALUE ordering is unavailable.'
      : expiredQuotes + expiredSavedQuotes > 0
      ? 'Saved sportsbook quotes are older than five minutes. Current research rankings are unavailable; saved evidence remains in diagnostics. No quote refresh was started.'
      : 'No current, scored candidates with supported-phase evidence. Unscored or unavailable research remains in diagnostics.'}</p>}
    <NBAResearchPageExclusions diagnostics={savedPage?.diagnostics ?? initialDiagnostics} />
    {!savedPage && activeRows.length > NBA_CARD_PAGE_SIZE && <nav aria-label="Research ranking pages" className="flex items-center justify-between gap-2 text-xs text-slate-300">
      <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="min-h-9 disabled:opacity-30">Previous rankings</button>
      <span>{start + 1}-{Math.min(start + NBA_CARD_PAGE_SIZE, visibleRows.length)} of {visibleRows.length}</span>
      <button type="button" disabled={current === lastPage} onClick={() => setPage(current + 1)} className="min-h-9 disabled:opacity-30">Next rankings</button>
    </nav>}
    {sessionId && date && (savedPage || (total ?? 0) > rows.length) && <nav aria-label="Saved research pages" className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
      {savedPage ? <>
        <button type="button" disabled={loading || savedPage.page === 1} onClick={() => void loadSavedPage(savedPage.page - 1)} className="min-h-9 disabled:opacity-30">Previous saved page</button>
        <span>Page {savedPage.page} · {savedPage.total} currently eligible</span>
        <button type="button" disabled={loading || !savedPage.hasMore || Boolean(limit && savedPage.page * pageSize >= limit)} onClick={() => void loadSavedPage(savedPage.page + 1)} className="min-h-9 disabled:opacity-30">Next saved page</button>
      </> : <button type="button" disabled={loading} onClick={() => void loadSavedPage(1)} className="min-h-9 text-cyan-200 disabled:opacity-30">Browse all {total} saved research candidates</button>}
      {loading && <span role="status">Loading saved research</span>}
    </nav>}
    {error && <p role="alert" className="text-xs text-amber-200">{error}</p>}
  </section>;
}

function PaginatedCards({ picks, recommended }: { picks: PresentedPick[]; recommended: boolean }) {
  const [page, setPage] = useState(0);
  const section = useRef<HTMLDivElement>(null);
  const lastPage = Math.max(0, Math.ceil(picks.length / NBA_CARD_PAGE_SIZE) - 1);
  const current = Math.min(page, lastPage);
  const start = current * NBA_CARD_PAGE_SIZE;
  const label = recommended ? 'Recommendation pages' : 'Research pages';
  function go(next: number) {
    setPage(next);
    section.current?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
  const navigation = picks.length > NBA_CARD_PAGE_SIZE && <nav aria-label={label} className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-y border-white/10 py-2 text-xs text-slate-300">
    <span role="status" aria-live="polite">{start + 1}-{Math.min(start + NBA_CARD_PAGE_SIZE, picks.length)} of {picks.length.toLocaleString()} outcomes</span>
    <div className="flex items-center gap-2">
      <button type="button" aria-label="Previous page" title="Previous page" disabled={current === 0} onClick={() => go(current - 1)} className="flex h-9 w-9 items-center justify-center rounded-md border border-white/15 text-lg hover:bg-white/10 disabled:opacity-30">&larr;</button>
      <label className="flex items-center gap-2">Page
        <input key={current} type="number" min={1} max={lastPage + 1} step={1} defaultValue={current + 1}
          aria-label={recommended ? 'Recommendation page' : 'Research page'}
          onBlur={event => { const next = event.currentTarget.valueAsNumber; if (Number.isInteger(next) && next >= 1 && next <= lastPage + 1) go(next - 1); }}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } }}
          className="h-9 w-16 rounded-md border border-white/15 bg-[#050b18] px-2 text-white" />
        <span>of {lastPage + 1}</span>
      </label>
      <button type="button" aria-label="Next page" title="Next page" disabled={current === lastPage} onClick={() => go(current + 1)} className="flex h-9 w-9 items-center justify-center rounded-md border border-white/15 text-lg hover:bg-white/10 disabled:opacity-30">&rarr;</button>
    </div>
  </nav>;
  return <div ref={section} className="min-w-0 scroll-mt-4 space-y-3">
    {navigation}
    <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{picks.slice(start, start + NBA_CARD_PAGE_SIZE).map((pick, index) =>
      <Card key={pick.candidateId} pick={pick} recommended={recommended} rank={recommended ? start + index + 1 : undefined} />)}</div>
    {navigation}
  </div>;
}

/** Client-side reorder of already-qualified picks; never changes which picks qualify. */
export function rankQualifiedNBAPicks(picks: PresentedPick[], sort: PresentationSort): PresentedPick[] {
  const actionable = picks.some(pick => pick.availabilityEvidence?.actionable === false)
    ? picks.filter(pick => pick.availabilityEvidence?.actionable !== false) : picks;
  if (sort === 'BEST') return actionable;
  const key = (pick: PresentedPick) => canShowMetrics(pick)
    ? sort === 'MOST_LIKELY' ? pick.metrics.trueProbability : pick.metrics.evPercent : null;
  return [...actionable].sort((first, second) => (key(second) ?? -Infinity) - (key(first) ?? -Infinity));
}

function noQualifiedSummary(picks: PresentedPick[]): string[] {
  const pass = picks.filter(pick => pick.tierDecision?.pickTier === 'PASS').length;
  const unpriced = picks.filter(pick => !isPriced(pick)).length;
  const unsupported = picks.filter(pick => isPriced(pick) && !isSupportedPhase(pick)).length;
  const failed = new Map<string, number>();
  const publicationReasons = [...new Set(picks.filter(pick => !isNBAPublicationEligible(pick.publicationEligibility))
    .map(pick => pick.publicationEligibility?.reason ?? 'No reviewed model-specific probability and EV publication authorization exists.'))];
  for (const pick of picks) for (const reason of pick.tierDecision?.tierRequirementsFailed ?? []) failed.set(reason, (failed.get(reason) ?? 0) + 1);
  const top = [...failed.entries()].sort((a, b) => b[1] - a[1]);
  return [
    `${picks.length.toLocaleString()} candidates researched; none passed every publication gate.`,
    ...publicationReasons,
    ...(pass ? [`${pass.toLocaleString()} failed qualification (PASS).`] : []),
    ...(unpriced ? [`${unpriced.toLocaleString()} lacked a current verified sportsbook price.`] : []),
    ...(unsupported ? [`${unsupported.toLocaleString()} are outside a verified regular-season or playoff phase.`] : []),
    ...top.map(([reason, count]) => `${reason} (${count.toLocaleString()})`),
  ];
}

/** Single qualification rule shared by the cards and the page summary counts. */
export function qualifiedNBAPicks(presentation: NBAClientPresentation): PresentedPick[] {
  const selected = new Set(presentation.recommendedCandidateIds ?? presentation.picks.filter(pick => pick.disposition === 'RECOMMENDED').map(pick => pick.candidateId));
  return presentation.picks.filter(pick => hasValidatedMetrics(pick)
    && pick.availabilityEvidence?.actionable !== false
    && selected.has(pick.candidateId) && pick.tierDecision != null
    && pick.tierDecision.pickTier !== 'PASS' && pick.disposition !== 'PASS' && pick.disposition !== 'RESEARCH_ONLY' && pick.disposition !== 'UNPRICED'
    && isPriced(pick) && isSupportedPhase(pick));
}

export function NBAPresentationCards({ presentation, researchSessionId, date, researchTotal, operatorSession, maxResults, initialLowOnly,
  verifiedInitialRankings, initialSortOverride, initialLowOnlyOverride, onQuoteRefresh }: {
  presentation: NBAClientPresentation; researchSessionId?: string | null; date?: string; researchTotal?: number; operatorSession?: boolean;
  maxResults?: number | null; initialLowOnly?: boolean; verifiedInitialRankings?: boolean;
  initialSortOverride?: PresentationSort; initialLowOnlyOverride?: boolean;
  onQuoteRefresh?: (sort: PresentationSort, lowOnly: boolean) => Promise<void> | void;
}) {
  const [sort, setSort] = useState<PresentationSort>(presentation.requestedSort);
  const [, setQuoteClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setQuoteClock(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const qualified = qualifiedNBAPicks(presentation);
  const ids = new Set(qualified.map(pick => pick.candidateId));
  const ranked = rankQualifiedNBAPicks(qualified, sort);
  const picksById = new Map(presentation.picks.map(pick => [pick.candidateId, pick]));
  const research = verifiedInitialRankings && operatorSession && !initialLowOnly
    ? (presentation.researchRankings ?? []).flatMap(row => {
      const pick = picksById.get(row.candidateId);
      return pick && !ids.has(pick.candidateId) && researchRankingExclusions(pick).length === 0
        ? [{ pick, score: row.researchScore, supportingEvidence: row.supportingEvidence,
          counterEvidence: row.counterEvidence, limitations: row.limitations }] : [];
    })
    : rankNBAResearchCandidates(presentation.picks.filter(pick => !ids.has(pick.candidateId)), undefined, presentation.requestedSort);
  const diagnostics = presentation.picks.filter(pick => !ids.has(pick.candidateId));
  const expiredQuotes = diagnostics.filter(hasExpiredNBAResearchQuote).length;
  const modelGroups = [
    { label: 'MOST LIKELY', sort: 'MOST_LIKELY' as const,
      empty: 'No candidates have a supported probability estimate. See WATCHLIST for researched outcomes and missing evidence.' },
    { label: 'BEST VALUE', sort: 'BEST_VALUE' as const,
      empty: 'No candidates have a supported positive price advantage. No +EV claim is available.' },
  ].map(group => ({ ...group, picks: [
    ...rankQualifiedNBAPicks(qualified, group.sort).filter(pick => group.sort !== 'BEST_VALUE' || (pick.metrics.evPercent ?? 0) > 0),
    ...rankNBAResearchCandidates(diagnostics, undefined, group.sort).map(row => row.pick)
      .filter(pick => group.sort !== 'BEST_VALUE' || (pick.provisionalModel?.evPercent ?? 0) > 0),
  ].sort((first, second) => {
    const metric = (pick: PresentedPick) => ids.has(pick.candidateId)
      ? group.sort === 'MOST_LIKELY' ? (pick.metrics.trueProbability ?? 0) / 100 : pick.metrics.evPercent ?? 0
      : group.sort === 'MOST_LIKELY' ? pick.provisionalModel?.probability ?? 0 : pick.provisionalModel?.evPercent ?? 0;
    return metric(second) - metric(first);
  }).slice(0, 3) }));
  const lowThresholdResearch = rankNBAResearchCandidates(diagnostics).map(row => row.pick)
    .filter(isLowThresholdNBAPlayerProp).toSorted((first, second) => {
    const probability = (pick: PresentedPick) => hasSupportedProvisionalProbability(pick)
      ? pick.provisionalModel!.probability! : -1;
    return probability(second) - probability(first) || first.candidateId.localeCompare(second.candidateId);
  }).slice(0, 3);
  return <div className="space-y-5" data-nba-presentation={presentation.schemaVersion}>
    <ResearchRankings key={`rankings.${researchSessionId}.${research[0]?.pick.candidateId}.${research.length}`} rows={research}
      candidates={presentation.picks.filter(pick => !ids.has(pick.candidateId))}
      initialSort={initialSortOverride ?? presentation.requestedSort}
      sessionId={researchSessionId} date={date} total={researchTotal} expiredQuotes={expiredQuotes}
      initialDiagnostics={presentation.pageDiagnostics} operatorSession={operatorSession} maxResults={maxResults}
      initialLowOnly={initialLowOnlyOverride ?? initialLowOnly}
      verifiedInitialRankings={verifiedInitialRankings} onQuoteRefresh={onQuoteRefresh} />
    {!operatorSession && modelGroups.map(group => <section key={group.label} aria-label={group.label} className="space-y-3 border-b border-white/10 pb-5">
      <h2 className="text-sm font-bold text-white">{group.label}</h2>
      {group.picks.length ? <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">{group.picks.map((pick, index) =>
        <Card key={pick.candidateId} pick={pick} recommended={ids.has(pick.candidateId)} rank={index + 1} />)}</div>
        : <p role="status" className="text-xs text-slate-400">{group.empty}</p>}
    </section>)}
    {!operatorSession && <section aria-label="LOW THRESHOLD" className="space-y-3 border-b border-white/10 pb-5">
      <h2 className="text-sm font-bold text-white">LOW THRESHOLD</h2>
      <p className="text-xs text-slate-400">Existing market-specific line limits. This label is not a probability, value claim, or recommendation.</p>
      {lowThresholdResearch.length ? <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
        {lowThresholdResearch.map((pick, index) => <Card key={pick.candidateId} pick={pick} recommended={false} rank={index + 1} />)}
      </div> : <p role="status" className="text-xs text-slate-400">No current low-threshold research candidates.</p>}
    </section>}
    <h2 className="text-sm font-bold text-white">Validated Picks</h2>
    {qualified.length > 0 ? <section aria-label="Qualified picks" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-black uppercase tracking-[0.2em] text-slate-300">Qualified picks · {qualified.length}</h2>
        <div role="tablist" aria-label="Rank qualified picks" className="flex gap-1 rounded-lg border border-white/10 bg-white/[0.03] p-1">
          {SORTS.map(option => <button key={option.id} type="button" role="tab" aria-selected={sort === option.id} onClick={() => setSort(option.id)}
            className={`min-h-8 rounded-md px-3 text-xs font-semibold ${sort === option.id ? 'bg-cyan-400/15 text-cyan-100' : 'text-slate-400 hover:text-white'}`}>{option.label}</button>)}
        </div>
      </div>
      <PaginatedCards key={`qualified.${sort}.${ranked[0]?.candidateId}.${ranked.length}`} picks={ranked} recommended />
    </section> : <section role="status" aria-label="No qualified picks" className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
      <p className="text-sm font-bold text-white">No qualified picks found</p>
      <p className="mt-1 text-xs text-slate-400">Research rankings above do not establish validated probability, EV, or an official betting tier.</p>
      {presentation.picks.length > 0 ? <ul className="mt-2 space-y-1 text-xs text-slate-400">{noQualifiedSummary(presentation.picks).map(line => <li key={line}>{line}</li>)}</ul>
        : <p className="mt-1 text-xs text-slate-400">No priced NBA candidates were available for this slate.</p>}
      <p className="mt-2 text-xs text-slate-500">DeepSide does not lower its requirements to force picks.</p>
    </section>}
    {!operatorSession && <section aria-label="WATCHLIST" className="space-y-3 border-t border-white/10 pt-4">
      <h2 className="text-sm font-bold text-white">WATCHLIST · {diagnostics.length.toLocaleString()} not qualified</h2>
      <p className="text-xs text-slate-400">Researched outcomes, not approved wagers. Stale or unavailable prices cannot qualify.
        {presentation.delivery ? ` · ${presentation.delivery.totalCandidates.toLocaleString()} outcomes researched` : ''}
      </p>
      <details className="text-xs text-amber-200"><summary className="cursor-pointer py-1">Research Diagnostics · Qualification limitations</summary>
        <ul className="mt-2 space-y-1">{[...new Set(diagnostics.flatMap(researchRankingExclusions))].map(reason => <li key={reason}>{reason}</li>)}</ul>
      </details>
      {diagnostics.length ? <PaginatedCards key={`research.${diagnostics[0]?.candidateId}.${diagnostics.length}`} picks={diagnostics} recommended={false} />
        : <p className="text-xs text-slate-400">No additional researched candidates.</p>}
    </section>}
  </div>;
}
