import { createHash } from 'node:crypto';
import { resolveIdentity } from '../intelligence/identity';
import type { IdentityEntry } from '../intelligence/types';
import { NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { bindLocalResearchGames } from './localResearchGameBindings';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import type { NBAResearchQuote } from './researchReceipt';

type BindingInput = Parameters<typeof bindLocalResearchGames>[0];
type Receipt = { eventId: string; planSha256: string; requestPath: string; actualCredits: number; httpStatus: number;
  observedAt: string; bodySha256: string; bodyBase64: string };
const modelMarkets = { player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists', player_threes: '3pm',
  player_blocks: 'blocks', player_steals: 'steals', player_turnovers: 'turnovers', player_points_rebounds_assists: 'pra',
  player_points_rebounds: 'pr', player_points_assists: 'pa', player_rebounds_assists: 'ra' } as const;
type Quote = NBAResearchQuote & { gameId: string; modelMarket: (typeof modelMarkets)[keyof typeof modelMarkets];
  identity: { status: 'MATCHED'; playerId: number; teamId: number }
  | { status: 'DATED_BINDING_REQUIRED'; playerId: null; teamId: null } };
type Payload = { id: string; sport_key: string; home_team: string; away_team: string; commence_time: string;
  bookmakers: Array<{ key: string; title: string; markets: Array<{ key: string; last_update: string;
    outcomes: Array<{ description: string; name: string; point: number; price: number }> }> }> };

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fail = (reason: string): never => { throw new Error(`NBA_LOCAL_RECEIPT_PREPARATION_${reason}`); };
const nameKey = (value: string) => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[.,'\u2019]/g, '').replace(/\s+/g, ' ').trim();

export function prepareLocalReceiptResearch(input: BindingInput & { receipt: Receipt; identities: IdentityEntry[] }): {
  planSha256: string; sourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED'; identitySourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED';
  receipt: { eventId: string; bodySha256: string; observedAt: string; actualCredits: number }; quotes: Quote[];
} {
  const bindings = bindLocalResearchGames(input);
  const { plan, receipt, nowMs } = input;
  const games = plan.games.filter(game => game.eventId === receipt.eventId);
  const binding = bindings.games.filter(game => game.eventId === receipt.eventId);
  if (games.length !== 1 || binding.length !== 1) return fail('EVENT_INVALID');
  const game = games[0];
  const observed = Date.parse(receipt.observedAt);
  if (receipt.planSha256 !== plan.planSha256 || receipt.requestPath !== game.path || receipt.httpStatus !== 200
    || !Number.isSafeInteger(receipt.actualCredits) || receipt.actualCredits < 0 || receipt.actualCredits > game.expectedCredits
    || !Number.isFinite(observed) || observed < Date.parse(plan.evaluatedAt) || observed > nowMs || nowMs - observed > 300_000
    || typeof receipt.bodyBase64 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.bodySha256)) return fail('RECEIPT_INVALID');
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  if (!body.length || body.length > 1_500_000 || body.toString('base64') !== receipt.bodyBase64
    || digest(body) !== receipt.bodySha256) return fail('RECEIPT_INVALID');
  let payload: Payload;
  try { payload = JSON.parse(body.toString('utf8')); } catch { return fail('RECEIPT_INVALID'); }
  if (!payload || payload.id !== game.eventId || payload.sport_key !== 'basketball_nba'
    || !sameLocalSlateTeam(payload.home_team, game.home) || !sameLocalSlateTeam(payload.away_team, game.away)
    || typeof payload.commence_time !== 'string' || Date.parse(payload.commence_time) !== Date.parse(game.providerStart)
    || !Array.isArray(payload.bookmakers)) return fail('EVENT_INVALID');
  if (!Array.isArray(input.identities) || input.identities.some(entry => !entry || !Number.isSafeInteger(entry.espnId)
    || entry.espnId <= 0 || !Number.isSafeInteger(entry.teamId) || entry.teamId <= 0
    || typeof entry.name !== 'string' || !nameKey(entry.name) || !Array.isArray(entry.aliases)
    || entry.aliases.some(alias => typeof alias !== 'string' || !nameKey(alias))
    || !Number.isFinite(Date.parse(entry.validFrom)) || (entry.validTo !== null
      && (!Number.isFinite(Date.parse(entry.validTo)) || Date.parse(entry.validTo) <= Date.parse(entry.validFrom))))) return fail('IDENTITY_INVALID');
  const quotes: Quote[] = [];
  const books = new Set<string>();
  const selections = new Set<string>();
  for (const book of payload.bookmakers) {
    if (!book || typeof book.key !== 'string' || !book.key.trim() || typeof book.title !== 'string' || !book.title.trim()
      || !Array.isArray(book.markets) || books.has(book.key)) return fail('BOOK_INVALID');
    books.add(book.key);
    const markets = new Set<string>();
    for (const market of book.markets) {
      if (!market || typeof market.key !== 'string' || !plan.markets.includes(market.key)
        || !(NBA_SUPPORTED_PLAYER_PROP_MARKETS as readonly string[]).includes(market.key)) return fail('MARKET_OUT_OF_SCOPE');
      if (markets.has(market.key) || !Array.isArray(market.outcomes)) return fail('MARKET_INVALID');
      markets.add(market.key);
      const updated = typeof market.last_update === 'string' ? Date.parse(market.last_update) : NaN;
      if (!Number.isFinite(updated) || updated > observed || nowMs - updated > 300_000) return fail('QUOTE_STALE');
      for (const outcome of market.outcomes) {
        if (!outcome || typeof outcome.description !== 'string' || !nameKey(outcome.description)
          || !['Over', 'Under'].includes(outcome.name) || !Number.isFinite(outcome.point)
          || !Number.isSafeInteger(outcome.price) || Math.abs(outcome.price) < 100) return fail('QUOTE_INVALID');
        const resolved = binding[0].teamIds.map(teamId => ({ teamId,
          ...resolveIdentity(outcome.description, teamId, game.scheduledStart, input.identities) }));
        const matches = resolved.filter(entry => entry.playerId !== null);
        const conflictingTeams = matches.length === 1 && input.identities.some(entry => entry.espnId === matches[0].playerId
          && entry.teamId !== matches[0].teamId && Date.parse(entry.validFrom) <= Date.parse(game.scheduledStart)
          && (entry.validTo === null || Date.parse(game.scheduledStart) < Date.parse(entry.validTo)));
        const identity: Quote['identity'] = matches.length === 1 && !conflictingTeams
          && resolved.every(entry => !entry.reason?.startsWith('Ambiguous'))
          ? { status: 'MATCHED', playerId: matches[0].playerId!, teamId: matches[0].teamId }
          : { status: 'DATED_BINDING_REQUIRED', playerId: null, teamId: null };
        const subject = identity.status === 'MATCHED' ? `id:${identity.playerId}`
          : `name:${nameKey(outcome.description)}`;
        const key = JSON.stringify([book.key, market.key, subject, outcome.point, outcome.name]);
        if (selections.has(key)) return fail('QUOTE_DUPLICATE');
        selections.add(key);
        quotes.push({ gameId: game.gameId, identity, modelMarket: modelMarkets[market.key as keyof typeof modelMarkets],
          eventId: game.eventId, tipoff: game.providerStart,
          homeTeam: payload.home_team, awayTeam: payload.away_team, sourceMarket: market.key, period: 'FULL_GAME',
          isAlternate: false, player: outcome.description, team: null, selection: outcome.name, line: outcome.point,
          odds: outcome.price, bookKey: book.key, book: book.title, updatedAt: market.last_update,
          observedAt: receipt.observedAt, regions: ['us', 'us2'] });
      }
    }
  }
  return { planSha256: plan.planSha256, sourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED',
    identitySourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED', receipt: { eventId: receipt.eventId,
      bodySha256: receipt.bodySha256, observedAt: receipt.observedAt, actualCredits: receipt.actualCredits }, quotes };
}