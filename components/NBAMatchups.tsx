'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { AppSidebar } from './AppSidebar';
import { NBAUpcomingSlate } from './NBAUpcomingSlate';
import { isValidSlateDate, todaySlateDate } from '../lib/dateModel';

const NBA_GAME_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isNBAMatchupRequest(sport: string | null, gameId: string | null) {
  return sport?.toLowerCase() === 'nba' || Boolean(gameId?.startsWith('nba-'));
}

export function NBAMatchups() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedDate = searchParams.get('date');
  const date = isValidSlateDate(requestedDate) ? requestedDate : todaySlateDate();
  const requestedGameId = searchParams.get('game');
  const initialGameId = requestedGameId && NBA_GAME_ID.test(requestedGameId) ? requestedGameId : '';
  const [selectedGameIds, setSelectedGameIds] = useState<string[]>(() => initialGameId ? [initialGameId] : []);

  return <div className="flex h-screen overflow-hidden bg-[#060d18] text-white">
    <AppSidebar currentPath="/matchups" />
    <main className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-8">
      <div className="mx-auto max-w-4xl space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <Link href="/dashboard" className="text-sm text-slate-400 hover:text-emerald-300">← Dashboard</Link>
            <h1 className="mt-3 text-2xl font-bold">NBA matchups</h1>
            <p className="mt-1 text-sm text-slate-400">Official scoreboard events and statuses. No mock games are substituted.</p>
          </div>
          <label className="grid gap-1 text-xs text-slate-400">Game date (Eastern Time)
            <input type="date" value={date} onChange={event => {
              const nextDate = event.target.value;
              if (!isValidSlateDate(nextDate)) return;
              setSelectedGameIds([]);
              router.replace(`/matchups?${new URLSearchParams({ sport: 'nba', date: nextDate }).toString()}`,
                { scroll: false });
            }} className="min-h-9 rounded-md border border-white/10 bg-[#0b1522] px-2 text-white" />
          </label>
        </div>
        <NBAUpcomingSlate date={date} selectedGameIds={selectedGameIds}
          onSelectionChange={setSelectedGameIds} actionLabel="Open selected game in DeepSide AI"
          onResearchGame={game => router.push(`/ai?${new URLSearchParams({
            sport: 'nba', date, gameId: game.id,
          }).toString()}`)} />
        <p className="text-xs leading-relaxed text-slate-500">
          Opening DeepSide AI does not submit research or make a paid request. Live research covers eligible games on this date;
          the protected single-game acquisition selector receives the exact selected event.
        </p>
        <Link href={`/ai?${new URLSearchParams({ sport: 'nba', date }).toString()}`}
          className="inline-flex min-h-9 items-center rounded-md border border-emerald-400/30 px-3 text-sm font-semibold text-emerald-300">
          Open full-slate NBA research
        </Link>
      </div>
    </main>
  </div>;
}
