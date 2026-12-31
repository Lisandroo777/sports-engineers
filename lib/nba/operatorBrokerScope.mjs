import { validNBAOperatorGrantScope, NBA_SLATE_BATCH_GRANT_MAX_TTL_MS,
  verifyNBAOneOffTestAuthorization } from './operatorGrant.ts';
import { requireNBAManualAcquisitionOpen } from './manualAcquisitionDeadline.ts';
import { NBA_FULL_SLATE_MAX_INPUT_GAMES } from './fullSlateScope.ts';

export function nbaOperatorBrokerScopeType(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'invalid';
  return value.games != null ? 'slate' : 'single';
}

export function validateNBAOperatorBrokerRequest(value, now = Date.now(), secret = process.env.PAID_RESEARCH_OPERATOR_SECRET) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (Object.prototype.hasOwnProperty.call(value, 'testAuthorization')) return null;
  const isHostedV1Test = value.authorizationWorkflow === 'v1-hosted-test';
  if (value.authorizationWorkflow !== undefined && !isHostedV1Test) return null;
  const testAuthorization = value.testAuthorizationToken === undefined ? undefined
    : verifyNBAOneOffTestAuthorization(value.testAuthorizationToken, secret, now);
  if (value.testAuthorizationToken !== undefined && !testAuthorization) return null;
  if (testAuthorization && !isHostedV1Test) return null;
  if (isHostedV1Test && !testAuthorization) return null;
  if (isHostedV1Test && value.testAuthorizationId !== testAuthorization.id) return null;
  if (!isHostedV1Test && value.testAuthorizationId !== undefined) return null;
  if (value.games != null) {
    if (!Array.isArray(value.games) || value.games.length > NBA_FULL_SLATE_MAX_INPUT_GAMES) return null;
    const scope = { date: value.date, planToken: value.planToken, gameId: '', eventId: '', refreshMarkets: [],
      markets: value.markets, regions: value.regions, maxCredits: value.estimatedCredits,
      maxRequests: value.estimatedRequests,
      ...(testAuthorization ? { testAuthorization: { id: testAuthorization.id, maxCredits: testAuthorization.maxCredits,
        maxRequests: testAuthorization.maxRequests, approvedBy: testAuthorization.approvedBy,
        issuedAt: testAuthorization.issuedAt, expiresAt: testAuthorization.expiresAt } } : {}),
      games: value.games.map(game => ({ gameId: game?.gameId, eventId: game?.eventId, refreshMarkets: game?.refreshMarkets })) };
    if (!validNBAOperatorGrantScope(scope) || !Array.isArray(value.selectedGameIds)
      || value.authorizationExpiresAt != null && (!Number.isSafeInteger(value.authorizationExpiresAt)
        || value.authorizationExpiresAt <= now || value.authorizationExpiresAt - now > NBA_SLATE_BATCH_GRANT_MAX_TTL_MS
        || !Number.isSafeInteger(value.expiresAt) || value.authorizationExpiresAt > value.expiresAt)
      || value.selectedGameIds.length !== scope.games.length || new Set(value.selectedGameIds).size !== scope.games.length
      || scope.games.some(game => !value.selectedGameIds.includes(game.gameId))
      || value.games.some(game => !/^[0-9A-Za-z .,'-]{3,100}$/.test(game.matchup ?? '')
        || !Number.isFinite(Date.parse(game.commenceTime))
        || (() => { try { requireNBAManualAcquisitionOpen(Date.parse(game.commenceTime), now); return false; } catch { return true; } })())) return null;
    return { scope, authorizationExpiresAt: value.authorizationExpiresAt,
      matchup: value.games.map(game => `${game.matchup} (${game.gameId}, ${game.eventId}, ${game.refreshMarkets.length * 2} credits; requested: ${game.refreshMarkets.join(', ') || 'none'})`).join('\n'),
      commenceTime: value.games.map(game => `${game.gameId}: ${game.commenceTime}`).join('\n') };
  }
  const game = value.game;
  const scope = { date: value.date, planToken: value.planToken, gameId: game?.gameId, eventId: game?.eventId,
    markets: value.markets, refreshMarkets: game?.refreshMarkets, regions: value.regions,
    maxCredits: value.estimatedCredits, maxRequests: 1 };
  if (testAuthorization) scope.testAuthorization = { id: testAuthorization.id, maxCredits: testAuthorization.maxCredits,
    maxRequests: testAuthorization.maxRequests, approvedBy: testAuthorization.approvedBy,
    issuedAt: testAuthorization.issuedAt, expiresAt: testAuthorization.expiresAt };
  if (!validNBAOperatorGrantScope(scope) || !Array.isArray(value.selectedGameIds)
    || value.selectedGameIds.length !== 1 || value.selectedGameIds[0] !== scope.gameId
    || !/^[0-9A-Za-z .,'-]{3,100}$/.test(game.matchup ?? '')
    || !Number.isFinite(Date.parse(game.commenceTime))
    || (() => { try { requireNBAManualAcquisitionOpen(Date.parse(game.commenceTime), now); return false; } catch { return true; } })()) return null;
  return { scope, matchup: game.matchup, commenceTime: game.commenceTime };
}
