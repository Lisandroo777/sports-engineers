import { createHash } from 'node:crypto';
import { getNBAMarketMetadata } from '../oddsTypes';
import { normalizeNBAPlayerName, resolveNBAEventPlayer } from '../players';
import type { NBAPlayer, NBATeam } from '../types';
import { normalizeNBAResearchReceipt, type NBAResearchQuote, type NBAResearchReceipt } from './researchReceipt';
import type { NBAMatchupReceipt } from '../presentation/matchup';

export interface NBAQuoteSourceReceipt extends NBAMatchupReceipt {
  role: 'SCHEDULE' | 'HOME_ROSTER' | 'AWAY_ROSTER' | 'PLAYER_PROFILE';
}

export interface NBAQuoteEvidenceLink {
  status: 'IDENTITY_AND_MARKET_VERIFIED' | 'BLOCKED' | 'MISSING';
  timingStatus: 'EXACT_MATCH' | 'BLOCKED_CONFLICT' | 'UNVERIFIED';
  identityTimeStatus: 'VERIFIED_AT_QUOTE' | 'CURRENT_ONLY' | 'UNVERIFIED';
  forwardEligibility: 'BLOCKED';
  forwardBlockers: string[];
  contractKey: string;
  quote: NBAResearchQuote;
  event: {
    status: 'VERIFIED' | 'BLOCKED';
    espnGameId: string | null;
    providerEventId: string;
    espnTipoff: string | null;
    providerCommenceTime: string;
    discrepancyMs: number | null;
  };
  player: {
    status: 'MATCHED' | 'AMBIGUOUS' | 'UNRESOLVED' | 'CONFLICTED' | 'SOURCE_UNAVAILABLE';
    playerId: number | null;
    teamId: number | null;
    team: string | null;
  };
  market: { status: 'VERIFIED' | 'BLOCKED'; sourceMarket: string; canonicalMarket: string | null; line: number | null; side: string };
  availability: { status: 'UNVERIFIED'; reason: 'NO_GAME_SPECIFIC_AVAILABILITY_RECEIPT' };
  sourceRefs: Array<{ role: NBAQuoteSourceReceipt['role'] | 'PROVIDER_RECEIPT'; url: string | null; observedAt: string; sha256: string }>;
}

export interface NBAQuoteEvidenceContract {
  contractKey: string;
  playerId: number | null;
  player: string | null;
  eventId: string;
  canonicalMarket: string | null;
  line: number | null;
  bookKey: string;
  sides: string[];
  outcomes: number;
  paired: boolean;
  identityAndMarketVerified: boolean;
  timingConflict: boolean;
  identityCurrentOnly: boolean;
}

function verifiedBody(source: NBAQuoteSourceReceipt, now: number): Record<string, unknown> | null {
  try {
    const url = new URL(source.url);
    const rolePath = source.role === 'SCHEDULE'
      ? /^\/apis\/site\/v2\/sports\/basketball\/nba\/scoreboard$/
      : source.role === 'PLAYER_PROFILE'
        ? /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+$/
        : /^\/apis\/site\/v2\/sports\/basketball\/nba\/teams\/\d+\/roster$/;
    const observed = Date.parse(source.observedAt);
    const scheduleQueryValid = source.role === 'SCHEDULE'
      ? [...url.searchParams.keys()].every(key => key === 'dates') && /^\d{8}$/.test(url.searchParams.get('dates') ?? '')
      : url.search === '';
    if (url.protocol !== 'https:' || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
      || url.username || url.password || url.port || !scheduleQueryValid || url.hash || !rolePath.test(url.pathname)
      || !Number.isFinite(observed) || observed > now || !/^[a-f0-9]{64}$/.test(source.sha256)
      || createHash('sha256').update(source.body).digest('hex') !== source.sha256) return null;
    const parsed: unknown = JSON.parse(source.body);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch { return null; }
}

function rosterPlayers(body: Record<string, unknown>, team: NBATeam): NBAPlayer[] | null {
  if (Number((body.team as { id?: unknown } | undefined)?.id) !== team.id || !Array.isArray(body.athletes) || !body.athletes.length) return null;
  const rows = body.athletes as Array<Record<string, unknown>>;
  if (rows.some(row => !Number.isSafeInteger(Number(row.id)) || Number(row.id) < 1
    || typeof (row.fullName ?? row.displayName) !== 'string')) return null;
  return rows.map(row => ({ id: Number(row.id), name: String(row.fullName ?? row.displayName), position: null,
    team, jersey: null, headshotUrl: null }));
}

function scheduledTeams(raw: unknown) {
  const event = raw as { id?: string; date?: string; competitions?: Array<{ competitors?: Array<{
    homeAway?: string; team?: { id?: string; displayName?: string; abbreviation?: string } }>; status?: { type?: { completed?: boolean } } }> };
  const competition = event.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  const homes = competitors.filter(row => row.homeAway === 'home');
  const aways = competitors.filter(row => row.homeAway === 'away');
  if (!event.id || !event.date || competitors.length !== 2 || homes.length !== 1 || aways.length !== 1) return null;
  const home = homes[0].team, away = aways[0].team;
  if (!home?.id || !home.displayName || !away?.id || !away.displayName) return null;
  return { event, competition, home: { id: Number(home.id), name: home.displayName, displayName: home.displayName,
    abbreviation: home.abbreviation ?? '', logoUrl: null } satisfies NBATeam,
    away: { id: Number(away.id), name: away.displayName, displayName: away.displayName,
      abbreviation: away.abbreviation ?? '', logoUrl: null } satisfies NBATeam };
}

export async function linkNBAQuoteEvidence(input: {
  quote: NBAResearchQuote;
  espnGameId: string;
  expectedProviderEventId: string;
  providerEvent: { id: string; commenceTime: string; homeTeam: string; awayTeam: string };
  providerReceipt: { data: NBAResearchReceipt['data']; observedAt: string; marketObservedAt?: Record<string, string>; requestedMarkets: string[];
    regions: readonly string[]; sha256: string };
  sources: readonly NBAQuoteSourceReceipt[];
}, now = Date.now()): Promise<NBAQuoteEvidenceLink> {
  const { quote, espnGameId, expectedProviderEventId, providerEvent, providerReceipt, sources } = input;
  const roleCounts = new Map<string, number>();
  for (const source of sources) roleCounts.set(source.role, (roleCounts.get(source.role) ?? 0) + 1);
  const uniqueRoles = [...roleCounts.values()].every(count => count === 1);
  const byRole = new Map(sources.map(source => [source.role, source]));
  const scheduleSource = byRole.get('SCHEDULE');
  const scheduleBody = uniqueRoles && roleCounts.get('SCHEDULE') === 1 && scheduleSource && verifiedBody(scheduleSource, now);
  const schedulePayload = scheduleBody as { events?: unknown[] } | null;
  const scheduleMatches = (schedulePayload?.events ?? []).flatMap(event => {
    const parsed = scheduledTeams(event);
    return parsed?.event.id === espnGameId ? [parsed] : [];
  });
  const schedule = scheduleMatches.length === 1 ? scheduleMatches[0] : null;
  const espnTipoff = schedule ? String(schedule.event.date) : null;
  const providerTime = Date.parse(providerEvent.commenceTime);
  const espnTime = espnTipoff == null ? NaN : Date.parse(espnTipoff);
  const discrepancyMs = Number.isFinite(providerTime) && Number.isFinite(espnTime) ? providerTime - espnTime : null;
  const providerData = providerReceipt.data;
  const providerMarketObservedAt = providerReceipt.marketObservedAt?.[quote.sourceMarket] ?? providerReceipt.observedAt;
  const providerReceiptValid = /^[a-f0-9]{32}$/.test(providerData.id) && providerData.id === providerEvent.id
    && providerData.id === quote.eventId && providerData.sport_key === 'basketball_nba'
    && providerData.commence_time === providerEvent.commenceTime && providerData.home_team === providerEvent.homeTeam
    && providerData.away_team === providerEvent.awayTeam && providerReceipt.regions.join(',') === 'us,us2'
    && providerReceipt.requestedMarkets.includes(quote.sourceMarket)
    && Number.isFinite(Date.parse(providerReceipt.observedAt)) && Date.parse(providerReceipt.observedAt) <= now
    && quote.observedAt === providerMarketObservedAt && Date.parse(providerMarketObservedAt) <= now
    && Date.parse(quote.updatedAt) <= Date.parse(providerMarketObservedAt)
    && /^[a-f0-9]{64}$/.test(providerReceipt.sha256)
    && createHash('sha256').update(JSON.stringify({ data: providerData, observedAt: providerReceipt.observedAt,
      marketObservedAt: providerReceipt.marketObservedAt ?? {}, requestedMarkets: providerReceipt.requestedMarkets,
      regions: providerReceipt.regions })).digest('hex') === providerReceipt.sha256;
  const providerQuotePresent = providerReceiptValid && (providerData.bookmakers ?? []).some(book => book.key === quote.bookKey
    && (book.markets ?? []).some(market => market.key === quote.sourceMarket && market.last_update === quote.updatedAt
      && (market.outcomes ?? []).some(outcome => outcome.description === quote.player && outcome.name === quote.selection
        && outcome.point === quote.line && outcome.price === quote.odds)));
  const eventNamesMatch = uniqueRoles && schedule != null && providerReceiptValid && providerEvent.id === quote.eventId
    && providerEvent.id === expectedProviderEventId
    && providerEvent.homeTeam === quote.homeTeam && providerEvent.awayTeam === quote.awayTeam
    && schedule.home.name === quote.homeTeam && schedule.away.name === quote.awayTeam
    && providerEvent.homeTeam === schedule.home.name && providerEvent.awayTeam === schedule.away.name
    && providerEvent.commenceTime.slice(0, 10) === String(schedule.event.date).slice(0, 10)
    && Date.parse(quote.tipoff) === providerTime && providerQuotePresent;
  const homeSource = byRole.get('HOME_ROSTER');
  const awaySource = byRole.get('AWAY_ROSTER');
  const profileSource = byRole.get('PLAYER_PROFILE');
  const homeBody = homeSource && verifiedBody(homeSource, now);
  const awayBody = awaySource && verifiedBody(awaySource, now);
  const profileBody = profileSource && verifiedBody(profileSource, now);
  const homeRoster = schedule && homeBody ? rosterPlayers(homeBody, schedule.home) : null;
  const awayRoster = schedule && awayBody ? rosterPlayers(awayBody, schedule.away) : null;
  let resolution: Awaited<ReturnType<typeof resolveNBAEventPlayer>>['status'] = 'UNRESOLVED';
  let player: NBAPlayer | null = null;
  if (uniqueRoles && quote.player && homeRoster && awayRoster && profileBody) {
    const athlete = (profileBody.athlete ?? {}) as { id?: unknown; fullName?: string; displayName?: string; team?: { id?: unknown; displayName?: string; abbreviation?: string } };
    const profileId = Number(athlete.id);
    const profileTeamId = Number(athlete.team?.id);
    const profileUrlId = Number(profileSource && /\/athletes\/(\d+)$/.exec(new URL(profileSource.url).pathname)?.[1]);
    if (!Number.isSafeInteger(profileId) || profileId !== profileUrlId || !Number.isSafeInteger(profileTeamId) || !athlete.team?.displayName) resolution = 'CONFLICTED';
    else {
      const profileName = athlete.fullName ?? athlete.displayName ?? '';
      const profile: NBAPlayer = { id: profileId, name: profileName, position: null,
        team: { id: profileTeamId, name: athlete.team.displayName, displayName: athlete.team.displayName,
          abbreviation: athlete.team.abbreviation ?? '', logoUrl: null }, jersey: null, headshotUrl: null };
      const result = await resolveNBAEventPlayer(quote.player, [schedule!.home, schedule!.away], {
        roster: async teamId => teamId === String(schedule!.home.id) ? homeRoster! : teamId === String(schedule!.away.id) ? awayRoster! : [],
        profile: async id => id === profile.id ? profile : { ...profile, id: profile.id + 1 },
      });
      resolution = result.status; player = result.player;
      if (player && normalizeNBAPlayerName(player.name) !== normalizeNBAPlayerName(quote.player)) { resolution = 'CONFLICTED'; player = null; }
    }
  }
  const metadata = getNBAMarketMetadata(quote.sourceMarket);
  const marketVerified = quote.sourceMarket === 'player_points' && metadata?.canonicalMarketKey === 'points'
    && quote.line != null && Number.isFinite(quote.line)
    && ['Over', 'Under'].includes(quote.selection);
  const timingStatus = discrepancyMs === 0 ? 'EXACT_MATCH' as const
    : discrepancyMs == null ? 'UNVERIFIED' as const : 'BLOCKED_CONFLICT' as const;
  const eventStatus = eventNamesMatch ? 'VERIFIED' as const : 'BLOCKED' as const;
  const identityStatus = resolution;
  const verified = eventStatus === 'VERIFIED' && identityStatus === 'MATCHED' && marketVerified;
  const playerRoles = ['HOME_ROSTER', 'AWAY_ROSTER', 'PLAYER_PROFILE'] as const;
  const playerSources = playerRoles.map(role => byRole.get(role)).filter((source): source is NBAQuoteSourceReceipt => source != null);
  const identityTimeStatus = playerSources.length === playerRoles.length && playerSources.every(source => verifiedBody(source, now) != null)
    ? playerSources.every(source => Date.parse(source.observedAt) <= Date.parse(quote.observedAt))
      ? 'VERIFIED_AT_QUOTE' as const : 'CURRENT_ONLY' as const
    : 'UNVERIFIED' as const;
  const quoteTimestamp = Date.parse(quote.updatedAt);
  const quoteFresh = Number.isFinite(quoteTimestamp) && quoteTimestamp <= now && now - quoteTimestamp <= 300000;
  const contractKey = createHash('sha256').update(JSON.stringify([quote.eventId, player?.id ?? quote.player,
    metadata?.canonicalMarketKey ?? quote.sourceMarket, quote.line, quote.bookKey])).digest('hex');
  return {
    status: verified ? 'IDENTITY_AND_MARKET_VERIFIED' : eventStatus === 'BLOCKED' || identityStatus === 'CONFLICTED'
      || identityStatus === 'AMBIGUOUS' || !marketVerified ? 'BLOCKED' : 'MISSING',
    forwardEligibility: 'BLOCKED',
    forwardBlockers: [
      ...(timingStatus !== 'EXACT_MATCH' ? ['EVENT_TIMING_NOT_EXACTLY_RECONCILED'] : []),
      ...(identityTimeStatus !== 'VERIFIED_AT_QUOTE' ? ['PLAYER_TEAM_NOT_VERIFIED_AT_QUOTE_TIME'] : []),
      'GAME_SPECIFIC_AVAILABILITY_UNVERIFIED',
      ...(!quoteFresh ? ['QUOTE_STALE_OR_INVALID'] : []),
      ...(Number.isFinite(espnTime) && espnTime <= now ? ['GAME_ALREADY_STARTED_OR_COMPLETED'] : []),
      ...(!verified ? ['EVENT_PLAYER_OR_MARKET_LINK_INCOMPLETE'] : []),
    ],
    contractKey,
    timingStatus, identityTimeStatus, quote: structuredClone(quote),
    event: { status: eventStatus, espnGameId: schedule?.event.id ?? null, providerEventId: providerEvent.id,
      espnTipoff, providerCommenceTime: providerEvent.commenceTime, discrepancyMs },
    player: { status: identityStatus, playerId: player?.id ?? null, teamId: player?.team?.id ?? null,
      team: player?.team?.displayName ?? null },
    market: { status: marketVerified ? 'VERIFIED' : 'BLOCKED', sourceMarket: quote.sourceMarket,
      canonicalMarket: metadata?.canonicalMarketKey ?? null, line: quote.line, side: quote.selection },
    availability: { status: 'UNVERIFIED', reason: 'NO_GAME_SPECIFIC_AVAILABILITY_RECEIPT' },
    sourceRefs: [...(providerReceiptValid ? [{ role: 'PROVIDER_RECEIPT' as const, url: null, observedAt: providerReceipt.observedAt,
      sha256: providerReceipt.sha256 }] : []), ...sources.filter(source => verifiedBody(source, now) != null).map(source => ({ role: source.role,
      url: source.url, observedAt: source.observedAt, sha256: source.sha256 }))],
  };
}

export function summarizeNBAQuoteEvidenceContracts(links: readonly NBAQuoteEvidenceLink[]) {
  const grouped = new Map<string, NBAQuoteEvidenceLink[]>();
  for (const link of links) grouped.set(link.contractKey, [...(grouped.get(link.contractKey) ?? []), link]);
  const contracts: NBAQuoteEvidenceContract[] = [...grouped].map(([contractKey, outcomes]) => {
    const first = outcomes[0];
    const sides = [...new Set(outcomes.map(outcome => outcome.quote.selection))].sort();
    return {
      contractKey, playerId: first.player.playerId, player: first.quote.player, eventId: first.quote.eventId,
      canonicalMarket: first.market.canonicalMarket, line: first.quote.line, bookKey: first.quote.bookKey,
      sides, outcomes: outcomes.length, paired: sides.includes('Over') && sides.includes('Under'),
      identityAndMarketVerified: outcomes.every(outcome => outcome.status === 'IDENTITY_AND_MARKET_VERIFIED'),
      timingConflict: outcomes.some(outcome => outcome.timingStatus === 'BLOCKED_CONFLICT'),
      identityCurrentOnly: outcomes.some(outcome => outcome.identityTimeStatus === 'CURRENT_ONLY'),
    };
  });
  return {
    quoteOutcomes: links.length,
    contracts: contracts.length,
    pairedContracts: contracts.filter(contract => contract.paired).length,
    identityAndMarketVerifiedContracts: contracts.filter(contract => contract.identityAndMarketVerified).length,
    timingConflictContracts: contracts.filter(contract => contract.timingConflict).length,
    currentOnlyIdentityContracts: contracts.filter(contract => contract.identityCurrentOnly).length,
    records: contracts,
  };
}

export async function linkNBAQuoteReceipt(input: {
  receipt: NBAResearchReceipt;
  espnGameId: string;
  expectedProviderEventId: string;
  providerEvent: { id: string; commenceTime: string; homeTeam: string; awayTeam: string };
  sources: readonly NBAQuoteSourceReceipt[];
}, now = Date.now()) {
  const { receipt, espnGameId, expectedProviderEventId, providerEvent, sources } = input;
  const quotes = normalizeNBAResearchReceipt(receipt, {
    id: receipt.data.id, tipoff: receipt.data.commence_time,
    homeTeam: receipt.data.home_team, awayTeam: receipt.data.away_team,
  }, { marketIds: ['player_points'], sides: ['over', 'under'], ranking: 'BEST' }, Date.parse(receipt.observedAt));
  const providerEnvelope = {
    data: receipt.data, observedAt: receipt.observedAt, marketObservedAt: receipt.marketObservedAt ?? {},
    requestedMarkets: receipt.requestedMarkets, regions: receipt.regions,
  };
  const providerReceipt = { ...providerEnvelope,
    sha256: createHash('sha256').update(JSON.stringify(providerEnvelope)).digest('hex') };
  const links = await Promise.all(quotes.map(quote => linkNBAQuoteEvidence({ quote, espnGameId,
    expectedProviderEventId, providerEvent, providerReceipt, sources }, now)));
  return { receiptId: receipt.data.id, originalOutcomeCount: quotes.length, links,
    summary: summarizeNBAQuoteEvidenceContracts(links) };
}