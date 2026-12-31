'use client';

import { useState } from 'react';
import type { PlayerAvailability } from '../lib/nba/prediction/playerAvailability';

export type AvailabilityScan = {
  schema: 'deepside-current-public-availability/1'; evaluatedAt: string; reportSource: { url: string; recordId: string; fetchedAt: string };
  safety: { paidRequests: number; picksGenerated: number };
  games: Array<{ game: { id: string; homeTeam: { displayName: string }; awayTeam: { displayName: string } };
    players: Array<{ playerId: number; name: string; team: string; availability: PlayerAvailability;
      recentParticipationDate: string | null; marketCoverage: Array<{ market: string; sampleSize: number; researchEligible: boolean }> }> }>;
};

export default function NBAAvailabilityReview({ scan }: { scan: AvailabilityScan }) {
  const [gameId, setGameId] = useState(scan.games[0]?.game.id ?? '');
  const [eligibleOnly, setEligibleOnly] = useState(false);
  const game = scan.games.find(item => item.game.id === gameId);
  const players = (game?.players ?? []).filter(player => !eligibleOnly || player.marketCoverage.some(market => market.researchEligible));
  return <section className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6" aria-label="Availability evidence review">
    <h1 className="text-2xl font-semibold">NBA Availability Evidence</h1>
    <p className="text-sm text-amber-300">Captured readiness assessment · {scan.evaluatedAt} · Not current picks</p>
    <p className="text-sm">Not listed is not confirmed available. Eight current-phase usable games remain required for modeled research.</p>
    <div className="flex flex-wrap gap-4 border-y border-white/15 py-3">
      <label className="grid gap-1 text-sm">Game<select className="max-w-full bg-black p-2" aria-label="Availability game" value={gameId} onChange={event => setGameId(event.target.value)}>
        {scan.games.map(item => <option key={item.game.id} value={item.game.id}>{item.game.awayTeam.displayName} at {item.game.homeTeam.displayName}</option>)}
      </select></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={eligibleOnly} onChange={event => setEligibleOnly(event.target.checked)} />Research-eligible only</label>
    </div>
    <p role="status">{players.length} players · {scan.safety.paidRequests} paid requests · {scan.safety.picksGenerated} picks</p>
    <div className="space-y-0 divide-y divide-white/15">
      {players.map(player => <article key={player.playerId} data-availability-player className="grid min-w-0 gap-2 py-4 md:grid-cols-[1fr_2fr]">
        <div><h2 className="font-semibold">{player.name}</h2><p className="text-xs text-gray-400">{player.team} · ESPN {player.playerId}</p></div>
        <div className="min-w-0 space-y-1 text-sm">
          <p className="break-words">{player.availability.state.replaceAll('_', ' ')}</p>
          <p>Team submission: {player.availability.teamSubmission} · Participation {player.availability.participationConfirmed ? 'confirmed' : 'unconfirmed'}</p>
          <p>Research P/R/A: {player.marketCoverage.map(market => `${market.researchEligible ? 'Eligible' : 'Excluded'} (${market.sampleSize} games)`).join(' / ')}</p>
          <p>Availability uncertainty allowance: {(player.availability.uncertaintyPenalty * 100).toFixed(0)}% of estimated minutes, not an injury probability.</p>
          <p>Recent participation: {player.recentParticipationDate ?? 'Unverified'}</p>
          <details><summary className="cursor-pointer py-1">Sources and reasons</summary>
            <ul className="break-words text-xs">{player.availability.reasons.map(reason => <li key={reason}>{reason.replaceAll('_', ' ')}</li>)}</ul>
            {player.availability.sources.map((source, index) => <p className="break-words text-xs" key={`${source.recordId}-${index}`}><a className="underline" href={source.url} target="_blank" rel="noreferrer">{source.provider} source</a> · {source.fetchedAt} · SHA-256 {source.recordId}</p>)}
          </details>
        </div>
      </article>)}
    </div>
  </section>;
}