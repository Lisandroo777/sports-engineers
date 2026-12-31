import { createHash } from 'node:crypto';
import { prepareNBAStrictPublicEvidence, readNBAPreparedSourceCaptures, readNBAStrictPublicEvidence, hasNBAPreparedOfficialCapture } from '../../finder/nbaPreparedPublicEvidence';
import { NBA_FULL_SLATE_MARKETS } from '../fullSlateScope';
import { APPROVAL_SAFETY_MARGIN_MS } from './localSlateApprovalScope';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { nbaFullSlatePlanToken, planNBAResearch } from './researchPreflight';
import { nbaResearchMarketDeadlineMs, nbaResearchSlateDate, NBA_VERIFIED_RESEARCH_MARKETS, type NBAResearchReceipt } from './researchReceipt';
import { readV1DiscoveryEvidence } from './v1DiscoveryEvidence';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import type { V1RetainedReceiptSource, readV1AcquisitionHistory } from './v1RetainedReceipts';
import { nbaResearchMarketCoverage } from './researchReceipt';

type ReceiptRead = { status: 'found'; receipt: NBAResearchReceipt } | { status: 'missing' };
type Dependencies = { evidenceArchive: Pick<V1ReceiptArchive, 'read'>; discoveryKey: string; discoverySecret: string;
  readReceipt: (eventId: string) => Promise<ReceiptRead>;
  readRetained?: (input: { date: string; gameId: string; eventId: string; markets: string[] }) =>
    Promise<{ receipt: NBAResearchReceipt | null; sources: V1RetainedReceiptSource[] }>;
  readHistory?: (input: { date: string; gameId: string; eventId: string }) => ReturnType<typeof readV1AcquisitionHistory> };
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const reject = (): never => { throw new Error('V1_PREFLIGHT_INVALID'); };

export function createV1SingleGamePreflight(deps: Dependencies) {
  if (typeof window !== 'undefined') return reject();
  const { evidenceArchive, discoveryKey, discoverySecret, readReceipt } = deps;
  return async (input: { date: string; gameId: string; markets: string[]; refreshPreviouslyPurchasedMarkets?: string[];
    proposePreviouslyPurchasedRefreshes?: boolean; minimumQuoteValidityMs?: number }) => {
    input = structuredClone(input);
    if (!input || Object.keys(input).some(key => !['date', 'gameId', 'markets', 'refreshPreviouslyPurchasedMarkets',
      'proposePreviouslyPurchasedRefreshes', 'minimumQuoteValidityMs'].includes(key))
      || typeof input.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input.date)
      || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`)) || new Date(`${input.date}T00:00:00Z`).toISOString().slice(0, 10) !== input.date
      || typeof input.gameId !== 'string' || !/^\d+$/.test(input.gameId) || !Array.isArray(input.markets)
      || !input.markets.length || !input.markets.some(market => market.startsWith('player_'))
      || new Set(input.markets).size !== input.markets.length
      || input.markets.some(market => !NBA_VERIFIED_RESEARCH_MARKETS.includes(market)
        || !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))
      || input.proposePreviouslyPurchasedRefreshes !== undefined
        && (input.proposePreviouslyPurchasedRefreshes !== true || !deps.readHistory || input.refreshPreviouslyPurchasedMarkets !== undefined)
      || input.minimumQuoteValidityMs !== undefined
        && (!Number.isSafeInteger(input.minimumQuoteValidityMs) || input.minimumQuoteValidityMs < 0)
      || input.refreshPreviouslyPurchasedMarkets !== undefined && (!deps.readHistory || !Array.isArray(input.refreshPreviouslyPurchasedMarkets)
        || new Set(input.refreshPreviouslyPurchasedMarkets).size !== input.refreshPreviouslyPurchasedMarkets.length
        || input.refreshPreviouslyPurchasedMarkets.some(market => !input.markets.includes(market)))) return reject();
    const startedAt = Date.now();
    const discovery = await readV1DiscoveryEvidence(evidenceArchive, discoveryKey, discoverySecret);
    const token = await prepareNBAStrictPublicEvidence(input.date, {}, [], false, [], []);
    const expected = `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${input.date.replace(/-/g, '')}`;
    const captures = readNBAPreparedSourceCaptures(token, input.date).publicCaptures.filter(record => record.url === expected);
    const prepared = readNBAStrictPublicEvidence(token, input.date);
    if (!hasNBAPreparedOfficialCapture(token) || captures.length !== 1) return reject();
    let raw: { events?: Array<{ id?: unknown; status?: { type?: { name?: unknown; state?: unknown; completed?: unknown } } }> };
    try { raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(captures[0].body)); } catch { return reject(); }
    if (!Array.isArray(raw?.events)) return reject();
    const rawGames = raw.events.filter(game => game?.id === input.gameId);
    const state = rawGames[0]?.status?.type;
    if (rawGames.length !== 1 || state?.name !== 'STATUS_SCHEDULED' || state.state !== 'pre' || state.completed !== false) return reject();
    const games = prepared.schedule.filter(game => game.id === input.gameId);
    if (games.length !== 1) return reject();
    const game = games[0];
    const scheduled = Date.parse(game.gameTime);
    if (game.completed !== false || !Number.isFinite(scheduled) || nbaResearchSlateDate(game.gameTime) !== input.date
      || !game.homeTeam?.displayName || !game.awayTeam?.displayName || sameLocalSlateTeam(game.homeTeam.displayName, game.awayTeam.displayName)) return reject();
    const events = discovery.events.map((row: unknown) => {
      if (!row || typeof row !== 'object') return reject();
      const event = row as Record<string, unknown>;
      if (typeof event.id !== 'string' || !/^[a-f0-9]{32}$/.test(event.id) || event.sport_key !== 'basketball_nba'
        || typeof event.home_team !== 'string' || !event.home_team.trim() || typeof event.away_team !== 'string' || !event.away_team.trim()
        || sameLocalSlateTeam(event.home_team, event.away_team) || typeof event.commence_time !== 'string'
        || !Number.isFinite(Date.parse(event.commence_time))) return reject();
      return { id: event.id, homeTeam: event.home_team, awayTeam: event.away_team, commenceTime: event.commence_time };
    });
    if (new Set(events.map(event => event.id)).size !== events.length) return reject();
    const matches = events.filter(event => nbaResearchSlateDate(event.commenceTime) === input.date
      && sameLocalSlateTeam(event.homeTeam, game.homeTeam.displayName) && sameLocalSlateTeam(event.awayTeam, game.awayTeam.displayName)
      && Math.abs(Date.parse(event.commenceTime) - scheduled) <= 900000);
    if (matches.length !== 1) return reject();
    const event = matches[0];
    let cached: ReceiptRead;
    try { cached = await readReceipt(event.id); } catch { throw new Error('V1_RECEIPT_STORAGE_UNAVAILABLE'); }
    if (!cached || (cached.status !== 'found' && cached.status !== 'missing')
      || cached.status === 'found' && (!cached.receipt || typeof cached.receipt !== 'object')) throw new Error('V1_RECEIPT_STORAGE_INVALID');
    if (cached.status === 'found') {
      const receipt = cached.receipt;
      const data = receipt.data;
      if (!data || data.id !== event.id || data.sport_key !== 'basketball_nba' || data.home_team !== event.homeTeam
        || data.away_team !== event.awayTeam || Date.parse(data.commence_time) !== Date.parse(event.commenceTime)
        || !Number.isFinite(Date.parse(receipt.observedAt)) || Date.parse(receipt.observedAt) > Date.now() || !Array.isArray(receipt.regions)
        || receipt.regions.join(',') !== 'us,us2' || !Array.isArray(receipt.requestedMarkets)
        || receipt.requestedMarkets.some(market => typeof market !== 'string') || new Set(receipt.requestedMarkets).size !== receipt.requestedMarkets.length
        || receipt.marketObservedAt != null && (typeof receipt.marketObservedAt !== 'object' || Array.isArray(receipt.marketObservedAt)
          || Object.values(receipt.marketObservedAt).some(value => typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || Date.parse(value) > Date.now()))
        || data.bookmakers != null && (!Array.isArray(data.bookmakers) || data.bookmakers.some(book => !book || typeof book !== 'object'
          || typeof book.key !== 'string' || typeof book.title !== 'string' || book.markets != null && (!Array.isArray(book.markets)
            || book.markets.some(market => !market || typeof market.key !== 'string' || market.outcomes != null && !Array.isArray(market.outcomes)))))) {
        throw new Error('V1_RECEIPT_STORAGE_INVALID');
      }
    }
    let now = Date.now();
    readNBAStrictPublicEvidence(token, input.date);
    if (now < startedAt || now - Date.parse(discovery.completedAt) >= 300000
      || Math.min(scheduled, Date.parse(event.commenceTime)) <= now + APPROVAL_SAFETY_MARGIN_MS) return reject();
    const markets = NBA_VERIFIED_RESEARCH_MARKETS.filter(market => input.markets.includes(market));
    const retained = deps.readRetained ? await deps.readRetained({
      date: input.date, gameId: input.gameId, eventId: event.id, markets,
    }) : null;
    const history = deps.readHistory ? await deps.readHistory({ date: input.date, gameId: input.gameId, eventId: event.id }) : null;
    now = Date.now();
    if (now < startedAt || now - Date.parse(discovery.completedAt) >= 300000
      || Math.min(scheduled, Date.parse(event.commenceTime)) <= now + APPROVAL_SAFETY_MARGIN_MS) return reject();
    readNBAStrictPublicEvidence(token, input.date);
    const expectedEvent = { id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam };
    const minimumQuoteValidityMs = input.minimumQuoteValidityMs ?? 0;
    const retainedReceipt = retained?.receipt;
    const retainedCoverage = retainedReceipt
      ? nbaResearchMarketCoverage(retainedReceipt, expectedEvent, markets, now).flatMap(item => {
        if (item.needsRefresh) return [];
        const deadline = nbaResearchMarketDeadlineMs(retainedReceipt, expectedEvent, item.id, now);
        return deadline !== null && deadline > now + minimumQuoteValidityMs ? [item.id] : [];
      }) : [];
    const retainedValidityCoversReserve = retainedCoverage.length > 0;
    if (retained) {
      if (!Array.isArray(retained.sources) || retained.sources.some(source => !source
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(source.runId)
        || !/^[a-f0-9]{64}$/.test(source.planKey) || !/^[a-f0-9]{64}$/.test(source.receiptKey)
        || !Array.isArray(source.markets) || !source.markets.length
        || new Set(source.markets).size !== source.markets.length
        || source.markets.some(market => !markets.includes(market)))
        || new Set(retained.sources.map(source => source.runId)).size !== retained.sources.length
        || retainedCoverage.some(market => !retained.sources.some(source => source.markets.includes(market)))) {
        throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
      }
      if (retainedValidityCoversReserve && cached.status === 'found'
        && nbaResearchMarketCoverage(cached.receipt, expectedEvent, markets, now)
        .some(item => !item.needsRefresh && !retainedCoverage.includes(item.id))) {
        throw new Error('V1_PREFLIGHT_RETAINED_MARKETS_UNSUPPORTED');
      }
    }
    let planned: ReturnType<typeof planNBAResearch>;
    const receiptForPlanning = retained?.receipt
      ? retainedValidityCoversReserve ? retained.receipt : null
      : cached.status === 'found' ? cached.receipt : null;
    try { planned = planNBAResearch([event], markets, new Map([[event.id, receiptForPlanning]]),
      markets.length * 2, now, true, minimumQuoteValidityMs); }
    catch { throw new Error('V1_RECEIPT_STORAGE_INVALID'); }
    const refreshMarkets = planned.games[0].refreshMarkets;
    if (!refreshMarkets.length) throw new Error('V1_PREFLIGHT_NO_REFRESH_REQUIRED');
    if (refreshMarkets.length !== markets.length && (!retained || !retainedCoverage.length)) {
      throw new Error('V1_PREFLIGHT_RETAINED_MARKETS_UNSUPPORTED');
    }
    const preflight = { date: input.date, estimatedCredits: planned.expectedCredits, markets,
      games: [{ gameId: game.id, eventId: event.id, refreshMarkets }] };
    const retainedSources = retained?.sources.map(source => ({
      ...source, markets: source.markets.filter(market => retainedCoverage.includes(market)),
    })).filter(source => source.markets.length) ?? [];
    const previouslyPurchased = refreshMarkets.filter(market => history?.purchasedMarkets.includes(market));
    const approvedRefreshes = [...(input.proposePreviouslyPurchasedRefreshes ? previouslyPurchased
      : input.refreshPreviouslyPurchasedMarkets ?? [])].sort();
    if (history && retainedSources.some(source => !history.runIds.includes(source.runId))) {
      throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
    }
    if (JSON.stringify([...previouslyPurchased].sort()) !== JSON.stringify(approvedRefreshes)) {
      throw new Error('V1_REFRESH_AUTHORIZATION_REQUIRED');
    }
    const custody = history ? { previous: history.previous, purchasedMarkets: history.purchasedMarkets, runIds: history.runIds,
      refreshPreviouslyPurchasedMarkets: approvedRefreshes, retainedReceipts: retainedSources } : null;
    if (custody) Object.assign(preflight.games[0], { custodyDigest: hash(JSON.stringify(custody)) });
    const unsigned = { slateDate: input.date, evaluatedAt: new Date(now).toISOString(), markets: refreshMarkets,
      ...(retainedCoverage.length ? { retainedReceipts: retainedSources } : {}),
      ...(custody ? { custody, ...(history?.previous ? { previousAcquisition: history.previous.runId } : {}) } : {}),
      researchPolicy: 'PROVISIONAL_AVAILABILITY_V2',
      games: [{ gameId: game.id, eventId: event.id, home: game.homeTeam.displayName, away: game.awayTeam.displayName,
        scheduledStart: game.gameTime, providerStart: event.commenceTime }] };
    const planBytes = Buffer.from(JSON.stringify({ ...unsigned, planSha256: hash(JSON.stringify(unsigned)) }));
    const requestPath = `/v4/sports/basketball_nba/events/${event.id}/odds?${new URLSearchParams({ regions: 'us,us2', markets: refreshMarkets.join(','), oddsFormat: 'american' })}`;
    return { preflight, previouslyPurchasedRefreshes: approvedRefreshes, planToken: nbaFullSlatePlanToken(preflight), schedule: game, sourceEvent: event,
      eventId: event.id, planBytes, requestPath, cost: planned.expectedCredits, minimumQuoteValidityMs,
      conservativeCutoff: new Date(Math.min(scheduled, Date.parse(event.commenceTime)) - APPROVAL_SAFETY_MARGIN_MS).toISOString() };
  };
}