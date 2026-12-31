import { createHash } from 'node:crypto';
import { NBA_FULL_SLATE_MARKETS, NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { nbaResearchMarketFreshnessMs,
  nbaResearchReceiptToProps, normalizeNBAResearchReceipt, type NBAResearchReceipt } from './researchReceipt';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export type V1SingleGamePlan = {
  planSha256: string; slateDate: string; evaluatedAt: string; markets: string[];
  games: Array<{ gameId: string; eventId: string; home: string; away: string; scheduledStart: string; providerStart: string }>;
  [key: string]: unknown;
};

export async function readV1SingleGameReceipt(archive: V1ReceiptArchive, key: string, plan: V1SingleGamePlan) {
  return readReceipt(archive, key, plan, false, 0);
}

export async function readV1AcquisitionReceipt(archive: V1ReceiptArchive, key: string, plan: V1SingleGamePlan,
  minimumQuoteValidityMs: number) {
  return readReceipt(archive, key, plan, false, minimumQuoteValidityMs);
}

// For revalidating an already captured publication only; callers must omit and report stale candidates.
export async function readV1PartialPublicationReceipt(archive: V1ReceiptArchive, key: string, plan: V1SingleGamePlan) {
  return readReceipt(archive, key, plan, false, 0);
}

export async function readV1HistoricalSingleGameReceipt(archive: V1ReceiptArchive, key: string, plan: V1SingleGamePlan) {
  return readReceipt(archive, key, plan, true, 0);
}

function staleQuotedMarkets(receipt: NBAResearchReceipt, marketIds: string[], now: number): Set<string> {
  const observed = Date.parse(receipt.observedAt);
  if (!Number.isFinite(observed) || observed > now) return new Set();
  return new Set(marketIds.filter(marketId => (receipt.data.bookmakers ?? []).some(book =>
    (book.markets ?? []).some(market => {
      if (market.key !== marketId || !(market.outcomes?.length)) return false;
      const marketObserved = Date.parse(receipt.marketObservedAt?.[marketId] ?? receipt.observedAt);
      const updated = Date.parse(market.last_update ?? '');
      return Number.isFinite(marketObserved) && marketObserved <= observed && Number.isFinite(updated)
        && updated <= marketObserved && now - updated > nbaResearchMarketFreshnessMs(marketId);
    }))));
}

function hasExpiredValidQuotes(receipt: NBAResearchReceipt, expected: {
  id: string; tipoff: string; homeTeam: string; awayTeam: string;
}, marketIds: string[], now: number, playerProps: boolean): boolean {
  return hasValidQuotesAtObservation(receipt, expected, [...staleQuotedMarkets(receipt, marketIds, now)], playerProps);
}

function hasValidQuotesAtObservation(receipt: NBAResearchReceipt, expected: {
  id: string; tipoff: string; homeTeam: string; awayTeam: string;
}, marketIds: string[], playerProps: boolean): boolean {
  if (!marketIds.length) return false;
  const verifiedAtObservation: NBAResearchReceipt = {
    ...receipt,
    marketObservedAt: { ...receipt.marketObservedAt, ...Object.fromEntries(marketIds.map(marketId =>
      [marketId, receipt.marketObservedAt?.[marketId] ?? receipt.observedAt])) },
    data: {
      ...receipt.data,
      bookmakers: (receipt.data.bookmakers ?? []).map(book => ({
        ...book,
        markets: (book.markets ?? []).map(market => marketIds.includes(market.key)
          ? { ...market, last_update: receipt.marketObservedAt?.[market.key] ?? receipt.observedAt }
          : market),
      })),
    },
  };
  if (playerProps) {
    return nbaResearchReceiptToProps(verifiedAtObservation, expected, Date.parse(receipt.observedAt))
      .some(prop => marketIds.includes(prop.sourceMarketKey));
  }
  return normalizeNBAResearchReceipt(verifiedAtObservation, expected, { marketIds, sides: ['over', 'under'], ranking: 'BEST' },
    Date.parse(receipt.observedAt)).some(quote => marketIds.includes(quote.sourceMarket));
}

async function readReceipt(archive: V1ReceiptArchive, key: string, plan: V1SingleGamePlan, historical: boolean,
  minimumQuoteValidityMs: number) {
  const { planSha256, ...unsigned } = plan;
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9]{64}$/.test(planSha256)
    || hash(Buffer.from(JSON.stringify(unsigned))) !== planSha256 || plan.games.length !== 1
    || !Array.isArray(plan.markets) || !plan.markets.length || new Set(plan.markets).size !== plan.markets.length
    || plan.markets.some(market => !(NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market)
      && !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))) throw new Error('V1_PLAN_INVALID');
  const game = plan.games[0];
  const bytes = await archive.read(key);
  if (!(bytes instanceof Uint8Array) || bytes.length > 2_100_000 || hash(bytes) !== key) throw new Error('V1_RECEIPT_ARCHIVE_INVALID');
  const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const now = Date.now();
  const started = Date.parse(envelope.requestStartedAt);
  const completed = Date.parse(envelope.bodyCompletedAt);
  const evaluated = Date.parse(plan.evaluatedAt);
  const scheduled = Date.parse(game.scheduledStart);
  const tipoff = Date.parse(game.providerStart);
  const path = new URL(envelope.requestPath, 'https://api.the-odds-api.com');
  const params = path.searchParams;
  if (envelope.version !== 1 || envelope.planHash !== planSha256 || envelope.eventId !== game.eventId
    || !/^[a-f0-9]{32}$/.test(game.eventId) || envelope.httpStatus !== 200
    || typeof envelope.requestPath !== 'string' || !envelope.requestPath.startsWith('/') || envelope.requestPath.startsWith('//')
    || path.origin !== 'https://api.the-odds-api.com' || path.hash || path.pathname !== `/v4/sports/basketball_nba/events/${game.eventId}/odds`
    || [...params.keys()].sort().join(',') !== 'markets,oddsFormat,regions' || params.get('regions') !== 'us,us2'
    || params.get('oddsFormat') !== 'american' || params.get('markets') !== plan.markets.join(',')
    || ![started, completed, evaluated, scheduled, tipoff].every(Number.isFinite)
    || evaluated > started || started > completed || completed > now || completed >= Math.min(scheduled, tipoff)
    || Math.abs(scheduled - tipoff) > 900000
    || typeof envelope.bodyBase64 !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.bodySha256)) throw new Error('V1_RECEIPT_INVALID');
  const body = Buffer.from(envelope.bodyBase64, 'base64');
  if (!body.length || body.length > 1_500_000 || body.toString('base64') !== envelope.bodyBase64
    || hash(body) !== envelope.bodySha256) throw new Error('V1_RECEIPT_INVALID');
  const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  if (data.id !== game.eventId || data.sport_key !== 'basketball_nba'
    || typeof data.home_team !== 'string' || typeof data.away_team !== 'string'
    || !sameLocalSlateTeam(data.home_team, game.home) || !sameLocalSlateTeam(data.away_team, game.away)
    || Date.parse(data.commence_time) !== tipoff || !Array.isArray(data.bookmakers)) throw new Error('V1_RECEIPT_EVENT_INVALID');
  const receipt: NBAResearchReceipt = { observedAt: envelope.bodyCompletedAt, regions: ['us', 'us2'], requestedMarkets: [...plan.markets], data };
  const expected = { id: game.eventId, tipoff: game.providerStart, homeTeam: data.home_team, awayTeam: data.away_team };
  const expired = !historical && (now - completed > 300000 || now >= Math.min(scheduled, tipoff));
  if (expired) throw new Error('V1_RECEIPT_EXPIRED');
  const evaluationTime = historical ? completed : now;
  const props = nbaResearchReceiptToProps(receipt, expected, evaluationTime);
  const gameQuotes = normalizeNBAResearchReceipt(receipt, expected, undefined, evaluationTime)
    .filter(quote => !quote.player);
  const playerMarkets = plan.markets.filter(market => market.startsWith('player_'));
  const gameMarkets = plan.markets.filter(market => !market.startsWith('player_'));
  if (!Number.isSafeInteger(minimumQuoteValidityMs) || minimumQuoteValidityMs < 0 || minimumQuoteValidityMs > 300000) {
    throw new Error('V1_RECEIPT_INVALID');
  }
  if (!historical && minimumQuoteValidityMs > 0) {
    const sufficientPlayer = props.some(prop => Date.parse(prop.lastUpdate ?? '')
      + nbaResearchMarketFreshnessMs(prop.sourceMarketKey ?? '') > now + minimumQuoteValidityMs);
    const sufficientGame = gameQuotes.some(quote => Date.parse(quote.updatedAt)
      + nbaResearchMarketFreshnessMs(quote.sourceMarket) > now + minimumQuoteValidityMs);
    if (!sufficientPlayer && !sufficientGame && (props.length || gameQuotes.length)) {
      throw new Error(props.length ? 'V1_RECEIPT_QUOTES_EXPIRED' : 'V1_RECEIPT_GAME_QUOTES_EXPIRED');
    }
  }
  if (playerMarkets.length && !props.length && !gameQuotes.length) {
    if (!historical && hasExpiredValidQuotes(receipt, expected, playerMarkets, now, true)) {
      throw new Error('V1_RECEIPT_QUOTES_EXPIRED');
    }
    throw new Error('V1_RECEIPT_NO_FRESH_PROPS');
  }
  if (gameMarkets.length && !gameQuotes.length && !props.length) {
    if (!historical && hasExpiredValidQuotes(receipt, expected, gameMarkets, now, false)) {
      throw new Error('V1_RECEIPT_GAME_QUOTES_EXPIRED');
    }
    throw new Error('V1_RECEIPT_NO_FRESH_GAME_QUOTES');
  }
  return { bytes: Uint8Array.from(bytes), receipt, expected, props, gameQuotes };
}