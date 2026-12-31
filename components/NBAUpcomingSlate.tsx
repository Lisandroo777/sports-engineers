'use client';

import { useEffect, useState } from 'react';
import type { NBAGame } from '../lib/nba/types';
import type { NBAScheduleStatus } from '../lib/nba/schedule';

function tipoffLabel(value: string) {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' }).format(date)
    : 'Time unavailable';
}

export function getNBAUpcomingGameStatus(game: NBAGame, status: NBAScheduleStatus | undefined, now: number) {
  const start = Date.parse(game.gameTime);
  const validStart = Number.isFinite(start);
  const eligible = status === 'SCHEDULED' && !game.completed && validStart && start > now;
  const label = status === 'UNKNOWN' || status === undefined ? 'Status unverified'
    : game.completed ? 'Completed'
      : !validStart ? 'Start time unavailable'
        : start <= now ? 'Started' : status === 'SCHEDULED' ? 'Scheduled' : 'Canceled or postponed';
  return { eligible, label };
}

export function getPreferredNBAUpcomingGame(games: NBAGame[], statuses: Record<string, NBAScheduleStatus>, now: number) {
  const eligible = games.filter(game => getNBAUpcomingGameStatus(game, statuses[game.id], now).eligible);
  return eligible.find(game => game.awayTeam.abbreviation === 'MIA' && game.homeTeam.abbreviation === 'MEM')
    ?? eligible.toSorted((a, b) => Date.parse(a.gameTime) - Date.parse(b.gameTime))[0];
}

export function NBAUpcomingSlate({ date, selectedGameIds, onSelectionChange, onResearchGame, disabled = false }: {
  date: string; selectedGameIds?: string[]; onSelectionChange: (ids: string[]) => void; disabled?: boolean;
  onResearchGame?: (game: NBAGame) => void;
}) {
  const [now, setNow] = useState<number | null>(null);
  const [snapshot, setSnapshot] = useState<{ date: string; games: NBAGame[];
    statuses: Record<string, NBAScheduleStatus>; unavailable: boolean } | null>(null);
  const loading = snapshot?.date !== date || now === null;
  const unavailable = !loading && snapshot?.unavailable === true;
  const games = !loading && !unavailable ? snapshot?.games ?? [] : [];
  const statuses = !loading && !unavailable ? snapshot?.statuses ?? {} : {};
  const eligible = now === null ? [] : games.filter(game => getNBAUpcomingGameStatus(game, statuses[game.id], now).eligible);
  const availableIds = eligible.map(game => game.id);
  const selectedIds = new Set(selectedGameIds ?? availableIds);
  const selectedEligibleCount = availableIds.filter(id => selectedIds.has(id)).length;
  const preferred = now === null ? undefined : getPreferredNBAUpcomingGame(games, statuses, now);

  useEffect(() => {
    const updateTime = () => setNow(Date.now());
    updateTime();
    const timer = window.setInterval(updateTime, 30_000);
    const controller = new AbortController();
    fetch(`/api/nba/schedule?date=${encodeURIComponent(date)}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('schedule unavailable');
        return response.json() as Promise<{ data?: NBAGame[]; statuses?: Record<string, NBAScheduleStatus> }>;
      })
      .then(payload => {
        if (controller.signal.aborted) return;
        setSnapshot({ date, games: payload.data ?? [], statuses: payload.statuses ?? {}, unavailable: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSnapshot({ date, games: [], statuses: {}, unavailable: true });
      });
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [date]);

  return <section aria-label={`NBA pregame schedule for ${date}`} className="min-w-0 border-y border-white/10 py-3">
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-xs font-semibold text-slate-200">Pregame slate</h3>
      <span className="text-[11px] text-slate-500">{loading ? 'Loading schedule' : unavailable ? 'Schedule unavailable' : `${games.length} scheduled`}</span>
    </div>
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
        const { eligible: isEligible, label: statusLabel } = getNBAUpcomingGameStatus(game, statuses[game.id], now);
        return <li key={game.id} className="flex min-w-0 items-center justify-between gap-3 py-2 text-xs">
        <label className="flex min-w-0 items-center gap-2 text-slate-200">
          <input type="checkbox" aria-label={`Select ${game.awayTeam.displayName} at ${game.homeTeam.displayName}`}
            disabled={disabled || !isEligible} checked={isEligible && selectedIds.has(game.id)}
            onChange={event => onSelectionChange(event.target.checked
              ? [...selectedIds, game.id] : [...selectedIds].filter(id => id !== game.id))} />
          <span className="min-w-0 truncate">{game.awayTeam.displayName} at {game.homeTeam.displayName}</span>
        </label>
        <span className="shrink-0 text-right text-slate-400"><time dateTime={game.gameTime}>{tipoffLabel(game.gameTime)} ET</time> · {statusLabel}</span>
      </li>;
      })}
    </ul>}
    {onResearchGame && <div className="mt-3 space-y-1">
      <button type="button" disabled={disabled || loading || selectedIds.size !== 1 || selectedEligibleCount !== 1}
        onClick={() => {
          const game = eligible.find(candidate => selectedIds.has(candidate.id));
          if (game && selectedIds.size === 1 && getNBAUpcomingGameStatus(game, statuses[game.id], Date.now()).eligible) onResearchGame(game);
        }}
        className="min-h-9 rounded-md border border-cyan-400/30 px-3 text-xs font-semibold text-cyan-200 disabled:opacity-40">
        Research one selected game
      </button>
      <p className="text-[11px] text-slate-400">Select exactly one verified unstarted game. Paid quotes require exact passkey approval. No automatic quote refresh.</p>
      {preferred && <button type="button" disabled={disabled}
        onClick={() => {
          if (getNBAUpcomingGameStatus(preferred, statuses[preferred.id], Date.now()).eligible) onSelectionChange([preferred.id]);
        }} className="min-h-9 text-xs font-semibold text-cyan-300">
        Select {preferred.awayTeam.displayName} at {preferred.homeTeam.displayName} only
      </button>}
    </div>}
  </section>;
}
