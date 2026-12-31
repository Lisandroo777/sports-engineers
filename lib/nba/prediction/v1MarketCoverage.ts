import { createHash } from 'node:crypto';
import type { NBACandidate, NBAFinderSummary } from '../../finder/nbaEngine';
import { preparedNBAEvidenceRevision, withAdditionalSharedRevision } from './evidenceRefreshComparison';
import { NBA_FULL_SLATE_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { getNBAMarketMetadata } from '../oddsTypes';
import { expiredNBAResearchMarkets, nbaResearchMarketCoverage, normalizeNBAResearchReceipt,
  type NBAResearchReceipt } from './researchReceipt';
import { isNBAArchivedPublicEvidence, readNBAArchivedPublicEvidence,
  readNBAStrictPublicEvidence, type NBAArchivedPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import type { NormalizedProp } from '../../odds/types';

export type V1MarketCoverageRecord = {
  market: string;
  state: 'RESEARCHED' | 'NOT_POSTED' | 'INCOMPLETE';
  quoteCount: number;
  eligibleQuoteCount: number;
  candidateCount: number;
  sourceObservedAt: number;
  expiresAt: number;
  quoteExpiresAt?: number;
  quoteExpired?: boolean;
  receiptHash: string;
  evidenceHash: string;
  playerIds: number[];
  playerCoverage?: V1PlayerMarketCoverage[];
  sourceRevision: { shared: string; players: string };
  reason?: string;
};
export type V1PlayerMarketCoverage = {
  playerId: number | null;
  playerName: string;
  quoteCount: number;
  candidateCount: number;
  state: 'RESEARCHED' | 'INCOMPLETE';
  reason?: 'PLAYER_ID_UNVERIFIED' | 'NO_CANDIDATES_EMITTED';
};

const GAME_MARKETS: Record<string, 'MONEYLINE' | 'SPREAD' | 'TOTAL' | 'TEAM_TOTAL'> = {
  h2h: 'MONEYLINE',
  spreads: 'SPREAD',
  totals: 'TOTAL',
  team_totals: 'TEAM_TOTAL',
};
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const playerKey = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');

export function buildV1MarketCoverage(input: {
  markets: readonly string[];
  receipt: NBAResearchReceipt;
  expected: { id: string; tipoff: string; homeTeam: string; awayTeam: string };
  eligibleProps: readonly NormalizedProp[];
  result: Pick<NBAFinderSummary, 'gameCandidates' | 'modeledGames'> & {
    nbaCandidates: readonly Pick<NBACandidate, 'market' | 'playerId' | 'playerName' | 'playerMatch'>[];
  };
  evidence: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence;
  date: string;
  gameId: string;
  gameStart: number;
  receiptHash: string;
  evidenceHash: string;
  evidenceDeadlineMs?: number;
  now?: number;
}): V1MarketCoverageRecord[] {
  const now = input.now ?? Date.now();
  const archived = isNBAArchivedPublicEvidence(input.evidence);
  const prepared = archived
    ? readNBAArchivedPublicEvidence(input.evidence as NBAArchivedPublicEvidence, input.date)
    : readNBAStrictPublicEvidence(input.evidence as NBAPreparedPublicEvidence, input.date);
  const revision = preparedNBAEvidenceRevision(input.evidence, input.date);
  const marketStates = new Map(nbaResearchMarketCoverage(input.receipt, input.expected, [...input.markets], now)
    .map(row => [row.id, row]));
  const expiredMarkets = new Set(expiredNBAResearchMarkets(input.receipt, input.expected, [...input.markets], now));
  for (const book of input.receipt.data.bookmakers ?? []) for (const row of book.markets ?? []) {
    const observed = Date.parse(input.receipt.marketObservedAt?.[row.key] ?? input.receipt.observedAt);
    const updated = Date.parse(row.last_update ?? '');
    const freshness = /_q1$/.test(row.key) ? 120_000 : 300_000;
    if (input.markets.includes(row.key) && Number.isFinite(observed) && observed <= now
      && Number.isFinite(updated) && updated <= observed && now - updated > freshness
      && row.outcomes?.some(outcome => Number.isInteger(outcome.price) && Math.abs(outcome.price) >= 100)) {
      expiredMarkets.add(row.key);
    }
  }
  return input.markets.map(market => {
    if (!(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market)) throw new Error('V1_MARKET_COVERAGE_SCOPE_INVALID');
    const sourceObservedAt = Date.parse(input.receipt.marketObservedAt?.[market] ?? input.receipt.observedAt);
    const sourceState = marketStates.get(market);
    const quoteCount = normalizeNBAResearchReceipt(input.receipt, input.expected,
      { marketIds: [market], sides: ['over', 'under'], ranking: 'BEST' }, now).length;
    const eligibleQuoteCount = (NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market)
      ? input.eligibleProps.filter(prop => (prop.sourceMarketKey ?? prop.marketKey) === market).length : quoteCount;
    const canonicalMarket = getNBAMarketMetadata(market)?.canonicalMarketKey;
    const candidateCount = canonicalMarket
      ? input.result.nbaCandidates.filter(candidate => candidate.market === canonicalMarket).length
      : input.result.gameCandidates?.filter(candidate => candidate.marketKey === GAME_MARKETS[market]).length ?? 0;
    const gameResearch = input.result.modeledGames?.find(row => row.gameId === input.gameId);
    const availability = gameResearch?.availability;
    const playerCoverage = canonicalMarket ? (() => {
      const byPlayer = new Map<string, { playerId: number | null; playerName: string; quoteCount: number }>();
      for (const prop of input.eligibleProps) {
        if ((prop.sourceMarketKey ?? prop.marketKey) !== market) continue;
        const playerName = prop.player.trim().replace(/\s+/g, ' ');
        let playerId = Number.isSafeInteger(prop.playerId) && (prop.playerId ?? 0) > 0 ? prop.playerId! : null;
        if (playerId == null) {
          const verifiedIds = new Set(input.result.nbaCandidates.filter(candidate =>
            candidate.market === canonicalMarket && candidate.playerMatch === 'MATCHED'
            && Number.isSafeInteger(candidate.playerId) && (candidate.playerId ?? 0) > 0
            && playerKey(candidate.playerName) === playerKey(playerName))
            .map(candidate => candidate.playerId!));
          if (verifiedIds.size === 1) playerId = [...verifiedIds][0];
        }
        const key = playerId == null ? `name:${playerKey(playerName)}` : `id:${playerId}`;
        const existing = byPlayer.get(key);
        if (existing) existing.quoteCount += 1;
        else byPlayer.set(key, { playerId, playerName, quoteCount: 1 });
      }
      return [...byPlayer.values()].map(player => {
        const candidateCount = player.playerId == null ? 0 : input.result.nbaCandidates.filter(candidate =>
          candidate.market === canonicalMarket && candidate.playerMatch === 'MATCHED'
          && candidate.playerId === player.playerId).length;
        const reason: V1PlayerMarketCoverage['reason'] = player.playerId == null ? 'PLAYER_ID_UNVERIFIED'
          : candidateCount === 0 ? 'NO_CANDIDATES_EMITTED' : undefined;
        return { playerId: player.playerId, playerName: player.playerName, quoteCount: player.quoteCount, candidateCount,
          state: reason ? 'INCOMPLETE' as const : 'RESEARCHED' as const, ...(reason ? { reason } : {}) };
      }).sort((a, b) => playerKey(a.playerName).localeCompare(playerKey(b.playerName)));
    })() : undefined;
    const playerCoverageComplete = playerCoverage !== undefined && playerCoverage.length > 0
      && playerCoverage.every(player => player.state === 'RESEARCHED');
    const additionalSharedRevision = GAME_MARKETS[market] && typeof availability?.sourceRevision === 'string'
      ? availability.sourceRevision : undefined;
    const availabilityDeadline = Date.parse(availability?.expiresAt ?? '');
    const gameAvailabilityVerified = Boolean(gameResearch?.projection && availability?.injuriesVerified
      && (availability.startingLineupsVerified || availability.futureLineupVerified)
      && availability.conflictsResolved && availability.impactReviewResolved && availability.phase.verified
      && availability.teams.length === 2 && availability.teams.every(team => team.report === 'VERIFIED')
      && availability.blockers.length === 0 && Date.parse(availability.assessedAt) <= now
      && Number.isFinite(availabilityDeadline) && availabilityDeadline > now);
    const noMarketPosted = sourceState?.state === 'NOT_POSTED' && quoteCount === 0;
    const gameLineModelled = !GAME_MARKETS[market] || gameAvailabilityVerified;
    let state: V1MarketCoverageRecord['state'] = 'INCOMPLETE';
    let reason: string | undefined;
    if (sourceState?.needsRefresh || expiredMarkets.has(market)) reason = 'MARKET_RECEIPT_NOT_CURRENT';
    else if (noMarketPosted) state = 'NOT_POSTED';
    else if (eligibleQuoteCount > 0 && candidateCount > 0 && gameLineModelled
      && (!canonicalMarket || playerCoverageComplete)) state = 'RESEARCHED';
    else if (eligibleQuoteCount === 0) reason = 'NO_ELIGIBLE_QUOTE_CANDIDATES';
    else if (candidateCount === 0) reason = 'NO_CANDIDATES_EMITTED';
    else if (canonicalMarket && !playerCoverageComplete) reason = 'PLAYER_MARKET_COVERAGE_INCOMPLETE';
    else reason = 'GAME_LINE_EVIDENCE_INCOMPLETE';
    const freshnessMs = /_q1$/.test(market) ? 120_000 : 300_000;
    const quoteDeadlines = normalizeNBAResearchReceipt(input.receipt, input.expected,
      { marketIds: [market], sides: ['over', 'under'], ranking: 'BEST' }, now)
      .map(quote => Date.parse(quote.updatedAt) + freshnessMs);
    let quoteDeadline = quoteDeadlines.length
      ? Math.min(Date.parse(input.receipt.marketObservedAt?.[market] ?? input.receipt.observedAt) + freshnessMs, ...quoteDeadlines)
      : sourceObservedAt + (noMarketPosted ? 60_000 : freshnessMs);
    if (expiredMarkets.has(market)) {
      const expiredDeadlines = (input.receipt.data.bookmakers ?? []).flatMap(book => (book.markets ?? [])
        .filter(row => row.key === market && Number.isFinite(Date.parse(row.last_update ?? ''))
          && Date.parse(row.last_update!) + freshnessMs <= now)
        .map(row => Date.parse(row.last_update!) + freshnessMs));
      if (expiredDeadlines.length) quoteDeadline = Math.min(quoteDeadline, ...expiredDeadlines);
    }
    const eligiblePlayers = input.eligibleProps.filter(prop => (prop.sourceMarketKey ?? prop.marketKey) === market)
      .map(prop => prop.playerId).filter((id): id is number => typeof id === 'number' && Number.isSafeInteger(id) && id > 0);
    const playerIds = [...new Set(eligiblePlayers)].sort((a, b) => a - b);
    const playerRevision = playerIds
      .map(id => `${id}:${revision.players.get(id) ?? ''}`).join('|');
    const boundedDeadline = Math.min(input.gameStart - 1, quoteDeadline,
      gameAvailabilityVerified ? availabilityDeadline : Number.POSITIVE_INFINITY,
      input.evidenceDeadlineMs ?? prepared.observedAt + 299_999);
    if (!Number.isSafeInteger(sourceObservedAt)) throw new Error('V1_MARKET_COVERAGE_OBSERVATION_INVALID');
    if (!Number.isSafeInteger(boundedDeadline) || boundedDeadline < 0) throw new Error('V1_MARKET_COVERAGE_DEADLINE_INVALID');
    if (!/^[a-f0-9]{64}$/.test(input.receiptHash) || !/^[a-f0-9]{64}$/.test(input.evidenceHash)) {
      throw new Error('V1_MARKET_COVERAGE_HASH_INVALID');
    }
    return { market, state, quoteCount, eligibleQuoteCount, candidateCount, sourceObservedAt,
      expiresAt: boundedDeadline, quoteExpiresAt: quoteDeadline,
      ...(expiredMarkets.has(market) ? { quoteExpired: true } : {}),
      receiptHash: input.receiptHash, evidenceHash: input.evidenceHash,
      playerIds,
      ...(playerCoverage ? { playerCoverage } : {}),
      sourceRevision: { shared: withAdditionalSharedRevision(revision.shared, additionalSharedRevision),
        players: sha256(playerRevision) },
      ...(reason ? { reason } : {}) };
  });
}
