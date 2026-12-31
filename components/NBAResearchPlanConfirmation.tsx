'use client';

import { NBA_RESEARCH_MARKETS } from '../lib/nba/researchMarkets';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP, nbaResearchPlanBlockMessage, type NBAResearchPlan } from '../lib/nba/fullSlateScope';

const unmatchedReasons: Record<NonNullable<NBAResearchPlan['unmatched'][number]['reason']>, string> = {
  AMBIGUOUS_SCHEDULE: 'Schedule identity is ambiguous.',
  START_TIME_OR_DATE_MISMATCH: 'The event list has a matchup with a different date or start time.',
  AMBIGUOUS_OR_INVALID_EVENT_IDENTITY: 'The event identity is ambiguous or invalid.',
  TEAM_OR_MATCHUP_MISMATCH: 'The event list has a related team but no matching matchup.',
  NO_TEAM_MATCH_IN_EVENT_LIST: 'Neither team appears in the event list.',
};

export function NBAResearchPlanConfirmation({ plan, onConfirm, onCached, onCancel }: {
  plan: NBAResearchPlan;
  onConfirm: () => void;
  onCached: () => void;
  onCancel: () => void;
}) {
  const exceedsPlanCap = plan.estimatedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP
    || plan.maxCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP;
  const canConfirm = plan.complete && plan.estimatedCredits > 0 && !exceedsPlanCap;
  const blockMessage = nbaResearchPlanBlockMessage(plan);
  const marketLabels = plan.markets.map(id => NBA_RESEARCH_MARKETS.find(market => market.id === id)?.label ?? id);
  return <div role="dialog" aria-label="NBA research cost and approval" className="rounded-lg border border-amber-300/30 bg-amber-400/[0.06] p-3">
    <p className="text-sm font-semibold text-amber-100">NBA research plan · {plan.matchedGames} game{plan.matchedGames === 1 ? '' : 's'} · {plan.date}</p>
    <p className="mt-1 text-xs text-slate-300">Markets: {marketLabels.join(', ')} · {plan.estimatedCredits} estimated credits · {plan.estimatedRequests} request{plan.estimatedRequests === 1 ? '' : 's'} · maximum {plan.maxCredits} credits. No paid quote request is made until you approve.</p>
    {exceedsPlanCap && plan.blockReason !== 'PLAN_CAP'
      && <p role="status" className="mt-2 border-l-2 border-rose-300 px-2 py-1 text-xs text-rose-100">
        This plan exceeds the {NBA_FULL_SLATE_BATCH_CREDIT_CAP}-credit per-plan cap. Paid approval is unavailable; no quote request was made.
      </p>}
    {plan.estimateCoversRequestedScope === false && <p className="mt-1 text-xs text-amber-100">This estimate covers matched games only; the full requested scope cost is unknown.</p>}
    {plan.budget && <p className="mt-1 text-[11px] text-slate-400">Daily allowance remaining: {plan.budget.dailyAvailable} of {plan.budget.dailyCredits} credits
      {plan.budget.providerRemaining != null ? ` · provider balance ${plan.budget.providerRemaining.toLocaleString()} (reserve ${plan.budget.minProviderRemaining.toLocaleString()})` : ''}</p>}
    {blockMessage && <p role="status" className="mt-2 border-l-2 border-amber-300 px-2 py-1 text-xs text-amber-100">{blockMessage}</p>}
    {!!plan.unmatched.length && <details className="mt-2 text-xs text-slate-300">
      <summary className="cursor-pointer">Games without a unique sportsbook event · {plan.unmatched.length}</summary>
      {plan.eventSource === 'RETAINED_EVENTS' && <p>The retained event list was used because the ordinary event list was unavailable; it may be incomplete or outdated.</p>}
      <ul className="mt-1 list-disc pl-4">{plan.unmatched.map(game => <li key={game.gameId}>{game.matchup}{game.reason ? ` · ${unmatchedReasons[game.reason]}` : ''}</li>)}</ul>
    </details>}
    {!!plan.unverifiedGames?.length && <details className="mt-2 text-xs text-slate-300">
      <summary className="cursor-pointer">Games with unverified status or start time · {plan.unverifiedGames.length}</summary>
      <ul className="mt-1 list-disc pl-4">{plan.unverifiedGames.map(game => <li key={game.gameId}>{game.matchup}</li>)}</ul>
    </details>}
    <details className="mt-2 text-xs text-slate-400">
      <summary className="cursor-pointer">Market coverage details</summary>
      <ul className="mt-1 grid max-h-32 gap-x-4 overflow-y-auto sm:grid-cols-2">
        {plan.games.map(game => <li key={game.gameId} className="truncate">{game.matchup} · {game.estimatedCredits} credits · {game.refreshMarkets.length ? game.refreshMarkets.join(', ') : 'cached'}</li>)}
      </ul>
    </details>
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" disabled={!canConfirm} onClick={onConfirm}
        className="min-h-9 rounded-md bg-amber-300 px-3 text-xs font-bold text-slate-950 disabled:cursor-not-allowed disabled:opacity-40">
        {canConfirm ? `Approve ${plan.estimatedCredits} credits & research` : 'Paid refresh unavailable'}
      </button>
      <button type="button" onClick={onCached} className="min-h-9 rounded-md border border-white/15 px-3 text-xs font-semibold text-slate-200 hover:bg-white/5">Research cached quotes only</button>
      <button type="button" onClick={onCancel} className="min-h-9 rounded-md px-3 text-xs text-slate-400 hover:text-white">Cancel</button>
    </div>
  </div>;
}
