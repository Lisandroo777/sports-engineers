import { verifyNBAOperatorGrant } from '../operatorGrant';
import { NBA_VERIFIED_RESEARCH_MARKETS } from './researchReceipt';
import { nbaFullSlatePlanToken } from './researchPreflight';
import { claimV1AcquisitionDispatch, type V1DispatchClaimRedis } from './v1AcquisitionDispatchClaim';

type Plan = Parameters<typeof nbaFullSlatePlanToken>[0];

export async function claimV1VerifiedDispatch(input: {
  redis: V1DispatchClaimRedis;
  grantToken: string;
  secret: string;
  date: string;
  planToken: string;
  eventId: string;
  plan: Plan;
  refreshMarkets: string[];
}): Promise<void> {
  const reject = (): never => { throw new Error('V1_VERIFIED_DISPATCH_REJECTED'); };
  const { redis, grantToken, secret, date, planToken, eventId } = input;
  const plan = structuredClone(input.plan);
  const refreshMarkets = structuredClone(input.refreshMarkets);
  const validMarkets = (markets: unknown): markets is string[] => Array.isArray(markets)
    && new Set(markets).size === markets.length
    && markets.every(market => typeof market === 'string' && NBA_VERIFIED_RESEARCH_MARKETS.includes(market));
  if (!plan || typeof date !== 'string' || date !== plan.date || typeof planToken !== 'string'
    || !/^[a-f0-9]{64}$/.test(planToken) || typeof eventId !== 'string' || !/^[a-f0-9]{32}$/.test(eventId)
    || !validMarkets(plan.markets) || !plan.markets.length || !validMarkets(refreshMarkets) || !refreshMarkets.length
    || !Array.isArray(plan.games) || !plan.games.length || !Number.isSafeInteger(plan.estimatedCredits)
    || plan.games.some(game => !game || typeof game.gameId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(game.gameId)
      || typeof game.eventId !== 'string' || !/^[a-f0-9]{32}$/.test(game.eventId)
      || !validMarkets(game.refreshMarkets) || game.refreshMarkets.some(market => !plan.markets.includes(market)))
    || new Set(plan.games.map(game => game.gameId)).size !== plan.games.length
    || new Set(plan.games.map(game => game.eventId)).size !== plan.games.length
    || plan.estimatedCredits !== plan.games.reduce((sum, game) => sum + game.refreshMarkets.length * 2, 0)) return reject();
  const game = plan.games.find(row => row.eventId === eventId);
  if (!game || !game.refreshMarkets.length || JSON.stringify([...game.refreshMarkets].sort()) !== JSON.stringify([...refreshMarkets].sort())
    || nbaFullSlatePlanToken(plan) !== planToken) return reject();
  const expected = { date, planToken, markets: plan.markets, regions: ['us', 'us2'],
    maxCredits: plan.estimatedCredits, maxRequests: plan.games.filter(row => row.refreshMarkets.length > 0).length };
  const grant = verifyNBAOperatorGrant(grantToken, secret, { date, planToken });
  if (!grant) return reject();
  const scope = grant.games != null
    ? { ...expected, gameId: '', eventId: '', refreshMarkets: [], games: plan.games }
    : plan.games.length === 1
      ? { ...expected, gameId: game.gameId, eventId, refreshMarkets: game.refreshMarkets }
      : null;
  if (!scope || !verifyNBAOperatorGrant(grantToken, secret, scope)) return reject();
  const markets = NBA_VERIFIED_RESEARCH_MARKETS.filter(market => game.refreshMarkets.includes(market));
  const query = new URLSearchParams({ regions: 'us,us2', markets: markets.join(','), oddsFormat: 'american' });
  const requestPath = `/v4/sports/basketball_nba/events/${eventId}/odds?${query}`;
  await claimV1AcquisitionDispatch(redis, { planHash: planToken, eventId, requestPath, expiresAtMs: grant.expiresAt });
}