"use client";

import Link from "next/link";
import Image from "next/image";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { PlayerHeadshot } from "../../components/PlayerHeadshot";
import { NBAOperatorSession } from "../../components/NBAOperatorSession";
import { rankDeepside2Research } from "../../lib/nba/deepside2/researchRanking";
import type { Deepside2GameResearchPrice } from "../../lib/nba/deepside2/gameResearchPricing";
import { validDeepside2GameResearchPrice } from "../../lib/nba/deepside2/gameResearchValidation";
import { NBA_TEAM_ABBREVIATIONS } from "../../lib/nba/teamAbbreviations";
import { DEEPSIDE2_RETAINED_HISTORICAL_RESULT } from "../../lib/nba/deepside2/retainedHistoricalResult";
import { SavedNBAResearchHistory } from "../../components/NBAPresentationCards";
import { isValidSlateDate } from "../../lib/dateModel";

const ENDPOINT = "/api/nba/deepside2/research";
const STORAGE_KEY = "deepside2.nba.research.job";
const TABS = [
  ["BEST", "Best"],
  ["MOST_LIKELY", "Most likely"],
  ["BEST_VALUE", "Best value"],
  ["LOW_THRESHOLD", "Low threshold"],
  ["STRAIGHTS", "Straights"],
] as const;
type ViewKey = (typeof TABS)[number][0];
const LIVE_TABS = TABS;
type LiveViewKey = (typeof LIVE_TABS)[number][0];
type Status = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
type Source = { provider: string; url: string | null; updatedAt: string | null };
type Evidence = { detail: string; state: string; metric?: string; capturedValue?: string | null; sourceRefs: Source[]; missingReasons: string[] };
type Card = {
  id: string; player: string; playerId: number; team: string; opponent: string; market: string; side: string;
  line: number; book: string; americanOdds: number; projectedStat: number; probability: number;
  pushProbability: number; capturedExpectedValuePercent: number; hypotheticalExpectedValuePercent: number | null;
  sampleSize: number; reliability: string; explanations: string[]; contextMissing: string[];
  evidence: Evidence[]; evidenceCount: number; evidenceKey?: string; lowThreshold: boolean;
  result: { status: string; grade: string | null; actual: number | null; reason: string | null; sourceUrl: string | null; sportsbookSettlement: "UNVERIFIED" };
};
type View = {
  sort: ViewKey; status: "HISTORICAL_ONLY"; current: false; validated: false; prospectivePrediction: false; oddsExpired: true; modelBindingVerified: false;
  quoteReceiptAuthenticated: false; sportsbookSettlement: "UNVERIFIED"; cards: Card[];
  dataDate: string; capturedAt: string; candidateCount: number; displayedCandidateCount: number;
  excludedByOddsRestriction: number; limitations: string[];
};
type Job = {
  jobId: string; mode: "HISTORICAL_ONLY" | "LIVE_RESEARCH"; status: Status; phase: string; revision: number; targetDate: string | null;
  results?: { schema: string; views: Record<Exclude<ViewKey, "STRAIGHTS">, View> & Partial<Record<"STRAIGHTS", View>>;
    evidenceSets?: Record<string, Evidence[]> };
  liveResearch?: LiveResearch;
  pricingRefresh?: "PENDING" | "FAILED" | "UNAVAILABLE";
};
type StoredResearch = { version: 1; jobId: string; query: string; targetDate?: string };
type LiveResearch = {
  schema: string; status: "RESEARCH_ONLY" | "PARTIAL" | "SOURCE_UNAVAILABLE" | "NO_ELIGIBLE_GAMES";
  targetDate: string; capturedAt: string; sourceCaptureCount: number; scheduleFailureCode: string | null;
  gameCount: number; games: LiveGame[]; marketCoverage: LiveMarketCoverage[];
  expiredPriceCount?: number;
  rankedPlays: []; limitations: string[];
};
type LiveGame = {
  gameId: string; matchup: string; tipoff: string; status: "RESEARCHED" | "PARTIAL" | "EXPIRED" | "UNAVAILABLE";
  teams?: { away: { id: number; abbreviation: string }; home: { id: number; abbreviation: string } };
  contextFailureCode: string | null; teamFailures: string[];
  sources: { provider: string; url: string; sha256: string; capturedAt: string }[];
  playerCount: number;
  gamePricedResearch?: Deepside2GameResearchPrice[];
  playerMarkets: {
    playerId: number; playerName: string; teamId: number;
    evidence: LiveEvidence[];
    markets: LivePlayerMarket[];
  }[];
  gameModel: {
    version: string; validationStatus: "UNVALIDATED"; sourceBinding: null; status: string;
    projectedHomeScore: number | null; projectedAwayScore: number | null; projectedMargin: number | null;
    projectedTotal: number | null; homeWinProbability: number | null; risks: string[];
  } | null;
};
type LiveEvidence = {
  id: string; kind: string; state: string; metric: string; value: unknown; detail: string; missingReasons: string[];
  sourceRefs: { provider: string; url: string; fetchedAt: string; freshness: string; sha256: string | null }[];
};
type LivePlayerMarket = {
  id: string; market: string; label: string; projection: number | null; uncertainty: number | null;
  expectedMinutes: number | null; sampleSize: number; usableSampleSize: number; reliability: string;
  reasons: string[]; modelBinding: { revision: string; sourceHash: string; runtimeHash: string; inputHash: string; outputHash: string } | null;
  probabilities: null; expectedValuePercent: null; classification: "UNVALIDATED_RESEARCH";
  pricedResearch?: LivePrice[];
};
type LivePrice = {
  line: number; direction: "over" | "under"; americanOdds: number; sportsbook: string;
  quoteTimestamp: string; observedAt: string; expiresAt: string; providerTipoff?: string; receiptHash: string;
  probabilities: { over: number; under: number; push: number } | null; expectedValuePercent: number | null;
  modelBinding: { revision: string; sourceHash: string; runtimeHash: string; inputHash: string; outputHash: string };
  sourceStatus: "VERIFIED_AT_CAPTURE"; validationStatus: "UNVALIDATED";
};
type LiveMarketCoverage = {
  id: string; status: "CONNECTED" | "PARTIAL" | "NO_DATA"; researchedCandidates: number;
  modelValidation: "UNVALIDATED"; quoteAcquisition: "NOT_AUTHORIZED"; ranking: "DISABLED"; publication: "DISABLED";
};

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const JOB_ID = /^[a-f0-9]{64}$/;
const NBA_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NBA_GAME_ID = /^[A-Za-z0-9_-]{1,64}$/;
export function scopedNBAResearch(search: string):
  { date: string; gameId: string | null; gameSelectionRequested: boolean } | null {
  const params = new URLSearchParams(search);
  const date = params.get("date");
  if (params.get("sport")?.toLowerCase() !== "nba" || !isValidSlateDate(date)) return null;
  const requestedGameId = params.get("gameId");
  return { date, gameId: requestedGameId && NBA_GAME_ID.test(requestedGameId) ? requestedGameId : null,
    gameSelectionRequested: params.has("gameId") };
}

function linkedNBAResearch(search: string): { sessionId: string; date: string } | null {
  const params = new URLSearchParams(search);
  const sessionId = params.get("researchSessionId");
  const date = params.get("date");
  return params.get("sport")?.toLowerCase() === "nba" && sessionId && NBA_SESSION_ID.test(sessionId)
    && date && /^\d{4}-\d{2}-\d{2}$/.test(date)
    && Number.isFinite(Date.parse(`${date}T00:00:00Z`))
    && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date
    ? { sessionId, date } : null;
}
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const nullableString = (value: unknown) => value === null || typeof value === "string";
const nullableNumber = (value: unknown) => value === null || finite(value);

class ResearchRequestError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}

function validEvidence(item: unknown): item is Evidence {
  return record(item) && typeof item.detail === "string" && typeof item.state === "string"
    && (item.metric === undefined || typeof item.metric === "string")
    && (item.capturedValue === undefined || nullableString(item.capturedValue) && (item.capturedValue?.length ?? 0) <= 1024)
    && strings(item.missingReasons) && Array.isArray(item.sourceRefs)
    && item.sourceRefs.every((source: unknown) => record(source) && typeof source.provider === "string"
      && nullableString(source.url) && nullableString(source.updatedAt));
}

function validCard(value: unknown): value is Card {
  if (!record(value) || !record(value.result)) return false;
  const result = value.result;
  return ["id", "player", "team", "opponent", "market", "side", "book", "reliability"].every(key => typeof value[key] === "string")
    && ["playerId", "line", "americanOdds", "projectedStat", "probability", "pushProbability", "capturedExpectedValuePercent", "sampleSize", "evidenceCount"].every(key => finite(value[key]))
    && Number.isSafeInteger(value.playerId) && Number(value.playerId) > 0
    && Number.isSafeInteger(value.americanOdds) && (value.americanOdds as number) >= -600
    && ((value.americanOdds as number) <= -100 || (value.americanOdds as number) >= 100)
    && (value.probability as number) >= 0 && (value.probability as number) <= 1
    && (value.pushProbability as number) >= 0 && (value.pushProbability as number) <= 1
    && nullableNumber(value.hypotheticalExpectedValuePercent) && typeof value.lowThreshold === "boolean"
    && strings(value.explanations) && strings(value.contextMissing) && Array.isArray(value.evidence)
    && value.evidence.every(validEvidence)
    && ["GRADED", "REJECTED"].includes(String(result.status)) && nullableString(result.grade) && nullableNumber(result.actual)
    && nullableString(result.reason) && nullableString(result.sourceUrl) && result.sportsbookSettlement === "UNVERIFIED";
}

function validLivePrice(value: unknown, tipoff: string, capturedAt: string): value is LivePrice {
  if (!record(value) || !record(value.modelBinding) || !finite(value.line)
    || !["over", "under"].includes(String(value.direction)) || !Number.isInteger(value.americanOdds)
    || !finite(value.americanOdds) || value.americanOdds < -600
    || value.americanOdds > -100 && value.americanOdds < 100
    || typeof value.sportsbook !== "string" || !value.sportsbook.trim()
    || typeof value.quoteTimestamp !== "string" || typeof value.observedAt !== "string" || typeof value.expiresAt !== "string"
    || value.providerTipoff !== undefined && typeof value.providerTipoff !== "string"
    || typeof value.receiptHash !== "string" || !JOB_ID.test(value.receiptHash)
    || value.sourceStatus !== "VERIFIED_AT_CAPTURE" || value.validationStatus !== "UNVALIDATED"
    || typeof value.modelBinding.revision !== "string"
    || !["sourceHash", "runtimeHash", "inputHash", "outputHash"].every(key =>
      typeof value.modelBinding === "object" && value.modelBinding !== null
      && typeof (value.modelBinding as Record<string, unknown>)[key] === "string"
      && JOB_ID.test((value.modelBinding as Record<string, string>)[key]))
    || !nullableNumber(value.expectedValuePercent)) return false;
  const updated = Date.parse(value.quoteTimestamp), observed = Date.parse(value.observedAt);
  const captured = Date.parse(capturedAt), start = Date.parse(tipoff), expires = Date.parse(value.expiresAt);
  const providerStart = value.providerTipoff === undefined ? Infinity : Date.parse(value.providerTipoff);
  if (![updated, observed, captured, start, expires].every(Number.isFinite)
    || value.providerTipoff !== undefined && (!Number.isFinite(providerStart) || Math.abs(start - providerStart) > 900_000)
    || updated > observed || observed > captured || expires !== Math.min(updated + 300_000, start, providerStart)
    || expires <= captured) return false;
  if (value.probabilities === null) return value.expectedValuePercent === null;
  if (!record(value.probabilities) || !finite(value.probabilities.over) || !finite(value.probabilities.under)
    || !finite(value.probabilities.push) || [value.probabilities.over, value.probabilities.under, value.probabilities.push]
      .some(probability => probability < 0 || probability > 1)
    || Math.abs(value.probabilities.over + value.probabilities.under + value.probabilities.push - 1) > 1e-8) return false;
  if (value.expectedValuePercent === null) return true;
  const win = value.direction === "over" ? value.probabilities.over : value.probabilities.under;
  const loss = value.direction === "over" ? value.probabilities.under : value.probabilities.over;
  const payout = value.americanOdds > 0 ? value.americanOdds / 100 : 100 / -value.americanOdds;
  return Math.abs(value.expectedValuePercent - (win * payout - loss) * 100) < 1e-8;
}

function validJob(value: unknown, requireResults: boolean): value is Job {
  if (!record(value) || typeof value.jobId !== "string" || !value.jobId.trim() || value.jobId.length > 512
    || !["HISTORICAL_ONLY", "LIVE_RESEARCH"].includes(String(value.mode))
    || !["QUEUED", "RUNNING", "COMPLETED", "FAILED"].includes(String(value.status))
    || typeof value.phase !== "string" || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0
    || !nullableString(value.targetDate)
    || value.pricingRefresh !== undefined && !["PENDING", "FAILED", "UNAVAILABLE"].includes(String(value.pricingRefresh))) return false;
  if (value.status !== "COMPLETED" || (!requireResults && value.results === undefined)) return true;
  if (value.mode === "LIVE_RESEARCH") {
    const live = value.liveResearch;
    if (!record(live) || !["RESEARCH_ONLY", "PARTIAL", "SOURCE_UNAVAILABLE", "NO_ELIGIBLE_GAMES"].includes(String(live.status))
      || typeof live.targetDate !== "string" || typeof live.capturedAt !== "string"
      || !finite(live.sourceCaptureCount) || !finite(live.gameCount) || !Array.isArray(live.games)
      || live.expiredPriceCount !== undefined && (!Number.isSafeInteger(live.expiredPriceCount) || Number(live.expiredPriceCount) < 0)
      || live.games.length > 15 || live.gameCount !== live.games.length
      || !Array.isArray(live.marketCoverage) || live.marketCoverage.length !== 15
      || !Array.isArray(live.rankedPlays) || live.rankedPlays.length !== 0 || !strings(live.limitations)) return false;
    return live.games.every(game => record(game) && typeof game.gameId === "string" && typeof game.matchup === "string"
      && typeof game.tipoff === "string" && ["RESEARCHED", "PARTIAL", "EXPIRED", "UNAVAILABLE"].includes(String(game.status))
      && (game.teams === undefined || record(game.teams) && record(game.teams.away) && record(game.teams.home)
        && Number.isSafeInteger(game.teams.away.id) && Number.isSafeInteger(game.teams.home.id)
        && game.teams.away.id !== game.teams.home.id
        && typeof game.teams.away.abbreviation === "string" && typeof game.teams.home.abbreviation === "string"
        && game.matchup === `${game.teams.away.abbreviation} @ ${game.teams.home.abbreviation}`)
      && nullableString(game.contextFailureCode) && strings(game.teamFailures) && finite(game.playerCount)
      && Array.isArray(game.sources) && Array.isArray(game.playerMarkets)
      && (game.gamePricedResearch === undefined || Array.isArray(game.gamePricedResearch)
        && game.gamePricedResearch.every(price => validDeepside2GameResearchPrice(price, game.tipoff as string, live.capturedAt as string)))
      && game.sources.every(source => record(source) && typeof source.provider === "string" && typeof source.url === "string"
        && typeof source.sha256 === "string" && typeof source.capturedAt === "string")
      && game.playerMarkets.every(player => record(player) && finite(player.playerId) && typeof player.playerName === "string"
        && finite(player.teamId) && Array.isArray(player.evidence) && Array.isArray(player.markets) && player.markets.length === 11
        && player.evidence.every(evidence => record(evidence) && typeof evidence.id === "string" && typeof evidence.detail === "string"
          && typeof evidence.state === "string" && typeof evidence.metric === "string"
          && strings(evidence.missingReasons) && Array.isArray(evidence.sourceRefs)
          && evidence.sourceRefs.every(source => record(source) && typeof source.provider === "string" && typeof source.url === "string"
            && typeof source.fetchedAt === "string" && typeof source.freshness === "string"
            && nullableString(source.sha256)))
        && player.markets.every(market => record(market) && typeof market.id === "string" && typeof market.market === "string" && typeof market.label === "string"
          && nullableNumber(market.projection) && nullableNumber(market.uncertainty) && nullableNumber(market.expectedMinutes)
          && finite(market.sampleSize) && finite(market.usableSampleSize) && typeof market.reliability === "string"
          && strings(market.reasons) && market.probabilities === null && market.expectedValuePercent === null
          && market.classification === "UNVALIDATED_RESEARCH"
          && (market.pricedResearch === undefined || Array.isArray(market.pricedResearch)
            && market.pricedResearch.every(price => validLivePrice(price, game.tipoff as string, live.capturedAt as string))))))
      && live.marketCoverage.every(item => record(item) && typeof item.id === "string"
        && ["CONNECTED", "PARTIAL", "NO_DATA"].includes(String(item.status)) && finite(item.researchedCandidates)
        && item.modelValidation === "UNVALIDATED" && item.quoteAcquisition === "NOT_AUTHORIZED"
        && item.ranking === "DISABLED" && item.publication === "DISABLED");
  }
  if (!record(value.results) || !record(value.results.views)) return false;
  const views = value.results.views;
  const legacy = value.results.schema === "deepside2-historical-search-result/1";
  if (!legacy && !["deepside2-historical-search-result/2", "deepside2-historical-search-result/3"].includes(String(value.results.schema))) return false;
  const evidenceSets = value.results.evidenceSets;
  if (!legacy && (!record(evidenceSets) || Object.entries(evidenceSets).length > 575
    || Object.entries(evidenceSets).some(([key, evidence]) => !JOB_ID.test(key)
      || !Array.isArray(evidence) || evidence.length > 128 || !evidence.every(validEvidence)))) return false;
  return TABS.every(([key]) => {
    const view = views[key];
    if (legacy && key === "STRAIGHTS" && view === undefined) return true;
    return record(view) && view.sort === key && view.status === "HISTORICAL_ONLY"
      && view.current === false && view.validated === false && view.prospectivePrediction === false && view.oddsExpired === true
      && view.modelBindingVerified === false && view.quoteReceiptAuthenticated === false
      && view.sportsbookSettlement === "UNVERIFIED" && Array.isArray(view.cards)
      && view.cards.length <= (legacy ? 25 : 575) && view.cards.every(validCard)
      && (legacy || view.cards.every(card => {
        if (typeof card.evidenceKey !== "string" || !record(evidenceSets)) return false;
        const evidence = evidenceSets[card.evidenceKey];
        return Array.isArray(evidence) && evidence.length === card.evidenceCount
          && JSON.stringify(evidence.slice(0, 5)) === JSON.stringify(card.evidence);
      }))
      && finite(view.candidateCount) && finite(view.displayedCandidateCount)
      && finite(view.excludedByOddsRestriction) && typeof view.dataDate === "string"
      && typeof view.capturedAt === "string" && strings(view.limitations);
  });
}

async function readResponse(response: Response, requireResults = true): Promise<Job> {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const code = record(body) && typeof body.code === "string" ? body.code : "";
    const message = record(body) && typeof body.error === "string" ? body.error : `Request failed (HTTP ${response.status}).`;
    throw new ResearchRequestError(message, code);
  }
  let data: unknown;
  try {
    data = await response.json();
  } catch (cause) {
    throw new Error("The research response could not be decoded. Please retry.", { cause });
  }
  if (!validJob(data, requireResults)) throw new Error("The research service returned an invalid or incomplete response.");
  return data;
}

function safeUrl(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const allowed = ["site.api.espn.com", "site.web.api.espn.com", "www.espn.com", "espn.com"].includes(url.hostname)
      || url.hostname === "ak-static.cms.nba.com"
        && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(AM|PM)\.pdf$/.test(url.pathname)
        && !url.search && !url.hash;
    return url.protocol === "https:" && allowed
      && !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

function number(value: number | null, suffix = "") {
  return value === null ? "Unavailable" : `${Number(value.toFixed(2))}${suffix}`;
}
function percent(value: number) { return `${Number((value * 100).toFixed(1))}%`; }

function gameTime(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
  }).format(date) : "Game time unavailable";
}

function NBATeamLogo({ abbreviation }: { abbreviation: string }) {
  const [failed, setFailed] = useState(false);
  if (failed || !/^[A-Za-z]{2,4}$/.test(abbreviation)) return null;
  const upper = abbreviation.toUpperCase();
  const logoAbbreviation = upper === "NOP" ? "no" : upper === "UTA" ? "utah" : abbreviation.toLowerCase();
  return <Image src={`https://a.espncdn.com/i/teamlogos/nba/500/${logoAbbreviation}.png`}
    alt={`${abbreviation} team logo`} width={32} height={32} unoptimized
    className="h-8 w-8 shrink-0 object-contain" onError={() => setFailed(true)} />;
}

function HistoricalCard({ card, rank, evidence }: { card: Card; rank: number; evidence: Evidence[] }) {
  const resultUrl = safeUrl(card.result.sourceUrl);
  const teamAbbreviation = Object.hasOwn(NBA_TEAM_ABBREVIATIONS, card.team) ? NBA_TEAM_ABBREVIATIONS[card.team] : null;
  const [expanded, setExpanded] = useState(false);
  return (
    <article className="rounded-2xl border border-white/15 bg-[#0f1216] p-3 sm:px-4">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex h-10 min-w-10 shrink-0 items-center justify-center rounded-lg bg-zinc-700 px-2 text-sm font-bold text-white">#{rank}</span>
        <PlayerHeadshot sport="NBA" playerId={card.playerId} playerName={card.player} size={56} />
        {teamAbbreviation && <NBATeamLogo key={teamAbbreviation} abbreviation={teamAbbreviation} />}
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-bold leading-tight text-white">{card.player}</h3>
          <p className="mt-0.5 text-xs text-zinc-400">{card.team} vs {card.opponent} · Game time unavailable</p>
          <p className="mt-0.5 text-base font-semibold leading-tight text-zinc-200">{card.market.replaceAll("_", " ")} — {card.side} {number(card.line)}</p>
        </div>
        <div className="text-xs font-semibold text-amber-200">Historical · Expired · Unvalidated
          {card.lowThreshold && <p className="mt-1 text-emerald-400">LOW THRESHOLD</p>}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 border-t border-white/5 pt-3 text-xs sm:grid-cols-4">
        <div><p className="text-zinc-400">Archived projection</p><p className="mt-0.5 text-sm font-semibold text-zinc-200">{number(card.projectedStat)}</p></div>
        <div><p className="text-zinc-400">Est. probability</p><p className="mt-0.5 text-sm font-semibold text-zinc-200">{percent(card.probability)} <span className="text-xs font-normal text-zinc-500">· push {percent(card.pushProbability)}</span></p></div>
        <div><p className="text-zinc-400">Hypothetical EV</p><p className="mt-0.5 text-sm font-semibold text-zinc-200">{number(card.hypotheticalExpectedValuePercent, "%")}</p></div>
        <div><p className="font-semibold text-zinc-300">Archived odds · {card.book}</p><p className="mt-0.5 text-base font-bold text-white">{card.americanOdds > 0 ? "+" : ""}{card.americanOdds}</p></div>
      </div>
      <details className="group mt-3 border-t border-white/5 pt-2" onToggle={event => setExpanded(event.currentTarget.open)}>
        <summary className="cursor-pointer text-xs font-semibold text-emerald-300 hover:text-emerald-200">Explanation, sources &amp; outcome</summary>
        {expanded && <div className="mt-4 space-y-4 text-sm leading-relaxed text-zinc-300">
          <div><p className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">Archived explanation</p>{card.explanations.length ? <ul className="list-disc space-y-1 pl-4">{card.explanations.map((text, i) => <li key={i}>{text}</li>)}</ul> : <p>Unavailable.</p>}</div>
          <p>Sample size: {card.sampleSize} · Reliability: {card.reliability} · Captured EV: {number(card.capturedExpectedValuePercent, "%")}. Estimates are unvalidated.</p>
          <div><p className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">Missing context</p>{card.contextMissing.length ? <ul className="list-disc space-y-1 pl-4">{card.contextMissing.map((text, i) => <li key={i}>{text}</li>)}</ul> : <p>None listed in the archive; this does not establish completeness.</p>}</div>
          <div><p className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">Sources · {evidence.length} shown / {card.evidenceCount} recorded</p>
            {evidence.length ? <ul className="space-y-3">{evidence.map((item, i) => <li key={i}><p>{item.detail} <span className="text-zinc-500">({item.state})</span></p>{item.capturedValue != null && <p className="break-words text-xs text-zinc-300">{item.metric ?? "Captured value"}: {item.capturedValue}</p>}{item.missingReasons.map((reason, j) => <p className="text-zinc-400" key={j}>Missing: {reason}</p>)}{item.sourceRefs.map((source, j) => {
              const href = safeUrl(source.url);
              return <p className="text-xs text-zinc-400" key={j}>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline underline-offset-2">{source.provider}</a> : source.provider}{source.updatedAt ? ` · ${source.updatedAt}` : ""}</p>;
            })}</li>)}</ul> : <p>No source details supplied.</p>}
          </div>
          <div><p className="mb-1 text-xs font-semibold uppercase tracking-wider text-zinc-500">Historical outcome · settlement unverified</p><p>{card.result.status === "GRADED" ? `Archive grade: ${card.result.grade ?? "unavailable"} · actual: ${number(card.result.actual)}` : "Outcome unavailable or rejected."} {card.result.reason ? `Reason: ${card.result.reason}` : ""} {resultUrl && <a href={resultUrl} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline underline-offset-2">Outcome source</a>}</p></div>
        </div>}
      </details>
    </article>
  );
}

function LivePlayerResearchCard({ player }: { player: LiveGame["playerMarkets"][number] }) {
  const [expanded, setExpanded] = useState(false);
  const [evidenceExpanded, setEvidenceExpanded] = useState(false);
  return (
    <details className="rounded-xl border border-white/5 bg-black/10 p-3"
      onToggle={event => {
        const isOpen = event.currentTarget.open;
        setExpanded(isOpen);
        if (!isOpen) setEvidenceExpanded(false);
      }}>
      <summary className="cursor-pointer text-sm font-semibold text-zinc-200">{player.playerName} <span className="font-normal text-zinc-500">· {player.markets.filter(market => market.projection !== null).length}/11 markets projected</span></summary>
      {expanded ? <>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {player.markets.map(market => <div key={market.id} className="rounded-lg border border-white/5 p-3">
            <p className="text-xs font-semibold text-zinc-300">{market.label}</p>
            <p className="mt-1 text-sm text-white">{number(market.projection)} <span className="text-xs text-zinc-500">± {number(market.uncertainty)}</span></p>
            <p className="mt-1 text-[11px] text-zinc-500">Minutes {number(market.expectedMinutes)} · sample {market.usableSampleSize}/{market.sampleSize} · {market.reliability.toLowerCase()}</p>
            <p className="mt-1 text-[10px] font-semibold uppercase tracking-wider text-amber-200">Unvalidated research</p>
            {market.reasons.length > 0 ? <p className="mt-1 text-[11px] text-zinc-500">{market.reasons.join(" · ")}</p> : null}
          </div>)}
        </div>
        <details className="mt-3 border-t border-white/5 pt-3"
          onToggle={event => setEvidenceExpanded(event.currentTarget.open)}>
          <summary className="cursor-pointer text-xs font-semibold text-emerald-300">Research evidence &amp; supporting sources ({player.evidence.length})</summary>
          {evidenceExpanded ? <ul className="mt-3 space-y-3 text-xs text-zinc-300">
            {player.evidence.map(item => <li key={item.id}>
              <p>{item.detail} <span className="text-zinc-500">({item.state.toLowerCase()})</span></p>
              {item.value !== null && item.value !== undefined ? <p className="mt-1 text-zinc-400">{item.metric}: {typeof item.value === "string" ? item.value : JSON.stringify(item.value)}</p> : null}
              {item.missingReasons.map((reason, index) => <p key={index} className="mt-1 text-amber-100/70">Missing: {reason}</p>)}
              <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{item.sourceRefs.map((source, index) => {
                const href = safeUrl(source.url);
                return <li key={`${source.url}-${index}`}>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline underline-offset-2">{source.provider} · {source.fetchedAt} · {source.freshness.toLowerCase()}</a> : <span>{source.provider} · {source.fetchedAt} · {source.freshness.toLowerCase()}</span>}</li>;
              })}</ul>
            </li>)}
            {player.evidence.length === 0 ? <li>No individual research evidence was available for this player.</li> : null}
          </ul> : null}
        </details>
      </> : null}
    </details>
  );
}

function LiveGameResearchCard({ game }: { game: LiveGame }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="rounded-2xl border border-white/10 bg-[#101512] p-4 sm:p-5"
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="cursor-pointer list-none">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h3 className="font-semibold text-white">{game.matchup}</h3><p className="mt-1 text-xs text-zinc-500">{game.tipoff} · {game.playerCount} players in roster · {game.sources.length} supporting sources</p></div>
          <span className="rounded-full border border-amber-400/20 bg-amber-400/5 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-200">{game.status.toLowerCase().replaceAll("_", " ")}</span>
        </div>
      </summary>
      {expanded ? <>
        {game.gameModel ? <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/5 pt-4 text-xs sm:grid-cols-4">
          <p className="col-span-full text-zinc-500">Game model: {game.gameModel.status.toLowerCase().replaceAll("_", " ")} · unvalidated</p>
          <div><p className="text-zinc-500">Home projection</p><p className="mt-1 text-zinc-200">{number(game.gameModel.projectedHomeScore)}</p></div>
          <div><p className="text-zinc-500">Away projection</p><p className="mt-1 text-zinc-200">{number(game.gameModel.projectedAwayScore)}</p></div>
          <div><p className="text-zinc-500">Total projection</p><p className="mt-1 text-zinc-200">{number(game.gameModel.projectedTotal)}</p></div>
          <div><p className="text-zinc-500">Unvalidated home-win estimate</p><p className="mt-1 text-zinc-200">{game.gameModel.homeWinProbability === null ? "Unavailable" : percent(game.gameModel.homeWinProbability)}</p></div>
        </div> : null}
        {game.sources.length > 0 ? <div className="mt-4 border-t border-white/5 pt-3 text-xs text-zinc-400">
          <p className="font-semibold uppercase tracking-wider text-zinc-500">Game sources</p>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2">{game.sources.map(source => {
            const href = safeUrl(source.url);
            return <li key={`${source.sha256}-${source.url}`}>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline underline-offset-2">{source.provider} · {source.capturedAt}</a> : <span>{source.provider} · {source.capturedAt}</span>}</li>;
          })}</ul>
        </div> : null}
        {game.contextFailureCode ? <p className="mt-3 text-xs text-amber-200">Context limitation: {game.contextFailureCode}</p> : null}
        {game.teamFailures.length > 0 ? <p className="mt-2 text-xs text-amber-200">Team data limitations: {game.teamFailures.join(", ")}</p> : null}
        <div className="mt-4 space-y-2 border-t border-white/5 pt-3">
          {game.playerMarkets.map(player => <LivePlayerResearchCard key={`${game.gameId}-${player.playerId}`} player={player} />)}
        </div>
      </> : null}
    </details>
  );
}

function ArchivedResearchPrices({ research, now }: { research: LiveResearch; now: number }) {
  const freshness = (expiresAt: string) => Date.parse(expiresAt) <= now
    ? "Expired — verified at capture; not current odds."
    : "Verified at capture; archived research, not a current recommendation.";
  const hasPrices = research.games.some(game => (game.gamePricedResearch?.length ?? 0) > 0
    || game.playerMarkets.some(player => player.markets.some(market => (market.pricedResearch?.length ?? 0) > 0)));
  return <div className="space-y-4">
    <p className="text-xs text-zinc-400">Captured {research.capturedAt}. Estimates are unvalidated; archived odds are not current picks.</p>
    {!hasPrices && <p className="text-xs text-zinc-400">No individual priced research was saved in this snapshot.</p>}
    {research.games.map(game => {
      const players = game.playerMarkets.filter(player => player.markets.some(market => market.pricedResearch?.length));
      const gamePrices = game.gamePricedResearch ?? [];
      if (!players.length && !gamePrices.length) return null;
      return <details key={game.gameId} className="rounded-xl border border-white/10 p-4">
        <summary className="cursor-pointer text-sm font-semibold text-zinc-200">{game.matchup} · {gameTime(game.tipoff)}</summary>
        {game.sources.length > 0 && <p className="mt-2 text-xs text-zinc-400">Sources: {game.sources.map((source, index) => {
          const href = safeUrl(source.url);
          return <span key={`${source.sha256}:${index}`}>{index ? " · " : ""}{href
            ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">{source.provider}</a>
            : source.provider}</span>;
        })}</p>}
        {gamePrices.map(price => <div key={`${price.receiptHash}:${price.marketId}:${price.selection}:${price.team}:${price.line}:${price.sportsbookKey}`}
          className="mt-3 border-t border-white/5 pt-3 text-xs text-zinc-300">
          <p>{price.marketId.replaceAll("_", " ")} · {price.team ? `${price.team} ` : ""}{price.selection}{price.line === null ? "" : ` ${number(price.line)}`} · {price.sportsbook} {price.americanOdds > 0 ? "+" : ""}{price.americanOdds}</p>
          <p className="mt-1">Projection {number(price.projection)} · Estimated probability {percent(price.winProbability)} · Estimated EV {number(price.expectedValuePercent, "%")}</p>
          <p className="mt-1 text-amber-200">{freshness(price.expiresAt)} Expires {price.expiresAt}</p>
        </div>)}
        {players.map(player => <details key={player.playerId} className="mt-3 border-t border-white/5 pt-3">
          <summary className="cursor-pointer text-xs font-semibold text-zinc-200">{player.playerName}</summary>
          {player.markets.flatMap(market => (market.pricedResearch ?? []).map(price =>
            <div key={`${market.id}:${price.receiptHash}:${price.direction}:${price.line}:${price.sportsbook}`} className="mt-3 text-xs text-zinc-300">
              <p>{market.label} · {price.direction} {number(price.line)} · {price.sportsbook} {price.americanOdds > 0 ? "+" : ""}{price.americanOdds}</p>
              <p className="mt-1">Projection {number(market.projection)} · Estimated probability {price.probabilities ? percent(price.probabilities[price.direction]) : "Unavailable"} · Estimated EV {number(price.expectedValuePercent, "%")}</p>
              <p className="mt-1 text-zinc-400">Minutes {number(market.expectedMinutes)} · Usable sample {market.usableSampleSize}. {market.reasons.join(" · ")}</p>
              <p className="mt-1 text-amber-200">{freshness(price.expiresAt)} Expires {price.expiresAt}</p>
            </div>))}
          <ul className="mt-3 space-y-1 text-xs text-zinc-400">{player.evidence.map(item => <li key={item.id}>
            {item.detail} ({item.state.toLowerCase()})
            {item.missingReasons.map((reason, index) => <span key={index} className="text-amber-200"> · Missing: {reason}</span>)}
            {item.sourceRefs.map((source, index) => {
              const href = safeUrl(source.url);
              return <span key={index}> · {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">{source.provider}</a> : source.provider}</span>;
            })}
          </li>)}</ul>
        </details>)}
      </details>;
    })}
  </div>;
}

type PricingSnapshotItem = {
  snapshotJobId: string; status: Status | "SUBMISSION_PENDING"; resultHash: string | null;
  receipts: { gameId: string; receiptHash: string }[];
};

function validPricingSnapshots(value: unknown): value is { items: PricingSnapshotItem[]; nextOffset: number | null } {
  return record(value) && Array.isArray(value.items) && value.items.length <= 128
    && (value.nextOffset === null || Number.isSafeInteger(value.nextOffset) && Number(value.nextOffset) >= 0)
    && value.items.every(item => record(item) && typeof item.snapshotJobId === "string" && JOB_ID.test(item.snapshotJobId)
      && ["QUEUED", "RUNNING", "COMPLETED", "FAILED", "SUBMISSION_PENDING"].includes(String(item.status))
      && (item.status === "COMPLETED" ? typeof item.resultHash === "string" && JOB_ID.test(item.resultHash) : item.resultHash === null)
      && Array.isArray(item.receipts) && item.receipts.length > 0 && item.receipts.length <= 15
      && item.receipts.every((receipt: unknown) => record(receipt) && typeof receipt.gameId === "string"
        && /^\d{1,20}$/.test(receipt.gameId) && typeof receipt.receiptHash === "string" && JOB_ID.test(receipt.receiptHash)));
}

async function readArchiveResponse(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`Saved pricing is unavailable (HTTP ${response.status}).`);
  try { return await response.json(); }
  catch (cause) { throw new Error("Saved pricing could not be decoded.", { cause }); }
}

function SavedResearchArchive({ jobId, targetDate }: { jobId: string; targetDate: string }) {
  const [items, setItems] = useState<PricingSnapshotItem[]>([]);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [snapshot, setSnapshot] = useState<LiveResearch | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const request = useRef<AbortController | null>(null);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (!snapshot || !open) return;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      setNow(Date.now());
      timer = setTimeout(refresh, 10_000);
    };
    refresh();
    return () => clearTimeout(timer);
  }, [snapshot, open]);

  async function loadPage(offset: number) {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError("");
    try {
      const params = new URLSearchParams({ jobId, pricingSnapshotsOffset: String(offset) });
      const result = await readArchiveResponse(await fetch(`${ENDPOINT}?${params}`, { cache: "no-store", signal: controller.signal }));
      if (!record(result) || result.jobId !== jobId || !validPricingSnapshots(result.pricingSnapshots)) {
        throw new Error("The saved pricing index could not be verified.");
      }
      const page = result.pricingSnapshots;
      if (page.nextOffset !== null && page.nextOffset <= offset) throw new Error("The saved pricing index could not be verified.");
      setItems(previous => offset === 0 ? page.items
        : [...previous, ...page.items.filter(item => !previous.some(old => old.snapshotJobId === item.snapshotJobId))]);
      setNextOffset(page.nextOffset);
      setLoaded(true);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Saved pricing is unavailable.");
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function openSnapshot(item: PricingSnapshotItem) {
    if (request.current || item.status !== "COMPLETED") return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true); setError("");
    try {
      const params = new URLSearchParams({ jobId, pricingSnapshotJobId: item.snapshotJobId });
      const response = await readArchiveResponse(await fetch(`${ENDPOINT}?${params}`, { cache: "no-store", signal: controller.signal }));
      if (!record(response) || response.jobId !== jobId || !record(response.pricingSnapshot)) {
        throw new Error("The saved pricing snapshot could not be verified.");
      }
      const result = response.pricingSnapshot;
      if (result.snapshotJobId !== item.snapshotJobId || result.resultHash !== item.resultHash
        || result.ranking !== "DISABLED" || JSON.stringify(result.receipts) !== JSON.stringify(item.receipts)) {
        throw new Error("The saved pricing snapshot could not be verified.");
      }
      const saved = { jobId: item.snapshotJobId, mode: "LIVE_RESEARCH", status: "COMPLETED", phase: "SAVED",
        revision: 0, targetDate, liveResearch: result.liveResearch };
      if (!validJob(saved, true) || !saved.liveResearch || result.capturedAt !== saved.liveResearch.capturedAt
        || saved.liveResearch.targetDate !== targetDate) {
        throw new Error("The saved pricing snapshot could not be verified.");
      }
      setSnapshot(saved.liveResearch);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "Saved pricing is unavailable.");
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <details className="mt-5" onToggle={event => {
    if (event.target !== event.currentTarget) return;
    const expanded = event.currentTarget.open;
    setOpen(expanded);
    if (expanded) void loadPage(0);
  }}>
    <summary className="cursor-pointer text-sm font-semibold text-zinc-300">Saved priced research</summary>
    <p className="mt-2 text-xs text-zinc-400">Historical snapshots retain their original capture time. Expired odds are not eligible for current rankings.</p>
    {error && <p role="alert" className="mt-2 text-xs text-amber-200">{error} <button type="button" className="underline" onClick={() => void loadPage(0)}>Retry index</button></p>}
    {busy && <p role="status" className="mt-2 text-xs text-zinc-400">Loading saved pricing…</p>}
    {loaded && !items.length && <p className="mt-2 text-xs text-zinc-400">No saved pricing snapshots are available.</p>}
    <ul className="mt-3 space-y-2">{items.map(item => <li key={item.snapshotJobId}>
      <button type="button" disabled={busy || item.status !== "COMPLETED"} onClick={() => void openSnapshot(item)}
        className="text-left text-xs text-emerald-300 underline disabled:text-zinc-500">
        {item.receipts.map(receipt => receipt.gameId).join(", ")} · {item.status.toLowerCase().replaceAll("_", " ")} · {item.snapshotJobId.slice(0, 12)}
      </button>
    </li>)}</ul>
    {nextOffset !== null && <button type="button" disabled={busy} onClick={() => void loadPage(nextOffset)}
      className="mt-3 text-xs text-emerald-300 underline disabled:text-zinc-500">Load older snapshots</button>}
    {loaded && <button type="button" disabled={busy} onClick={() => void loadPage(0)}
      className="ml-3 mt-3 text-xs text-emerald-300 underline disabled:text-zinc-500">Refresh snapshots</button>}
    {snapshot && now !== null && <div className="mt-4"><ArchivedResearchPrices research={snapshot} now={now} /></div>}
  </details>;
}

function LiveResearchResults({ research }: { research: LiveResearch }) {
  const [view, setView] = useState<LiveViewKey>("BEST");
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      const current = Date.now();
      setNow(current);
      let next = current + 10_000;
      for (const game of research.games) {
        const prices = [...(game.gamePricedResearch ?? []), ...game.playerMarkets.flatMap(player =>
          player.markets.flatMap(market => market.pricedResearch ?? []))];
        for (const price of prices) {
          const expires = Date.parse(price.expiresAt);
          if (expires > current && expires < next) next = expires;
        }
      }
      timer = setTimeout(refresh, next - current);
    };
    refresh();
    return () => clearTimeout(timer);
  }, [research]);
  const unavailable = research.status === "SOURCE_UNAVAILABLE" || research.status === "NO_ELIGIBLE_GAMES";
  const dateParts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const date = Object.fromEntries(dateParts.map(part => [part.type, part.value]));
  const historical = research.targetDate < `${date.year}-${date.month}-${date.day}`;
  const ranked = now === null ? [] : rankDeepside2Research(research.games, view, now, showAll ? null : 26);
  const displayed = showAll ? ranked : ranked.slice(0, 25);
  const hasPrices = research.games.some(game => (game.gamePricedResearch?.length ?? 0) > 0 || game.playerMarkets.some(player =>
    player.markets.some(market => (market.pricedResearch?.length ?? 0) > 0)));
  return (
    <section className="mt-10" aria-label="Live NBA research results">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-400">{historical ? "Historical source research" : "Live source research"}</p><h2 className="mt-2 text-2xl font-semibold text-white">NBA research results</h2></div>
        <p className="text-xs text-zinc-500">Target: {research.targetDate} · Captured: {research.capturedAt} · {research.sourceCaptureCount} source captures</p>
      </div>
      <div role="note" className="mt-4 rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] p-4 text-sm leading-relaxed text-amber-100">
        <strong>{historical ? "Historical, unvalidated research" : "Unvalidated research"} — not recommendations.</strong> {historical ? `Games from ${research.targetDate} may have started or finished. ` : ""}Probability and EV are model estimates; no tier is qualified. Prices are checked against retained purchase receipts and the acquisition ledger and expire automatically. This search does not purchase odds. Source evidence does not establish future availability.
      </div>
      <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Research ranking categories">
        {LIVE_TABS.map(([key, label]) => <button key={key} type="button" onClick={() => { setView(key); setShowAll(false); }} aria-pressed={view === key}
          className={`rounded-xl border px-4 py-2.5 text-xs font-bold uppercase ${view === key ? "border-sky-400 bg-sky-600 text-white" : "border-white/15 bg-[#101318] text-zinc-300 hover:text-white"}`}>{label}</button>)}
      </div>
      <p className="mt-3 text-xs text-zinc-500">BEST balances estimated probability and EV with sample size and source-backed evidence count. Rankings are unvalidated; expired prices are excluded. Availability and matchup coverage may be incomplete.</p>
      {now !== null && ranked.length === 0 && <p className="mt-4 text-sm text-zinc-400">
        {hasPrices || research.expiredPriceCount ? "No current verified prices match this view; expired prices are not shown."
          : "No current verified sportsbook prices were available for this search."}
      </p>}
      {displayed.length > 0 && <div className="mt-5 space-y-3">{displayed.map((item, index) => {
        const fullGame = research.games.find(game => game.gameId === item.game.gameId);
        const player = item.kind === "PLAYER" ? fullGame?.playerMarkets
          .find(candidate => candidate.playerId === item.player.playerId) : undefined;
        const playerSide = player && fullGame?.teams
          ? fullGame.teams.home.id === player.teamId ? "home" : fullGame.teams.away.id === player.teamId ? "away" : null
          : null;
        const playerMatchup = playerSide && fullGame?.teams
          ? `${fullGame.teams[playerSide].abbreviation} vs ${fullGame.teams[playerSide === "home" ? "away" : "home"].abbreviation}`
          : `Team ID ${player?.teamId ?? "unavailable"} · ${item.game.matchup}`;
        const teamAbbreviation = playerSide && fullGame?.teams ? fullGame.teams[playerSide].abbreviation : null;
        const teams = item.game.matchup.split(" @ ");
        const side = (value: string) => value === "HOME" ? teams[1] ?? "Home" : value === "AWAY" ? teams[0] ?? "Away" : value;
        const gameLabel = item.kind === "GAME" ? (() => {
          const price = item.price;
          if (price.marketId === "h2h") return `${side(price.selection)} moneyline`;
          if (price.marketId === "spreads") return `${side(price.selection)} ${price.line !== null && price.line > 0 ? "+" : ""}${number(price.line)} spread`;
          const team = price.team ? `${side(price.team)} ` : "";
          return `${team}${price.selection.toLowerCase()} ${number(price.line)} ${price.marketId === "totals" ? "game total" : "team total"}`;
        })() : null;
        return <article key={item.id} className="rounded-2xl border border-white/15 bg-[#0f1216] p-3 sm:px-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex h-10 min-w-10 items-center justify-center rounded-lg bg-zinc-700 px-2 text-sm font-bold text-white">#{index + 1}</span>
            {item.kind === "PLAYER" && <PlayerHeadshot sport="NBA" playerId={item.player.playerId} playerName={item.player.playerName} size={56} />}
            {teamAbbreviation && <NBATeamLogo key={teamAbbreviation} abbreviation={teamAbbreviation} />}
            <div className="min-w-0 flex-1">
              <h3 className="text-lg font-bold leading-tight text-white">{item.kind === "PLAYER" ? item.player.playerName : item.game.matchup}</h3>
              <p className="mt-0.5 text-xs text-zinc-400">{item.kind === "PLAYER" ? playerMatchup : item.game.matchup} · {gameTime(item.game.tipoff)}</p>
              <p className="mt-0.5 text-base font-semibold leading-tight text-zinc-200">{item.kind === "PLAYER"
                ? `${item.market.label} — ${item.price.direction} ${number(item.price.line)}` : gameLabel}</p>
            </div>
            <div className="text-xs font-semibold text-amber-200">Unvalidated · {fullGame?.status.toLowerCase() ?? "unknown"} research
              {item.lowThreshold && <p className="mt-1 text-emerald-400">LOW THRESHOLD</p>}
            </div>
            <div className="mt-3 grid w-full grid-cols-2 gap-3 border-t border-white/10 pt-3 text-xs sm:grid-cols-4 lg:mt-0 lg:w-auto lg:border-l lg:border-t-0 lg:pl-4 lg:pt-0">
              <p className="text-zinc-400">Projection{item.kind === "GAME" && (item.price.marketId === "h2h" || item.price.marketId === "spreads") ? " (selected margin)" : ""}<strong className="mt-1 block text-base text-white">{number(item.kind === "PLAYER" ? item.market.projection : item.price.projection)}{item.kind === "GAME" ? ` ± ${number(item.price.uncertainty)}` : ""}</strong></p>
              <p className="text-zinc-400">Est. probability<strong className="mt-1 block text-base text-white">{percent(item.probability)}</strong></p>
              <p className="text-zinc-400">Est. EV<strong className="mt-1 block text-base text-white">{number(item.price.expectedValuePercent, "%")}</strong></p>
              <p className="font-semibold text-zinc-300">Verified odds · {item.price.sportsbook}<strong className="mt-1 block text-base text-white">{item.price.americanOdds > 0 ? "+" : ""}{item.price.americanOdds}</strong></p>
            </div>
          </div>
          <details className="mt-3 border-t border-white/5 pt-2"><summary className="cursor-pointer text-xs font-semibold text-emerald-300">Research and sources</summary>
            <p className="mt-3 text-xs text-zinc-400">Price expires: {item.price.expiresAt}. Only supplied evidence is shown; missing research is not inferred.</p>
            {item.kind === "PLAYER" && <p className="mt-3 text-xs text-zinc-400">Minutes: {number(player?.markets.find(market => market.id === item.market.id)?.expectedMinutes ?? null)} · Uncertainty: {number(player?.markets.find(market => market.id === item.market.id)?.uncertainty ?? null)} · Usable sample: {item.market.usableSampleSize}. Availability is not established by this research.</p>}
            <ul className="mt-3 space-y-2 text-xs text-zinc-300">
              {item.kind === "PLAYER" ? item.market.reasons.map((reason, i) => <li key={i}>{reason}</li>)
                : <><li>Game model revision binding is unverified. Estimated push probability: {percent(item.price.pushProbability)}.</li>
                  {item.game.gameModel?.risks.map((risk, i) => <li key={i}>{risk}</li>)}
                  {item.game.sources?.map((source, i) => {
                    const href = safeUrl(source.url);
                    return <li key={i}>{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">{source.provider}</a> : source.provider}</li>;
                  })}</>}
              {player?.evidence.map(evidence => <li key={evidence.id}>{evidence.detail} ({evidence.state.toLowerCase()})
                {evidence.value !== null && evidence.value !== undefined ? <span> · {evidence.metric}: {typeof evidence.value === "string" ? evidence.value : JSON.stringify(evidence.value)}</span> : null}
                {evidence.missingReasons.map((reason, i) => <span key={i} className="text-amber-200"> · Missing: {reason}</span>)}
                {evidence.sourceRefs.map((source, i) => {
                  const href = safeUrl(source.url);
                  return <span key={i}> · {href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">{source.provider}</a> : source.provider}</span>;
                })}
              </li>)}
            </ul>
          </details>
        </article>;
      })}</div>}
      {(showAll || ranked.length > 25) && <div className="mt-4 flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => setShowAll(value => !value)}
          className="rounded-xl border border-white/10 px-4 py-2 text-sm font-semibold text-emerald-300 hover:text-white">{showAll ? "Show top 25" : "Show all"}</button>
        {showAll && <span className="text-xs text-zinc-400">Showing {displayed.length} of {ranked.length} ranked results</span>}
      </div>}
      {unavailable && <p role="status" className="mt-5 rounded-xl border border-white/10 p-4 text-sm text-zinc-300">{research.scheduleFailureCode ?? "No eligible upcoming games were found for this date."}</p>}
      <details className="mt-6"><summary className="cursor-pointer text-sm font-semibold text-zinc-300">Raw projections and market coverage</summary>
      <div className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {research.marketCoverage.map(market => <div key={market.id} className="rounded-xl border border-white/10 bg-[#0d120f] p-3">
          <p className="text-xs font-semibold text-zinc-200">{market.id.replaceAll("_", " ")}</p>
          <p className="mt-1 text-[11px] text-zinc-500">{market.researchedCandidates} projections · {market.modelValidation.toLowerCase()} · quotes {market.quoteAcquisition.toLowerCase()}</p>
        </div>)}
      </div>
      <div className="mt-6 space-y-3">
        {research.games.map(game => <LiveGameResearchCard key={game.gameId} game={game} />)}
        {research.games.length === 0 && <p className="rounded-2xl border border-white/10 p-6 text-sm text-zinc-400">No eligible game research was produced. Review the source limitations below.</p>}
      </div>
      </details>
      {research.limitations.length > 0 && <details className="mt-5 text-xs leading-relaxed text-zinc-400"><summary className="cursor-pointer text-zinc-300">Research limitations</summary><ul className="mt-2 list-disc space-y-1 pl-4">{research.limitations.map((item, index) => <li key={index}>{item}</li>)}</ul></details>}
    </section>
  );
}

export default function AIPage() {
  const [query, setQuery] = useState("Best NBA plays today");
  const [jobId, setJobId] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [view, setView] = useState<ViewKey>("BEST");
  const [showAllHistorical, setShowAllHistorical] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [authenticating, setAuthenticating] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [error, setError] = useState("");
  const [pricingRefreshError, setPricingRefreshError] = useState("");
  const [storageWarning, setStorageWarning] = useState("");
  const [retry, setRetry] = useState(0);
  const [restored, setRestored] = useState(false);
  const [targetDate, setTargetDate] = useState("");
  const [linkedResults, setLinkedResults] = useState<{ sessionId: string; date: string } | null>(null);
  const [operatorControlsOpen, setOperatorControlsOpen] = useState(false);
  const [requestedGameId, setRequestedGameId] = useState("");
  const [hasExplicitGameSelection, setHasExplicitGameSelection] = useState(false);
  const submittingRef = useRef(false);
  const revisionRef = useRef(-1);

  useEffect(() => {
    const requested = typeof window === "undefined" ? null : scopedNBAResearch(window.location.search);
    const restoreRetainedResult = () => {
      const saved: StoredResearch = { version: 1, jobId: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
        query: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.query, targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate };
      setJobId(saved.jobId);
      setQuery(requested ? "Best NBA plays today" : saved.query);
      setTargetDate(requested?.date ?? DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate);
      setRequestedGameId(requested?.gameId ?? "");
      setHasExplicitGameSelection(requested?.gameSelectionRequested ?? false);
      try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); }
      catch { setStorageWarning("Browser storage is unavailable. Retained results may not restore after you leave."); }
    };
    try {
      const restoredJob = new URLSearchParams(window.location.hash.slice(1)).get("research");
      if (restoredJob && JOB_ID.test(restoredJob)) {
        // A recovery link transfers the saved job between private Preview origins.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setJobId(restoredJob);
        localStorage.setItem(STORAGE_KEY, restoredJob);
        if (requested) {
          setTargetDate(requested.date);
          setRequestedGameId(requested.gameId ?? "");
          setHasExplicitGameSelection(requested.gameSelectionRequested);
        }
        window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}`);
        setRestored(true);
        return;
      }
      let restoredJobFromStorage = false;
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        if (JOB_ID.test(saved)) {
          // Keep job IDs written by the earlier local-only page version readable.
          setJobId(saved);
          if (requested) {
            setTargetDate(requested.date);
            setRequestedGameId(requested.gameId ?? "");
            setHasExplicitGameSelection(requested.gameSelectionRequested);
          }
          restoredJobFromStorage = true;
        } else {
          let value: unknown;
          try { value = JSON.parse(saved); }
          catch { setStorageWarning("Saved research is invalid; showing the retained NBA results instead."); }
          if (record(value) && value.version === 1 && typeof value.jobId === "string"
            && JOB_ID.test(value.jobId) && typeof value.query === "string"
            && Boolean(value.query.trim()) && value.query.length <= 240
            && (value.targetDate === undefined || typeof value.targetDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.targetDate))) {
            // Browser storage is only available after hydration; restore the search that produced this job.
            setJobId(value.jobId);
            setQuery(requested && value.jobId === DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId
              ? "Best NBA plays today" : value.query);
            if (requested) {
              setTargetDate(requested.date);
              setRequestedGameId(requested.gameId ?? "");
              setHasExplicitGameSelection(requested.gameSelectionRequested);
            } else if (typeof value.targetDate === "string") setTargetDate(value.targetDate);
            restoredJobFromStorage = true;
          } else if (value !== undefined) {
            setStorageWarning("Saved research is invalid; showing the retained NBA results instead.");
          }
        }
      }
      if (!restoredJobFromStorage && !linkedNBAResearch(window.location.search)) {
        if (requested) {
          setQuery("Best NBA plays today");
          setTargetDate(requested.date);
          setRequestedGameId(requested.gameId ?? "");
          setHasExplicitGameSelection(requested.gameSelectionRequested);
        } else restoreRetainedResult();
      }
    } catch {
      setStorageWarning("Browser storage is unavailable. Retained results may not restore after you leave.");
      if (!linkedNBAResearch(window.location.search)) {
        if (requested) {
          setQuery("Best NBA plays today");
          setTargetDate(requested.date);
          setRequestedGameId(requested.gameId ?? "");
          setHasExplicitGameSelection(requested.gameSelectionRequested);
        } else restoreRetainedResult();
      }
    }
    setRestored(true);
  }, []);

  useEffect(() => {
    const linked = typeof window === "undefined" ? null : linkedNBAResearch(window.location.search);
    if (linked) {
      // Published worker sessions are durable; the URL carries only their scoped identifier.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLinkedResults(linked);
      setTargetDate(linked.date);
    }
  }, []);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll(refreshPricing = false) {
      try {
        const response = await fetch(refreshPricing ? ENDPOINT : `${ENDPOINT}?jobId=${encodeURIComponent(jobId!)}`, {
          cache: "no-store", signal: controller.signal,
          ...(refreshPricing ? { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ refreshJobId: jobId }) } : {}),
        });
        const next = await readResponse(response);
        if (next.jobId !== jobId) throw new Error("The research service returned a mismatched response.");
        if (controller.signal.aborted) return;
        if (next.revision < revisionRef.current) {
          timer = setTimeout(poll, 2500);
          return;
        }
        revisionRef.current = next.revision;
        if (refreshPricing && next.pricingRefresh) {
          setJob(previous => previous?.jobId === next.jobId && previous.liveResearch
            ? { ...next, liveResearch: previous.liveResearch } : next);
        } else {
          setJob(next);
        }
        setAuthRequired(false);
        setError("");
        setPricingRefreshError("");
        if (next.status === "QUEUED" || next.status === "RUNNING") timer = setTimeout(poll, 2500);
        else if (next.status === "COMPLETED" && next.mode === "LIVE_RESEARCH") {
          timer = setTimeout(() => void poll(true), 15_000);
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          if (cause instanceof ResearchRequestError && cause.code === "JOB_NOT_FOUND"
            && jobId !== DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId
            && !linkedNBAResearch(window.location.search)) {
            revisionRef.current = -1;
            setJob(null);
            setStorageWarning("The previous saved session is unavailable; showing retained historical NBA results.");
            const saved: StoredResearch = { version: 1, jobId: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.jobId,
              query: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.query,
              targetDate: DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate };
            setJobId(saved.jobId);
            const requested = scopedNBAResearch(window.location.search);
            setQuery(requested ? "Best NBA plays today" : saved.query);
            setTargetDate(requested?.date ?? DEEPSIDE2_RETAINED_HISTORICAL_RESULT.targetDate);
            setRequestedGameId(requested?.gameId ?? "");
            setHasExplicitGameSelection(requested?.gameSelectionRequested ?? false);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); }
            catch { setStorageWarning("The previous session is unavailable; retained results could not be saved in browser storage."); }
            return;
          }
          if (refreshPricing) {
            setPricingRefreshError("Price refresh is unavailable. Showing the saved research.");
            timer = setTimeout(() => void poll(true), 30_000);
            return;
          }
          if (cause instanceof ResearchRequestError && cause.code === "OPERATOR_AUTH_REQUIRED") {
            setAuthRequired(true);
          }
          setError(cause instanceof Error ? cause.message : "Unable to retrieve research.");
        }
      }
    }
    void poll();
    return () => { controller.abort(); if (timer) clearTimeout(timer); };
  }, [jobId, retry]);

  async function startResearch(mode: "live" | "historical" = "live") {
    if (!restored || !query.trim() || submittingRef.current || (jobId && (!job || job.status === "QUEUED" || job.status === "RUNNING"))) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const response = await fetch(mode === "historical" ? "/api/ai/chat" : ENDPOINT, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: query.trim(), ...(mode === "live" && targetDate ? { targetDate } : {}) }),
      });
      const next = await readResponse(response, false);
      setAuthRequired(false);
      revisionRef.current = -1;
      try {
        const saved: StoredResearch = { version: 1, jobId: next.jobId, query: query.trim(),
          ...(mode === "live" && targetDate ? { targetDate } : {}) };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
      }
      catch { setStorageWarning("Browser storage is unavailable. This research cannot be restored after you leave."); }
      setJob(null);
      setView("BEST");
      setShowAllHistorical(false);
      setJobId(next.jobId);
      // Always retrieve the persisted job through GET, including an immediately completed POST.
      setRetry(value => value + 1);
    } catch (cause) {
      if (cause instanceof ResearchRequestError && cause.code === "OPERATOR_AUTH_REQUIRED") {
        setAuthRequired(true);
      }
      const message = cause instanceof Error ? cause.message : "Unable to start research.";
      setError(cause instanceof ResearchRequestError && ["OPERATOR_AUTH_REQUIRED", "DEEPSIDE2_TARGET_DATE_INVALID"].includes(cause.code)
        ? message : `${message} The request may have started; check before submitting again.`);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await startResearch();
  }

  async function signInWithPasskey() {
    setAuthenticating(true);
    setError("");
    try {
      const { authenticateNBAOperator } = await import("../../lib/nba/operatorPasskeyClient");
      await authenticateNBAOperator(null);
      window.dispatchEvent(new Event("deepside-nba-operator-session-change"));
      setAuthRequired(false);
      if (jobId) setRetry(value => value + 1);
      else await startResearch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Passkey verification failed.");
    } finally {
      setAuthenticating(false);
    }
  }

  function forgetJob() {
    setJobId(null);
    setJob(null);
    setError("");
    revisionRef.current = -1;
    try { localStorage.removeItem(STORAGE_KEY); }
    catch { setStorageWarning("Browser storage is unavailable; the saved research could not be cleared."); }
  }

  const active = Boolean(jobId && (!job || job.status === "QUEUED" || job.status === "RUNNING"));
  const historicalResults = !error && job?.status === "COMPLETED" ? job.results : undefined;
  const selected = historicalResults?.views[view];
  const distinctHistorical = new Map<string, Card>();
  for (const card of selected?.cards ?? []) {
    const key = JSON.stringify([card.playerId, card.team, card.opponent, card.market, card.side, card.line]);
    const previous = distinctHistorical.get(key);
    if (!previous || card.americanOdds > previous.americanOdds) distinctHistorical.set(key, card);
  }
  const historicalCards = [...distinctHistorical.values()];
  const displayedHistorical = showAllHistorical ? historicalCards : historicalCards.slice(0, 25);
  const liveResearch = !error && job?.status === "COMPLETED" && job.mode === "LIVE_RESEARCH" ? job.liveResearch : undefined;
  const progressLabel = submitting ? "Starting" : error ? "Status unavailable" : !job ? "Checking"
    : job.status !== "COMPLETED" ? ({ QUEUED: "Queued", RUNNING: "In progress", FAILED: "Failed" } as const)[job.status]
      : liveResearch?.status === "SOURCE_UNAVAILABLE" ? "Sources unavailable"
        : liveResearch?.status === "NO_ELIGIBLE_GAMES" ? "No eligible games"
          : liveResearch?.status === "PARTIAL" ? "Partial research" : "Complete";
  const progressMessage = error ? "Status updates paused. Retry to resume."
    : job?.status === "FAILED" ? "Research failed. The durable job is terminal; no results are available."
      : liveResearch?.status === "SOURCE_UNAVAILABLE" ? "Research sources could not be collected; no projections were produced."
        : liveResearch?.status === "NO_ELIGIBLE_GAMES" ? "No eligible upcoming games were found for this date."
          : job?.status === "COMPLETED" ? (job.mode === "LIVE_RESEARCH"
          ? "Unvalidated research and its limitations are shown below." : "Saved historical results are ready below.")
            : job?.status === "QUEUED" || job?.status === "RUNNING"
              ? "The independent worker is processing this durable research job."
              : "Checking saved research status.";
  const phaseLabel: Record<string, string> = {
    PLANNED: "Queued for live source research", INPUTS_VERIFIED: "Source evidence collected",
    COMPUTED: "Research projections computed", RECONCILED: "Results reconciled",
  };
  return (
    <div className="min-h-screen bg-[#080b09] text-zinc-100">
      <div className="mx-auto flex min-h-screen max-w-[1600px] flex-col md:flex-row">
        <aside className="border-b border-white/10 bg-[#0b100d] px-5 py-5 md:sticky md:top-0 md:h-screen md:w-60 md:shrink-0 md:border-b-0 md:border-r md:px-6 md:py-8">
          <Link href="/ai" className="inline-flex items-center gap-2 text-lg font-black tracking-tight text-white"><span className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-400 text-sm text-[#07120a]">D</span> DEEPSIDE <span className="text-emerald-400">2</span></Link>
          <p className="mt-2 text-[10px] font-semibold uppercase tracking-[0.2em] text-zinc-500">NBA research</p>
          <nav aria-label="Main navigation" className="mt-6 flex gap-2 md:mt-10 md:flex-col">
            <Link href="/ai" aria-current="page" className="rounded-xl border border-emerald-400/15 bg-emerald-400/10 px-4 py-3 text-sm font-semibold text-emerald-300">✦ <span className="ml-2">DeepSide AI</span></Link>
            <Link href="/dashboard" className="rounded-xl px-4 py-3 text-sm font-medium text-zinc-400 hover:bg-white/5 hover:text-white">▦ <span className="ml-2">Games</span></Link>
          </nav>
          <p className="mt-10 hidden text-xs leading-relaxed text-zinc-600 md:block">Source-linked NBA research, with limitations clearly shown.</p>
        </aside>

        <main className="min-w-0 flex-1 px-4 py-8 sm:px-8 lg:px-14 lg:py-12">
          <div className="mx-auto max-w-5xl">
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.18em] text-emerald-400"><span className="h-2 w-2 rounded-full bg-emerald-400" /> NBA · Live research</div>
            <h1 className="mt-4 text-3xl font-semibold tracking-tight text-white sm:text-5xl">Go deeper into the game<span className="text-emerald-400">.</span></h1>
            <p className="mt-3 max-w-2xl text-sm leading-relaxed text-zinc-400 sm:text-base">Ask a question to research eligible NBA games today or on an upcoming date and inspect the projections, evidence and limitations.</p>
            {!historicalResults && !liveResearch && <div role="note" className="mt-7 rounded-2xl border border-amber-400/25 bg-amber-400/[0.06] p-4 text-sm leading-relaxed text-amber-100">
              <strong>Research only — not betting recommendations.</strong> Outputs are unvalidated. Existing verified prices may be used for research estimates; this search does not purchase odds. Recommendations remain disabled.
            </div>}

            <details className="mt-5" onToggle={event => setOperatorControlsOpen(event.currentTarget.open)}>
              <summary className="cursor-pointer text-xs font-semibold text-zinc-400">Private operator authorization</summary>
              {operatorControlsOpen && <NBAOperatorSession allowEnrollment={false} date={targetDate}
                initialGameId={requestedGameId} hasExplicitGameSelection={hasExplicitGameSelection} />}
            </details>

            <form onSubmit={submit} className="mt-7 rounded-2xl border border-emerald-400/20 bg-[#101713] p-4 shadow-[0_12px_60px_rgba(0,0,0,0.2)] sm:p-5">
              <label htmlFor="research-query" className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-300">Ask DeepSide</label>
              <div className="mt-3 flex flex-col gap-3 sm:flex-row">
                <input id="research-query" value={query} onChange={event => setQuery(event.target.value)} placeholder="Best NBA plays today" maxLength={240} className="min-w-0 flex-1 rounded-xl border border-white/10 bg-[#090e0b] px-4 py-3 text-sm text-white outline-none placeholder:text-zinc-600 focus:border-emerald-400/60" />
                <button type="submit" disabled={!restored || !query.trim() || submitting || authenticating || authRequired || active} className="rounded-xl bg-emerald-400 px-6 py-3 text-sm font-bold text-[#07120a] transition hover:bg-emerald-300 disabled:cursor-not-allowed disabled:opacity-40">{submitting ? "Starting…" : "Research NBA →"}</button>
              </div>
              <label htmlFor="research-date" className="mt-4 block text-xs font-semibold text-zinc-300">Game date (Eastern Time; leave blank for today)</label>
              <input id="research-date" type="date" value={targetDate} onChange={event => setTargetDate(event.target.value)} className="mt-2 rounded-xl border border-white/10 bg-[#090e0b] px-4 py-2 text-sm text-white outline-none focus:border-emerald-400/60" />
              {hasExplicitGameSelection && <p className="mt-2 text-xs text-zinc-400">The requested game is passed to the protected single-game acquisition selector. Live research analyzes the verified slate for this date.</p>}
              {job?.targetDate && targetDate && job.targetDate !== targetDate
                && <p role="status" className="mt-2 text-xs text-amber-200">
                  Saved research is for {job.targetDate}; the new research form is set to {targetDate}. The saved result remains separate.
                </p>}
              <p className="mt-3 text-xs text-zinc-500">Natural-language search · public NBA schedule, roster, game-log and context sources</p>
            </form>
            {process.env.NODE_ENV === "development" && <button type="button" disabled={!restored || !query.trim() || submitting || active}
              onClick={() => void startResearch("historical")}
              className="mt-3 text-xs font-semibold text-zinc-400 underline disabled:opacity-40">
              View retained historical research (local only)
            </button>}

            {storageWarning && <p role="status" className="mt-4 text-sm text-amber-200">{storageWarning}</p>}
            {error && <div role="alert" className="mt-5 rounded-xl border border-red-400/25 bg-red-400/5 p-4 text-sm text-red-200"><p>{error}</p><div className="mt-3 flex flex-wrap gap-4">{authRequired && <button type="button" disabled={authenticating} onClick={() => void signInWithPasskey()} className="font-semibold underline underline-offset-4 disabled:opacity-60">{authenticating ? "Waiting for passkey…" : "Sign in with passkey"}</button>}{jobId && <><button type="button" onClick={() => { setError(""); setRetry(value => value + 1); }} className="font-semibold underline underline-offset-4">Retry status</button><button type="button" onClick={forgetJob} className="underline underline-offset-4">Forget research and start over</button></>}</div></div>}
            {(submitting || jobId) && <section aria-live="polite" className="mt-7 rounded-2xl border border-white/10 bg-[#0d120f] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold text-white">Research progress</h2><span className="text-xs font-semibold text-emerald-300">{progressLabel}</span></div>
              <div className="mt-4 flex gap-1.5" aria-hidden="true">{[0, 1, 2].map(step => <span key={step} className={`h-1 flex-1 rounded-full ${!error && job?.status === "COMPLETED" && liveResearch?.status !== "SOURCE_UNAVAILABLE" || step === 0 || step === 1 && job?.status === "RUNNING" ? "bg-emerald-400" : "bg-white/10"}`} />)}</div>
              <p className="mt-3 text-xs text-zinc-400">{progressMessage}{!error && job && phaseLabel[job.phase] ? ` Phase: ${phaseLabel[job.phase]}.` : ""}{job?.targetDate ? ` Target date: ${job.targetDate}.` : ""}</p>
            </section>}

            {linkedResults && <SavedNBAResearchHistory key={linkedResults.sessionId}
              researchSessionId={linkedResults.sessionId} date={linkedResults.date}
              autoOpen embedded maxResults={25} includeStraightsTab />}

            {liveResearch && job && <>
              {(pricingRefreshError || job?.pricingRefresh) && <p role="status" className="mt-4 text-sm text-amber-200">
                {pricingRefreshError || (job?.pricingRefresh === "PENDING" ? "Updating prices from verified receipts."
                  : job?.pricingRefresh === "FAILED" ? "Price update failed. Showing the saved research without new prices."
                    : "Price refresh is unavailable. Showing the saved research.")}
              </p>}
              <LiveResearchResults research={liveResearch} />
              <SavedResearchArchive key={job.jobId} jobId={job.jobId} targetDate={liveResearch.targetDate} />
            </>}

            {historicalResults && <section className="mt-10" aria-label="Historical results">
              <div className="flex flex-wrap items-end justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[0.16em] text-emerald-400">Archive results</p><h2 className="mt-2 text-2xl font-semibold text-white">Historical rankings</h2></div><p className="text-xs text-zinc-500">{historicalResults.views.BEST.dataDate ? `Data date: ${historicalResults.views.BEST.dataDate}` : "Data date unavailable"} · Audit recorded: {historicalResults.views.BEST.capturedAt}</p></div>
              <p className="mt-2 text-sm text-amber-200">Historical research, not recommendations. Odds are expired; receipt authentication and sportsbook settlement are unverified. Probabilities and EV are unvalidated, and no tier is qualified. Best archived prices do not establish simultaneous availability.</p>
              {historicalResults.schema === "deepside2-historical-search-result/2" && <p className="mt-2 text-xs text-zinc-400">This older saved result does not include captured evidence values; start a new local historical search to see them.</p>}
              {selected && <p className="mt-2 text-xs text-zinc-400">Showing {displayedHistorical.length} of {historicalCards.length} distinct archived selections from {selected.candidateCount} rows; {selected.excludedByOddsRestriction} excluded by the -600 odds limit.</p>}
              {historicalResults.schema === "deepside2-historical-search-result/1" && <p className="mt-2 text-xs text-amber-200">This older saved result contains only its original top 25 per view. The best price across the full archive and the Straights view are unavailable; start a new local historical search for the full rankings.</p>}
              <div className="mt-5 flex flex-wrap gap-2" role="group" aria-label="Select historical ranking">
                {TABS.map(([key, label]) => <button key={key} type="button" onClick={() => { setView(key); setShowAllHistorical(false); }} aria-pressed={view === key} className={`rounded-xl border px-4 py-2.5 text-xs font-bold uppercase ${view === key ? "border-sky-400 bg-sky-600 text-white" : "border-white/15 bg-[#101318] text-zinc-300 hover:text-white"}`}>{label}</button>)}
              </div>
              {selected && selected.limitations.length > 0 && <details className="mt-4 text-xs leading-relaxed text-zinc-400"><summary className="cursor-pointer text-zinc-300">Archive limitations</summary><ul className="mt-2 list-disc space-y-1 pl-4">{selected.limitations.map((item, i) => <li key={i}>{item}</li>)}</ul></details>}
              <div className="mt-5 space-y-3">{displayedHistorical.length ? displayedHistorical.map((card, i) => <HistoricalCard key={card.id} card={card} rank={i + 1}
                evidence={card.evidenceKey ? historicalResults.evidenceSets?.[card.evidenceKey] ?? card.evidence : card.evidence} />) : <p className="rounded-2xl border border-white/10 p-6 text-sm text-zinc-400">{selected ? "No historical results in this view." : "This view is unavailable in the older saved result."}</p>}</div>
              {(showAllHistorical || historicalCards.length > 25) && <button type="button" onClick={() => setShowAllHistorical(value => !value)}
                className="mt-4 rounded-xl border border-white/10 px-4 py-2 text-sm font-semibold text-emerald-300 hover:text-white">{showAllHistorical ? "Show top 25" : "Show all"}</button>}
            </section>}
          </div>
        </main>
      </div>
    </div>
  );
}
