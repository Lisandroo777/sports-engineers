import type { OddsEvent } from '../../../odds/types';
import { getOddsEventsForSport } from '../../../odds/client';
import type { PickPresentationInput } from '../../presentation';
import { nbaActivationCacheKey } from '../activationCache';
import { loadCachedNBAPlayerProps } from '../cachedProps';
import { loadCachedNBAGameQuotes } from './quotes';
import { getNBATeamRoster, getNBAPlayer, resolveNBAEventPlayer } from '../../players';
import { getNBASchedule } from '../../schedule';
import { getNBAPlayerGameLogs } from '../../stats';
import { nbaHistoricalResearch } from '../../researchHistory';
import { matchesNBAResearchFilter, type NBAResearchFilter } from '../../researchMarkets';
import { loadNBAResearchEvents, loadNBAResearchReceipt, nbaResearchSlateDate, normalizeNBAResearchReceipt } from '../researchReceipt';
import { nbaResearchQuotePresentation } from '../researchPresentation';
import { exactNBAQuoteHistory, loadNBAHistoricalPeriods } from '../periodResearch';
import { espnNBASiteFetch } from '../../client';

export async function loadCachedNBAEventResearch(date: string, events?: OddsEvent[], filter?: NBAResearchFilter,
  options: { includeHistoricalReceiptQuotes?: boolean } = {}): Promise<PickPresentationInput[]> {
  const listed = events ?? [...new Map([...(await getOddsEventsForSport('basketball_nba').catch(() => [])),
    ...(await loadNBAResearchEvents(date).catch(() => []))].map(event => [event.id, event])).values()];
  const inputs: PickPresentationInput[] = [];
  const histories = new Map<number, ReturnType<typeof getNBAPlayerGameLogs>>();
  const teamHistories = new Map<string, ReturnType<typeof loadNBAHistoricalPeriods>>();
  const schedule = await getNBASchedule(date).catch(() => []);
  const rosters = new Map<string, ReturnType<typeof getNBATeamRoster>>();
  const profiles = new Map<number, ReturnType<typeof getNBAPlayer>>();
  const identities = new Map<string, ReturnType<typeof resolveNBAEventPlayer>>();
  const identityFor = (event: OddsEvent, player: string) => {
    const key = `${event.id}:${player}`;
    if (!identities.has(key)) {
      const games = schedule.filter(game => game.homeTeam.displayName === event.homeTeam && game.awayTeam.displayName === event.awayTeam
        && Math.abs(Date.parse(game.gameTime) - Date.parse(event.commenceTime)) <= 15 * 60000);
      identities.set(key, games.length === 1 ? resolveNBAEventPlayer(player, [games[0].homeTeam, games[0].awayTeam], {
        roster: (teamId, team) => {
          if (!rosters.has(teamId)) rosters.set(teamId, getNBATeamRoster(teamId, team));
          return rosters.get(teamId)!;
        },
        profile: playerId => {
          const id = Number(playerId);
          if (!profiles.has(id)) profiles.set(id, getNBAPlayer(id));
          return profiles.get(id)!;
        },
      }) : Promise.resolve({ status: 'UNRESOLVED', player: null }));
    }
    return identities.get(key)!;
  };
  for (const event of listed.filter(entry => Number.isFinite(Date.parse(entry.commenceTime)) && nbaResearchSlateDate(entry.commenceTime) === date && Date.parse(entry.commenceTime) > Date.now())) {
    if (!/^[a-f0-9]{32}$/.test(event.id)) continue;
    const broadReceipt = await loadNBAResearchReceipt(event.id).catch(() => null);
    const receiptTime = broadReceipt ? Date.parse(broadReceipt.observedAt) : Date.now();
    const broadQuotes = broadReceipt ? normalizeNBAResearchReceipt(broadReceipt, {
      id: event.id, tipoff: event.commenceTime, homeTeam: event.homeTeam, awayTeam: event.awayTeam,
    }, filter, options.includeHistoricalReceiptQuotes ? receiptTime : Date.now()) : [];
    if (broadQuotes.length) {
      const presentations = await Promise.all(broadQuotes.map(async quote => {
        let history = 'Historical research unavailable: exact player/team identity or period data not connected. No substitute used.';
        let playerId: number | null = null;
        let playerTeam: string | null = null;
        let identityStatus: 'MATCHED' | 'AMBIGUOUS' | 'UNRESOLVED' | 'NOT_PLAYER_PROP' = quote.player ? 'UNRESOLVED' : 'NOT_PLAYER_PROP';
        let identityFailure: string | null = null;
        if (quote.player) {
          const identity = await identityFor(event, quote.player);
          identityFailure = identity.status === 'MATCHED' ? null : `PLAYER_IDENTITY_${identity.status}`;
          identityStatus = identity.status === 'MATCHED' ? 'MATCHED' : identity.status === 'AMBIGUOUS' ? 'AMBIGUOUS' : 'UNRESOLVED';
          playerId = identity.player?.id ?? null;
          playerTeam = identity.player?.team?.displayName ?? null;
          if (identity.status === 'MATCHED' && identity.player) {
            const player = identity.player;
            if (!histories.has(player.id)) histories.set(player.id, getNBAPlayerGameLogs(player.id).catch(() => []));
            const logs = await histories.get(player.id)!;
            if (quote.period === 'Q1') {
              const periodKey = `player:${player.id}`;
              if (!teamHistories.has(periodKey)) teamHistories.set(periodKey, loadNBAHistoricalPeriods(logs.filter(log => Date.parse(log.date) + 6 * 3600000 < Date.now()).slice(-20).map(log => log.gameId)));
              history = exactNBAQuoteHistory({ ...quote, team: player.team!.displayName }, await teamHistories.get(periodKey)!, player.id);
            } else history = nbaHistoricalResearch(quote.sourceMarket, logs, quote.line!, quote.selection === 'Yes' || quote.selection === 'Over' ? 'over' : 'under', quote.tipoff);
          }
        } else {
          const teamName = quote.team ?? quote.homeTeam;
          if (!teamHistories.has(teamName)) teamHistories.set(teamName, (async () => {
            const teams = await espnNBASiteFetch<{ sports?: Array<{ leagues?: Array<{ teams?: Array<{ team: { id: string; displayName: string } }> }> }> }>('teams', {}, 86400);
            const team = teams.sports?.flatMap(sport => sport.leagues ?? []).flatMap(league => league.teams ?? []).find(entry => entry.team.displayName === teamName)?.team;
            if (!team) return [];
            const schedule = await espnNBASiteFetch<{ events?: Array<{ id: string; date: string; competitions?: Array<{ status?: { type?: { completed?: boolean } } }> }> }>(`teams/${team.id}/schedule`, {}, 3600);
            return loadNBAHistoricalPeriods((schedule.events ?? []).filter(game => game.competitions?.[0]?.status?.type?.completed
              && Date.parse(game.date) + 6 * 3600000 < Math.min(Date.now(), Date.parse(event.commenceTime))).slice(-20).map(game => game.id));
          })().catch(() => []));
          history = exactNBAQuoteHistory(quote, await teamHistories.get(teamName)!);
        }
        const presentation = nbaResearchQuotePresentation(quote, history);
        if (options.includeHistoricalReceiptQuotes) {
          const freshnessWindow = quote.sourceMarket.endsWith('_q1') ? 120000 : 300000;
          presentation.quoteStatus = Date.now() - Date.parse(quote.updatedAt) <= freshnessWindow ? 'CURRENT' : 'STALE';
        }
        if (quote.player && presentation.subject.kind === 'PLAYER_PROP') {
          presentation.subject.player = { id: playerId, name: quote.player, team: playerTeam };
          presentation.missing = [...(presentation.missing ?? []),
            ...(identityFailure ? [identityFailure] : []),
            ...(identityStatus !== 'MATCHED' ? [`Player identity ${identityStatus.toLowerCase()}; no model probability or EV evaluated.`] : [])];
        }
        return presentation;
      }));
      inputs.push(...presentations);
      continue;
    }
    const result = await loadCachedNBAGameQuotes({ cacheKey: nbaActivationCacheKey(event.id),
      binding: { sourceGameId: event.id, eventId: event.id, homeTeam: event.homeTeam, awayTeam: event.awayTeam }, predictionAt: new Date().toISOString() });
    const common = { tierDecision: null, trueProbability: null, modelProbability: null, evPercent: null, researchScore: null,
      seasonPhase: null, seasonPhaseCertainty: 'MISSING' as const,
      missing: ['Exact ESPN event/season/model binding and verified availability required; provider quotes alone are not recommendations.'] };
    for (const quote of result.quotes.filter(quote => Date.parse(quote.commenceTime) === Date.parse(event.commenceTime))) inputs.push({ ...common,
      candidateId: `provider.${event.id}.${quote.market}.${quote.selection}.${quote.team}.${quote.line}.${quote.sportsbookKey}`,
      subject: { kind: 'GAME_LINE', gameId: event.id, home: { id: null, name: event.homeTeam }, away: { id: null, name: event.awayTeam },
        market: { key: quote.market, label: quote.market, type: quote.market, line: quote.line, selection: quote.selection, team: quote.team } },
      sportsbook: quote.sportsbook, americanOdds: quote.americanOdds, quoteStatus: 'CURRENT',
      researchEvidence: [{ id: `quote.${event.id}.${quote.sportsbookKey}.${quote.market}`, category: 'VERIFIED_QUOTE',
        source: 'THE_ODDS_API', detail: `Provider event ${event.id}; ${event.awayTeam} @ ${event.homeTeam}; tipoff ${event.commenceTime}; quote updated ${quote.updatedAt}.`,
        observedAt: quote.observedAt, stance: 'CONTEXT' }] });
    const props = await loadCachedNBAPlayerProps(event.id, event.commenceTime, true);
    for (const prop of props) for (const [side, odds] of [['over', prop.overOdds], ['under', prop.underOdds]] as const) {
      if (odds == null) continue;
      const extraMarket = prop.historicalAnalysisAvailable === false;
      const fantasy = prop.marketKey === 'player_fantasy_points';
      const binary = ['player_double_double', 'player_triple_double'].includes(prop.marketKey);
      let historicalDetail: string | null = null;
      let matchupDetail: string | null = null;
      let verifiedPlayer: Awaited<ReturnType<typeof resolveNBAEventPlayer>>['player'] = null;
      let identityFailure: string | null = null;
      if (!fantasy && (extraMarket || filter) && (!filter || matchesNBAResearchFilter(filter, prop.marketKey, side))) {
        const identity = await identityFor(event, prop.player);
        identityFailure = identity.status === 'MATCHED' ? null : `PLAYER_IDENTITY_${identity.status}`;
        if (identity.status === 'MATCHED' && identity.player) {
          const player = identity.player;
          verifiedPlayer = player;
          if (!histories.has(player.id)) histories.set(player.id, getNBAPlayerGameLogs(player.id).catch(() => []));
          const logs = await histories.get(player.id)!;
          const opponent = player.team?.displayName === event.homeTeam ? event.awayTeam : event.homeTeam;
          historicalDetail = nbaHistoricalResearch(prop.marketKey, logs, prop.line, side, event.commenceTime);
          matchupDetail = nbaHistoricalResearch(prop.marketKey, logs, prop.line, side, event.commenceTime, opponent);
        } else historicalDetail = 'Historical evaluation unavailable: no unique exact player name and event-team match. No substitute player used.';
      }
      inputs.push({ ...common, candidateId: `provider.${event.id}.${prop.player}.${prop.marketKey}.${prop.line}.${side}.${prop.sportsbookKey}`,
        subject: { kind: 'PLAYER_PROP', gameId: event.id, player: { id: verifiedPlayer?.id ?? null, name: prop.player, team: verifiedPlayer?.team?.displayName ?? null },
          market: { key: prop.marketKey, label: `${prop.marketLabel}${binary ? ' (Yes = Over 0.5; No = Under 0.5)' : ''}`, line: prop.line, side } },
        sportsbook: prop.sportsbookName, americanOdds: odds, quoteStatus: 'CURRENT',
        missing: [...common.missing, ...(identityFailure ? [identityFailure] : []),
          ...(extraMarket ? ['Research-only market: no connected validated prediction model.'] : []),
          ...(fantasy ? ['DFS-only quote. Provider-specific fantasy scoring rules are not connected; no fantasy score formula assumed.'] : [])],
        researchEvidence: [{ id: `quote.${event.id}.${prop.sportsbookKey}.${prop.player}.${prop.marketKey}.${side}`, category: 'VERIFIED_QUOTE',
          source: 'THE_ODDS_API', detail: `Player quote for ${event.awayTeam} @ ${event.homeTeam}; provider event ${event.id}; tipoff ${event.commenceTime}; quote updated ${prop.lastUpdate}. Team membership not inferred.`,
          observedAt: prop.lastUpdate, stance: 'CONTEXT' }, ...(historicalDetail ? [{
            id: `history.${event.id}.${prop.player}.${prop.marketKey}.${side}`, category: 'DESCRIPTIVE_HISTORY', source: 'ESPN',
            detail: historicalDetail, observedAt: new Date().toISOString(), stance: 'CONTEXT' as const,
          }] : [])] });
      if (matchupDetail) inputs[inputs.length - 1].researchEvidence = [...(inputs[inputs.length - 1].researchEvidence ?? []), {
        id: `matchup.${event.id}.${prop.player}.${prop.marketKey}.${side}`, category: 'OPPONENT_HISTORY', source: 'ESPN',
        detail: matchupDetail, observedAt: new Date().toISOString(), stance: 'CONTEXT',
      }];
    }
  }
  return inputs;
}