import { createHash } from 'node:crypto';
import { normalizeNBAPlayerName } from '../players';
import { getNBAMarketMetadata } from '../oddsTypes';
import { isAllowedNBAAmericanOdds } from '../researchMarkets';
import type { NBAGame, NBAPlayer } from '../types';
import { normalizeNBAResearchReceipt, type NBAResearchQuote } from '../prediction/researchReceipt';
import { sameLocalSlateTeam } from '../prediction/localSlateTeamIdentity';
import { readV1HistoricalSingleGameReceipt, type V1SingleGamePlan } from '../prediction/v1SingleGameReceipt';

const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

export async function readDeepside2HistoricalReceipt(input: {
  game: NBAGame;
  players: readonly Pick<NBAPlayer, 'id' | 'name'>[];
  planBytes: Uint8Array;
  receiptBytes: Uint8Array;
  evaluatedAt: string;
}): Promise<{ receiptHash: string; quotesByPlayer: Map<number, NBAResearchQuote[]>; gameQuotes: NBAResearchQuote[];
  providerTipoff: string; gameBinding: { sourceGameId: string; eventId: string; homeTeam: string; awayTeam: string } }> {
  if (!input.planBytes.byteLength || input.planBytes.byteLength > 1_000_000
    || !input.receiptBytes.byteLength || input.receiptBytes.byteLength > 2_100_000) {
    throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_INVALID');
  }
  const plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(input.planBytes)) as V1SingleGamePlan;
  const receiptHash = hash(input.receiptBytes);
  const archive = {
    async read(key: string) { return key === receiptHash ? input.receiptBytes : null; },
    async save() { throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_READ_ONLY'); },
  };
  const retained = await readV1HistoricalSingleGameReceipt(archive, receiptHash, plan);
  const game = plan.games[0];
  const evaluated = Date.parse(input.evaluatedAt);
  if (game.gameId !== input.game.id || Date.parse(game.scheduledStart) !== Date.parse(input.game.gameTime)
    || !sameLocalSlateTeam(game.home, input.game.homeTeam.displayName)
    || !sameLocalSlateTeam(game.away, input.game.awayTeam.displayName)
    || !Number.isFinite(evaluated) || Date.parse(retained.receipt.observedAt) > evaluated
    || evaluated >= Date.parse(input.game.gameTime)) throw new Error('DEEPSIDE2_HISTORICAL_RECEIPT_GAME_MISMATCH');

  const identities = new Map<string, number[]>();
  for (const player of input.players) {
    const key = normalizeNBAPlayerName(player.name);
    identities.set(key, [...identities.get(key) ?? [], player.id]);
  }
  const quotesByPlayer = new Map<number, NBAResearchQuote[]>();
  const gameQuotes: NBAResearchQuote[] = [];
  for (const quote of normalizeNBAResearchReceipt(retained.receipt, retained.expected, undefined, evaluated)) {
    if (!isAllowedNBAAmericanOdds(quote.odds)) continue;
    if (!quote.player) {
      if (quote.period === 'FULL_GAME' && ['h2h', 'spreads', 'totals', 'team_totals'].includes(quote.sourceMarket)) gameQuotes.push(quote);
      continue;
    }
    if (!getNBAMarketMetadata(quote.sourceMarket)) continue;
    const players = identities.get(normalizeNBAPlayerName(quote.player)) ?? [];
    if (players.length !== 1) continue;
    const rows = quotesByPlayer.get(players[0]) ?? [];
    rows.push(quote);
    quotesByPlayer.set(players[0], rows);
  }
  return { receiptHash, quotesByPlayer, gameQuotes, providerTipoff: retained.expected.tipoff, gameBinding: {
    sourceGameId: game.gameId, eventId: retained.expected.id,
    homeTeam: retained.expected.homeTeam, awayTeam: retained.expected.awayTeam,
  } };
}
