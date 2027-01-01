'use client';

import { useEffect, useState } from 'react';
import type { NBAGame } from '../lib/nba/types';
import { eligibleNBAUpcomingGames, evaluateNBAUpcomingGame,
  nbaSlateDateForTipoff, type NBAOfficialGameStatus } from '../lib/nba/upcomingGameEligibility';

function tipoffLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(date)
    : 'Time unavailable';
}

export function getNBAUpcomingGameStatus(game: NBAGame, status: NBAOfficialGameStatus, now: number, targetDate?: string) {
  const slateDate = targetDate ?? nbaSlateDateForTipoff(game.gameTime);
  const decision = slateDate ? evaluateNBAUpcomingGame(game, status, slateDate, now)
    : { eligible: false, reason: 'INVALID_START' as const };
  const label = decision.reason === 'STATUS_UNVERIFIED' ? 'Status unverified'
    : decision.reason === 'COMPLETED' ? 'Completed'
      : decision.reason === 'IN_PROGRESS' ? 'In progress'
      : decision.reason === 'INVALID_START' ? 'Start time unavailable'
        : decision.reason === 'STARTED' ? 'Started'
          : decision.reason === 'WRONG_SLATE_DATE' ? 'Different slate date'
            : decision.reason === 'NOT_SCHEDULED' ? 'Canceled or postponed' : 'Scheduled';
  return { eligible: decision.eligible, label };
}

export function getMissingNBASelectedGameIds(games: readonly NBAGame[], selectedGameIds: readonly string[]) {
  const availableIds = new Set(games.map(game => game.id));
  return selectedGameIds.filter(id => !availableIds.has(id));
}

export function getPreferredNBAUpcomingGame(games: NBAGame[], statuses: Record<string, NBAOfficialGameStatus>, now: number,
  targetDate = games[0] ? nbaSlateDateForTipoff(games[0].gameTime) ?? '' : '') {
  return eligibleNBAUpcomingGames(games, statuses, targetDate, now)
    .toSorted((a, b) => Date.parse(a.gameTime) - Date.parse(b.gameTime))[0];
}

export function NBAUpcomingSlate({ date, selectedGameIds, onSelectionChange, onResearchGame,
  actionLabel = 'Continue with selected game', disabled = false }: {
  date: string; selectedGameIds?: string[]; onSelectionChange: (ids: string[]) => void; disabled?: boolean;
  onResearchGame?: (game: NBAGame) => void; actionLabel?: string;
}) {
  const [now, setNow] = useState<number | null>(null);
  const [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<{ date: string; games: NBAGame[];
    statuses: Record<string, NBAOfficialGameStatus>; fetchedAt: number | null; unavailable: boolean } | null>(null);
  const loading = snapshot?.date !== date || now === null;
  const unavailable = !loading && snapshot?.unavailable === true;
  const games = !loading && !unavailable ? snapshot?.games ?? [] : [];
  const statuses = !loading && !unavailable ? snapshot?.statuses ?? {} : {};
  const missingSelectedGameIds = !loading && !unavailable
    ? getMissingNBASelectedGameIds(games, selectedGameIds ?? []) : [];
  const eligible = now === null ? [] : eligibleNBAUpcomingGames(games, statuses, date, now);
  const availableIds = eligible.map(game => game.id);
  const ineligibleSelectedGameIds = selectedGameIds?.filter(id =>
    games.some(game => game.id === id) && !availableIds.includes(id)) ?? [];
  const selectedIds = new Set(selectedGameIds ?? availableIds);
  const selectedEligibleCount = availableIds.filter(id => selectedIds.has(id)).length;
  const preferred = now === null ? undefined : getPreferredNBAUpcomingGame(games, statuses, now, date);

  useEffect(() => {
    const updateTime = () => setNow(Date.now());
    updateTime();
    const timer = window.setInterval(updateTime, 30_000);
    const controller = new AbortController();
    let refreshTimer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/nba/schedule?date=${encodeURIComponent(date)}`, {
          cache: 'no-store', credentials: 'same-origin', signal: controller.signal,
        });
        if (!response.ok) throw new Error('Schedule unavailable');
        const payload: unknown = await response.json();
        if (!payload || typeof payload !== 'object' || !('date' in payload) || payload.date !== date
          || !('data' in payload) || !Array.isArray(payload.data) || !('statuses' in payload)
          || !payload.statuses || typeof payload.statuses !== 'object' || Array.isArray(payload.statuses)) {
          throw new Error('Schedule response incomplete');
        }
        const statuses = payload.statuses as Record<string, NBAOfficialGameStatus>;
        if (!payload.data.every((game: unknown) => game && typeof game === 'object' && 'id' in game
          && typeof game.id === 'string' && 'gameTime' in game && typeof game.gameTime === 'string'
          && 'completed' in game && typeof game.completed === 'boolean' && 'homeTeam' in game && 'awayTeam' in game)
          || new Set(payload.data.map((game: NBAGame) => game.id)).size !== payload.data.length
          || payload.data.some((game: NBAGame) => !(game.id in statuses)
            || !['SCHEDULED', 'IN_PROGRESS', 'NOT_SCHEDULED', 'UNKNOWN'].includes(String(statuses[game.id])))) {
          throw new Error('Schedule response incomplete');
        }
        if (controller.signal.aborted) return;
        setSnapshot({ date, games: payload.data as NBAGame[], statuses,
          fetchedAt: 'fetchedAt' in payload && typeof payload.fetchedAt === 'string' && Number.isFinite(Date.parse(payload.fetchedAt))
            ? Date.parse(payload.fetchedAt) : Date.now(), unavailable: false });
      } catch {
        if (!controller.signal.aborted) setSnapshot({ date, games: [], statuses: {}, fetchedAt: null, unavailable: true });
      }
      if (!controller.signal.aborted) refreshTimer = setTimeout(refresh, 30_000);
    };
    void refresh();
    return () => { controller.abort(); window.clearInterval(timer); clearTimeout(refreshTimer); };
  }, [date, retry]);

  return <section aria-label={`NBA schedule for ${date}`} className="min-w-0 border-y border-white/10 py-3">
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-xs font-semibold text-slate-200">NBA schedule</h3>
      <span className="text-[11px] text-slate-500">{loading ? 'Loading schedule' : unavailable ? 'Schedule unavailable'
        : `${games.length} listed · checked ${snapshot?.fetchedAt ? new Date(snapshot.fetchedAt).toLocaleTimeString() : 'unknown'}`}</span>
    </div>
    {unavailable && <div role="alert" className="mt-2 flex flex-wrap items-center gap-3 text-xs text-rose-300">
      <span>Could not load the current schedule. No game is assumed eligible.</span>
      <button type="button" disabled={disabled} onClick={() => setRetry(value => value + 1)} className="font-semibold underline">Retry schedule</button>
    </div>}
    {missingSelectedGameIds.length > 0 && <p role="alert" className="mt-2 text-xs text-amber-200">
      The requested game is not in the verified NBA schedule for this date. Select a listed matchup instead.
    </p>}
    {ineligibleSelectedGameIds.length > 0 && <p role="status" className="mt-2 text-xs text-amber-200">
      The requested game is listed but is not eligible for new pregame selection.
    </p>}
    {!loading && !unavailable && games.length > 0 && <div className="mt-2 flex items-center justify-between gap-3">
      <span className="text-[11px] text-slate-400">{selectedEligibleCount} of {eligible.length} eligible games selected</span>
      <div className="flex gap-4 text-xs font-semibold text-cyan-300">
        <button type="button" disabled={disabled} onClick={() => onSelectionChange(availableIds)}>Select All</button>
        <button type="button" disabled={disabled} onClick={() => onSelectionChange([])}>Clear All</button>
      </div>
    </div>}
    {!loading && !unavailable && games.length === 0 && <p className="mt-2 text-xs text-slate-400">No NBA games listed for this date.</p>}
    {!loading && !unavailable && games.length > 0 && eligible.length === 0
      && <p className="mt-2 text-xs text-amber-200">No games are verified as scheduled and unstarted. No new pregame research can be selected.</p>}
    {!loading && !unavailable && games.length > 0 && <ul className="mt-2 max-h-48 divide-y divide-white/5 overflow-y-auto">
      {games.map(game => {
        const { eligible: isEligible, label: statusLabel } = getNBAUpcomingGameStatus(game, statuses[game.id], now, date);
        const hasScore = (game.completed || statuses[game.id] === 'IN_PROGRESS')
          && typeof game.awayScore === 'number' && typeof game.homeScore === 'number';
        return <li key={game.id} className="flex min-w-0 items-center justify-between gap-3 py-2 text-xs">
        <label className="flex min-w-0 items-center gap-2 text-slate-200">
          <input type="checkbox" aria-label={`Select ${game.awayTeam.displayName} at ${game.homeTeam.displayName}`}
            disabled={disabled || !isEligible} checked={isEligible && selectedIds.has(game.id)}
            onChange={event => onSelectionChange(event.target.checked
              ? [...selectedIds, game.id] : [...selectedIds].filter(id => id !== game.id))} />
          <span className="min-w-0 truncate">{game.awayTeam.displayName} at {game.homeTeam.displayName}</span>
        </label>
        <span className="shrink-0 text-right text-slate-400">
          {hasScore && <span className="mr-1 font-semibold text-white">{game.awayScore}–{game.homeScore} ·</span>}
          <time dateTime={game.gameTime}>{tipoffLabel(game.gameTime)} ET</time> · {statusLabel}
        </span>
      </li>;
      })}
    </ul>}
    {onResearchGame && <div className="mt-3 space-y-1">
      <button type="button" disabled={disabled || loading || selectedIds.size !== 1 || selectedEligibleCount !== 1}
        onClick={() => {
          const game = eligible.find(candidate => selectedIds.has(candidate.id));
          if (game && selectedIds.size === 1 && getNBAUpcomingGameStatus(game, statuses[game.id], Date.now(), date).eligible) onResearchGame(game);
        }}
        className="min-h-9 rounded-md border border-cyan-400/30 px-3 text-xs font-semibold text-cyan-200 disabled:opacity-40">
        {actionLabel}
      </button>
      <p className="text-[11px] text-slate-400">Select exactly one verified unstarted game. Paid quotes require exact passkey approval. No automatic quote refresh.</p>
      {preferred && <button type="button" disabled={disabled}
        onClick={() => {
          if (getNBAUpcomingGameStatus(preferred, statuses[preferred.id], Date.now(), date).eligible) onSelectionChange([preferred.id]);
        }} className="min-h-9 text-xs font-semibold text-cyan-300">
        Select {preferred.awayTeam.displayName} at {preferred.homeTeam.displayName} only
      </button>}
    </div>}
  </section>;
}
