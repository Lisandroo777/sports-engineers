import { createHash } from 'node:crypto';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP } from '../fullSlateScope';

export const LOCAL_SLATE_BILLING_ACKNOWLEDGMENT = 'EXPECTED_CREDITS_ARE_NOT_A_GUARANTEED_SPENDING_CAP';
export const APPROVAL_SAFETY_MARGIN_MS = 0;

type ScopeGame = Readonly<{ gameId: string; eventId: string; home: string; away: string;
  scheduledStart?: string; providerStart: string }>;

export function createLocalSlateApprovalScope(input: { slateDate: string; games: readonly ScopeGame[];
  markets: readonly string[]; regions: readonly string[]; oddsFormat: string; nowMs: number }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.slateDate) || !Number.isSafeInteger(input.nowMs)
    || input.markets.length < 1 || input.regions.length < 1
    || input.oddsFormat !== 'american') throw new Error('NBA_LOCAL_APPROVAL_SCOPE_INVALID');
  const gameIds = new Set<string>();
  const eventIds = new Set<string>();
  const events = input.games.map(game => {
    if (!/^\d+$/.test(game.gameId) || !/^[a-f0-9]{32}$/.test(game.eventId)
      || !game.home.trim() || !game.away.trim() || game.home === game.away
      || !Number.isFinite(Date.parse(game.providerStart)) || gameIds.has(game.gameId) || eventIds.has(game.eventId)) {
      throw new Error('NBA_LOCAL_APPROVAL_SCOPE_EVENT_INVALID');
    }
    gameIds.add(game.gameId);
    eventIds.add(game.eventId);
    return { gameId: game.gameId, eventId: game.eventId, home: game.home, away: game.away,
      ...(game.scheduledStart ? { scheduledStart: game.scheduledStart } : {}), providerStart: game.providerStart };
  }).sort((left, right) => left.eventId.localeCompare(right.eventId));
  const earliestConservativeStart = events.length ? Math.min(...events.map(game => {
    const scheduled = game.scheduledStart == null ? Number.POSITIVE_INFINITY : Date.parse(game.scheduledStart);
    const provider = Date.parse(game.providerStart);
    if (!Number.isFinite(scheduled) && scheduled !== Number.POSITIVE_INFINITY || !Number.isFinite(provider)) {
      throw new Error('NBA_LOCAL_APPROVAL_SCOPE_EVENT_INVALID');
    }
    return Math.min(scheduled, provider);
  })) : input.nowMs;
  const expiresAt = new Date(earliestConservativeStart - (events.length ? APPROVAL_SAFETY_MARGIN_MS : 0)).toISOString();
  if (events.length && Date.parse(expiresAt) <= input.nowMs) throw new Error('NBA_LOCAL_APPROVAL_WINDOW_CLOSED');
  const expectedCredits = events.length * input.markets.length * input.regions.length;
  if (expectedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) throw new Error('NBA_LOCAL_APPROVAL_SCOPE_CREDIT_CAP');
  const unsigned = { version: 1 as const, slateDate: input.slateDate, events,
    markets: [...input.markets], regions: [...input.regions], oddsFormat: input.oddsFormat,
    requestCount: events.length, expectedCredits,
    billingAcknowledgement: LOCAL_SLATE_BILLING_ACKNOWLEDGMENT, retries: 0 as const, expiresAt };
  const scopeSha256 = createHash('sha256').update(JSON.stringify(unsigned)).digest('hex');
  return { ...unsigned, scopeSha256 };
}