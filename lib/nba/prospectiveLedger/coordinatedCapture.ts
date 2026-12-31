import { captureCachedNBAProspectiveGame, type NBAProspectiveCaptureDependencies } from './capture';
import { normalizeNBAPlayerName } from '../players';
import { nbaSeasonYear } from '../prediction/v2/diagnostics';
import { withCachedOddsOnly } from '../../odds/client';
import type { NBAProspectivePredictionRecord } from './types';

export function selectNBAProspectiveCandidates(records: NBAProspectivePredictionRecord[]) {
  const best = new Map<string, { record: NBAProspectivePredictionRecord; ev: number }>();
  for (const record of records) {
    const snapshot = record.snapshot;
    const profit = snapshot.americanOdds > 0 ? snapshot.americanOdds / 100 : 100 / -snapshot.americanOdds;
    const ev = (snapshot.probability * profit - (1 - snapshot.probability)) * 100;
    if (ev < 3 || snapshot.probability < 0.1 || snapshot.probability > 0.9) continue;
    const key = `${snapshot.gameId}|${snapshot.playerId}|${snapshot.market}`;
    if (!best.has(key) || best.get(key)!.ev < ev) best.set(key, { record, ev });
  }
  return [...best.values()].map(row => row.record);
}

export async function prepareNBAProspectiveCapture(input: { date: string; gameId: string; playerNames: string[] },
  dependencies: NBAProspectiveCaptureDependencies) {
  const game = (await dependencies.schedule(input.date)).find(row => row.id === input.gameId);
  if (!game || game.completed || game.phase !== 'REGULAR') throw new Error('Exact upcoming regular-season NBA game required.');
  const cutoff = Date.parse(game.gameTime) - 3600000;
  if (dependencies.now().getTime() >= cutoff) throw new Error('NBA prospective capture closed at T-60 minutes.');
  const season = nbaSeasonYear(game.gameTime);
  const identities = new Map<string, Awaited<ReturnType<typeof dependencies.resolvePlayer>>>();
  const histories = new Map<string, Awaited<ReturnType<typeof dependencies.playerLogs>>>();
  const observed = new Map<number, string>();
  for (const name of [...new Set(input.playerNames)]) {
    const identity = await dependencies.resolvePlayer(name, [game.homeTeam, game.awayTeam]);
    if (identity.status !== 'MATCHED' || !identity.player?.team
      || normalizeNBAPlayerName(identity.player.name) !== normalizeNBAPlayerName(name)
      || ![game.homeTeam.id, game.awayTeam.id].includes(identity.player.team.id)
      || ![game.homeTeam.displayName, game.awayTeam.displayName].includes(identity.player.team.displayName)) {
      throw new Error(`Preload identity unresolved: ${name}`);
    }
    identities.set(normalizeNBAPlayerName(name), identity);
    const player = identity.player;
    for (const year of [season - 1, season]) histories.set(`${player.id}:${year}`, await dependencies.playerLogs(player.id, year));
    observed.set(player.id, dependencies.observedAt('logs', player.id));
    const prior = histories.get(`${player.id}:${season - 1}`)!;
    for (const stat of ['points', 'totalRebounds', 'assists']) {
      if (prior.filter(log => log.phase === 'REGULAR' && log.season === season - 1 && Date.parse(log.date) < cutoff
        && (log.stats.minutes ?? 0) >= 5 && Number.isFinite(log.stats[stat])).length < 20)
        throw new Error(`Preload baseline insufficient: ${name}/${stat}`);
    }
  }
  const injuries = await dependencies.injuries();
  const injuryObservedAt = dependencies.observedAt('injuries');
  return {
    game, players: identities.size, preparedAt: injuryObservedAt,
    async run(refresh: () => Promise<void>) {
      const start = dependencies.now().getTime();
      if (start >= cutoff || [...observed.values(), injuryObservedAt].some(time => start - Date.parse(time) > 15 * 60000))
        throw new Error('Preload expired or T-60 cutoff reached; refresh not started.');
      await refresh();
      const staged = new Map<string, NBAProspectivePredictionRecord>();
      const result = await withCachedOddsOnly(() => captureCachedNBAProspectiveGame(input, {
        ...dependencies,
        schedule: async () => [game],
        resolvePlayer: async name => identities.get(normalizeNBAPlayerName(name)) ?? { status: 'UNRESOLVED', player: null },
        playerLogs: async (id, year) => histories.get(`${id}:${year}`) ?? [],
        injuries: async () => injuries,
        observedAt: (source, id) => source === 'injuries' ? injuryObservedAt : observed.get(id!)!,
        capture: async snapshot => {
          const record = { snapshot, currentGrade: 'PENDING' as const, currentActual: null, currentRevisionId: null };
          const created = !staged.has(snapshot.predictionId);
          staged.set(snapshot.predictionId, staged.get(snapshot.predictionId) ?? record);
          return { created, record: staged.get(snapshot.predictionId)! };
        },
      }));
      const selected = selectNBAProspectiveCandidates([...staged.values()]);
      let captured = 0;
      let duplicates = 0;
      for (const record of selected) {
        const now = dependencies.now().getTime();
        const quote = record.snapshot.inputs.quote as { cacheObservedAt: string; quoteUpdatedAt: string };
        const observed = Date.parse(quote.cacheObservedAt);
        const updated = Date.parse(quote.quoteUpdatedAt);
        if (now >= cutoff || !Number.isFinite(observed) || !Number.isFinite(updated) || observed > now || updated > observed
          || now - observed > 300000 || now - updated > 300000) throw new Error('Capture window expired before persistence.');
        const saved = await dependencies.capture(record.snapshot);
        if (saved.created) captured += 1; else duplicates += 1;
      }
      return { evaluated: result.evaluated, rejected: result.rejected, reasons: result.reasons,
        staged: staged.size, selected: selected.length, captured, duplicates, elapsedMs: dependencies.now().getTime() - start };
    },
  };
}