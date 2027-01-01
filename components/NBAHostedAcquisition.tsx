"use client";

import { useEffect, useState } from "react";
import { acknowledgeFailedHostedAcquisition, authorizeAndQueueHostedNBAPricing, NBA_HOSTED_REVIEW_WINDOW_MS,
  prepareHostedNBAPricing, refreshHostedNBAPricingForReview } from "../lib/nba/hostedAcquisitionClient";
import type { NBAGame } from "../lib/nba/types";
import { evaluateNBAUpcomingGame, type NBAOfficialGameStatus } from "../lib/nba/upcomingGameEligibility";

const pendingKey = "deepside2.nba.hosted-acquisition";
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Plan = Awaited<ReturnType<typeof prepareHostedNBAPricing>>;
type ScheduleSnapshot = { date: string; fetchedAt: number; games: NBAGame[]; statuses: Record<string, NBAOfficialGameStatus> };

export function resolveNBAHostedGameSelection(eligibleGameIds: readonly string[], requestedGameId: string,
  explicitlyRequested = Boolean(requestedGameId)) {
  if (!explicitlyRequested) return eligibleGameIds[0] ?? "";
  if (!requestedGameId) return "";
  return eligibleGameIds.includes(requestedGameId) ? requestedGameId : "";
}

export function NBAHostedAcquisition({ date, initialGameId = "", hasExplicitGameSelection = Boolean(initialGameId) }: {
  date: string; initialGameId?: string; hasExplicitGameSelection?: boolean;
}) {
  const [selectionOverride, setSelectionOverride] = useState<{
    date: string; initialGameId: string; explicit: boolean; gameId: string;
  } | null>(null);
  const gameId = selectionOverride?.date === date && selectionOverride.initialGameId === initialGameId
    && selectionOverride.explicit === hasExplicitGameSelection
    ? selectionOverride.gameId : initialGameId;
  const [plan, setPlan] = useState<Plan | null>(null);
  const [reviewExpiresAt, setReviewExpiresAt] = useState<number | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [resultSession, setResultSession] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [detail, setDetail] = useState("");
  const [error, setError] = useState("");
  const [acknowledgement, setAcknowledgement] = useState<{ date: string; sessionId: string | null; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [storageReady, setStorageReady] = useState(false);
  const [schedule, setSchedule] = useState<ScheduleSnapshot | null>(null);
  const [scheduleFailure, setScheduleFailure] = useState<{ date: string; message: string } | null>(null);
  const [scheduleRetry, setScheduleRetry] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  const currentSchedule = schedule?.date === date ? schedule : null;
  const currentFailure = scheduleFailure?.date === date ? scheduleFailure : null;
  const scheduleLoading = !currentSchedule && !currentFailure;
  const scheduleStale = Boolean(currentSchedule && currentTime > 0 && currentTime - currentSchedule.fetchedAt > 90_000);
  const eligibleGames = currentSchedule?.games.filter(game =>
    evaluateNBAUpcomingGame(game, currentSchedule.statuses[game.id], date).eligible) ?? [];
  const selectedGameId = resolveNBAHostedGameSelection(eligibleGames.map(game => game.id), gameId, hasExplicitGameSelection);
  const scheduleUsable = Boolean(currentSchedule && !scheduleStale && !currentFailure);

  useEffect(() => {
    const updateTime = () => setCurrentTime(Date.now());
    updateTime();
    const timer = window.setInterval(updateTime, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const response = await fetch(`/api/nba/schedule?date=${encodeURIComponent(date)}`, {
          cache: "no-store", credentials: "same-origin", signal: controller.signal,
        });
        if (!response.ok) throw new Error("SCHEDULE_UNAVAILABLE");
        const value: unknown = await response.json();
        if (!value || typeof value !== "object" || !("date" in value) || value.date !== date
          || !("fetchedAt" in value) || typeof value.fetchedAt !== "string" || !Number.isFinite(Date.parse(value.fetchedAt))
          || !("data" in value) || !Array.isArray(value.data) || !("statuses" in value)
          || !value.statuses || typeof value.statuses !== "object" || Array.isArray(value.statuses)) {
          throw new Error("SCHEDULE_RESPONSE_INVALID");
        }
        const games = value.data as NBAGame[];
        const statuses = value.statuses as Record<string, NBAOfficialGameStatus>;
        if (games.some(game => !game || typeof game.id !== "string" || typeof game.gameTime !== "string"
          || !game.homeTeam || !game.awayTeam || typeof game.completed !== "boolean")
          || Object.values(statuses).some(status => !["SCHEDULED", "IN_PROGRESS", "NOT_SCHEDULED", "UNKNOWN"].includes(status as string))) {
          throw new Error("SCHEDULE_RESPONSE_INVALID");
        }
        if (controller.signal.aborted) return;
        setSchedule({ date, fetchedAt: Date.parse(value.fetchedAt), games, statuses });
        setScheduleFailure(null);
      } catch {
        if (!controller.signal.aborted) setScheduleFailure({ date,
          message: "The current NBA schedule could not be refreshed. Retry before preparing a request." });
      }
      if (!controller.signal.aborted) timer = setTimeout(refresh, 30_000);
    };
    void refresh();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [date, scheduleRetry]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(pendingKey);
      if (saved && !uuid.test(saved)) throw new Error("Saved acquisition tracking is invalid. Check its status before requesting more prices.");
      // Browser storage is only available after hydration.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPending(saved);
      setStorageReady(true);
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Browser storage is unavailable. Paid requests cannot be safely tracked."); }
  }, []);

  useEffect(() => {
    if (!pending) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/nba/research/hosted-acquisition?executionId=${encodeURIComponent(pending)}`,
          { credentials: "same-origin", cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Acquisition status is unavailable. Do not retry until its outcome is known.");
        const result: unknown = await response.json();
        if (!result || typeof result !== "object" || !("executionId" in result) || result.executionId !== pending
          || !("status" in result) || typeof result.status !== "string"
          || !["QUEUED", "RUNNING", "INTERRUPTED", "COMPLETED", "FAILED"].includes(result.status)) {
          throw new Error("Acquisition status could not be verified. Do not retry until its outcome is known.");
        }
        const sessionId = "researchSessionId" in result ? result.researchSessionId : null;
        if (sessionId !== null && (typeof sessionId !== "string" || !uuid.test(sessionId))
          || result.status === "COMPLETED" && sessionId !== pending) {
          throw new Error("Completed research could not be verified. Do not request another sportsbook acquisition.");
        }
        setStatus(result.status);
        setResultSession(typeof sessionId === "string" ? sessionId : null);
        setDetail("error" in result && typeof result.error === "string" && /^[A-Z0-9_:]{1,100}$/.test(result.error)
          ? result.error : "");
        setError("");
        if (result.status !== "COMPLETED" && result.status !== "FAILED") timer = setTimeout(poll, 5000);
      } catch (issue) {
        if (!controller.signal.aborted) {
          setError(issue instanceof Error ? issue.message : "Acquisition status is unavailable.");
          timer = setTimeout(poll, 15_000);
        }
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [pending]);

  async function prepare() {
    if (!selectedGameId || busy || pending || !storageReady) return;
    if (!scheduleUsable || !eligibleGames.some(game => game.id === selectedGameId)) {
      setError("The schedule is stale or this game is no longer officially scheduled. Refresh before preparing.");
      return;
    }
    setBusy(true); setError(""); setPlan(null); setReviewExpiresAt(null);
    try {
      setPlan(await prepareHostedNBAPricing(date, selectedGameId, crypto.randomUUID(), fetch));
      setReviewExpiresAt(Date.now() + NBA_HOSTED_REVIEW_WINDOW_MS);
    }
    catch (issue) { setError(issue instanceof Error ? issue.message : "Game preparation failed."); }
    finally { setBusy(false); }
  }

  async function approve() {
    if (!plan || reviewExpiresAt === null || busy || pending || !storageReady) return;
    if (plan.date !== date || !scheduleUsable
      || !eligibleGames.some(game => game.id === plan.games[0].gameId)) {
      setPlan(null); setError("The research selection changed. Prepare the request again.");
      return;
    }
    setBusy(true); setError("");
    try {
      const refreshed = await refreshHostedNBAPricingForReview(plan, reviewExpiresAt);
      setPlan(refreshed.plan);
      if (refreshed.changed) {
        setError("The request changed. Review the updated scope and approve again. No quote request was made.");
        return;
      }
      await authorizeAndQueueHostedNBAPricing(refreshed.plan, executionId => {
        try { localStorage.setItem(pendingKey, executionId); }
        catch { throw new Error("Browser storage is unavailable. No quote request was made."); }
        setPending(executionId);
      }, () => {
        localStorage.removeItem(pendingKey);
        setPending(null);
      });
      setPlan(null);
    } catch (issue) { setError(issue instanceof Error ? issue.message : "Authorization or queueing failed."); }
    finally { setBusy(false); }
  }

  function clearCompleted() {
    try {
      localStorage.removeItem(pendingKey);
      setPending(null); setResultSession(null); setStatus(""); setDetail(""); setPlan(null); setError("");
    } catch { setError("Saved tracking could not be cleared."); }
  }

  async function acknowledgeFailed() {
    if (!pending || status !== "FAILED" || detail !== "V1_SLATE_WORKER_INCOMPLETE" || busy) return;
    setBusy(true); setError("");
    try {
      const verified = await acknowledgeFailedHostedAcquisition(pending);
      if (localStorage.getItem(pendingKey) !== pending) throw new Error("Saved tracking changed. Review it before continuing.");
      const acknowledgementKey = `${pendingKey}.ack.${pending}`;
      const record = JSON.stringify({ executionId: pending, date: verified.date,
        gameId: verified.gameId, runId: verified.runId, researchSessionId: verified.researchSessionId,
        failureCode: detail });
      const previous = localStorage.getItem(acknowledgementKey);
      if (previous !== null && previous !== record) throw new Error("Saved acknowledgement conflicts with this acquisition.");
      localStorage.setItem(acknowledgementKey, record);
      if (localStorage.getItem(acknowledgementKey) !== record || localStorage.getItem(pendingKey) !== pending) {
        throw new Error("Saved tracking could not be verified. Review it before continuing.");
      }
      localStorage.removeItem(pendingKey);
      if (localStorage.getItem(pendingKey) !== null) throw new Error("Saved tracking could not be cleared.");
      setPending(null); setResultSession(null); setStatus(""); setDetail(""); setPlan(null);
      setAcknowledgement({ date: verified.date, sessionId: verified.researchSessionId,
        message: verified.researchSessionId
          ? `Historical research ${verified.researchSessionId} was verified. This clears only this browser's selector lock; the failed job and settlement history remain unchanged.`
          : `The settled receipt and accounting were verified. This clears only this browser's selector lock; the failed job and settlement history remain unchanged.` });
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : "The failure could not be safely acknowledged. Tracking remains in place.");
    } finally { setBusy(false); }
  }

  return <div className="w-full space-y-2 border-t border-white/10 pt-3">
    <p className="font-semibold text-slate-200">Request verified prices for one researched game</p>
    <p className="text-slate-400">Preparation is free. A separate exact-scope passkey approval is required before any paid request.</p>
    {pending && <div role="status">
      <p>Acquisition {pending}: {status || "checking status"}.</p>
      {status === "COMPLETED" && <><p>Verified receipts will be applied to saved research when available.</p>
        {resultSession && <a className="inline-block min-h-9 py-2 font-semibold text-emerald-300 underline"
          href={`/ai?${new URLSearchParams({ sport: "nba", date, researchSessionId: resultSession })}`}>
          Open completed NBA research
        </a>}
        <button type="button" onClick={clearCompleted} className="min-h-9 font-semibold text-sky-300">Track another game</button></>}
      {status === "FAILED" && <p>Acquisition did not complete{detail ? ` (${detail})` : ""}. Inspect its status before approving another request.</p>}
      {status === "FAILED" && detail === "V1_SLATE_WORKER_INCOMPLETE" && <>
        <p>The settled receipt and accounting must be verified before acknowledgement. Failure history is retained.</p>
        <button type="button" disabled={busy} onClick={() => void acknowledgeFailed()}
          className="min-h-9 font-semibold text-sky-300 disabled:opacity-50">
          {busy ? "Verifying settlement…" : "Verify settlement and unlock selector"}
        </button>
      </>}
    </div>}
      <label className="block text-slate-400">Game
        <select aria-label="Hosted NBA game" value={selectedGameId} onChange={event => {
          setSelectionOverride({ date, initialGameId, explicit: hasExplicitGameSelection, gameId: event.target.value });
          setPlan(null);
        }}
          disabled={busy || scheduleLoading || !eligibleGames.length || scheduleStale}
          className="ml-2 min-h-9 rounded-md border border-white/10 bg-[#050b18] px-2 text-white">
          <option value="">Select a game</option>
          {eligibleGames.map(game => <option key={game.id} value={game.id}>
            {game.awayTeam.displayName} at {game.homeTeam.displayName} · {new Intl.DateTimeFormat("en-US",
              { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(game.gameTime))} ET
          </option>)}
        </select>
      </label>
      {scheduleLoading && <p role="status" className="text-xs text-slate-400">Loading today’s verified NBA schedule…</p>}
      {currentFailure && <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-rose-300">
        <span>{currentFailure.message}</span>
        <button type="button" disabled={busy} onClick={() => setScheduleRetry(value => value + 1)}
          className="min-h-8 font-semibold underline">Retry schedule</button>
      </div>}
      {currentSchedule && scheduleStale && <div role="alert" className="flex flex-wrap items-center gap-3 text-xs text-amber-200">
        <span>Schedule snapshot is stale; refresh before preparing.</span>
        <button type="button" disabled={busy} onClick={() => setScheduleRetry(value => value + 1)}
          className="min-h-8 font-semibold underline">Refresh schedule</button>
      </div>}
      {currentSchedule && !eligibleGames.length && !scheduleStale && !currentFailure && <p role="status" className="text-xs text-slate-400">
        {currentSchedule.games.length ? "No games are officially scheduled and unstarted for this date." : "No NBA games are listed for this date."}
      </p>}
      {currentSchedule && hasExplicitGameSelection && !eligibleGames.some(game => game.id === gameId)
        && !scheduleStale && !currentFailure
        && <p role="alert" className="text-xs text-amber-200">
          The requested game is not an eligible scheduled event on this date. No replacement game was selected.
        </p>}
      {currentSchedule && eligibleGames.length > 0 && <p role="status" className="text-xs text-slate-500">
        {eligibleGames.length} eligible game{eligibleGames.length === 1 ? "" : "s"} · schedule checked {new Date(currentSchedule.fetchedAt).toLocaleTimeString()}
        {currentFailure ? " · refresh failed; preparing is paused" : ""}
      </p>}
      <button type="button" disabled={!selectedGameId || busy || pending !== null || !storageReady || !scheduleUsable} onClick={() => void prepare()}
        className="min-h-9 font-semibold text-sky-300 disabled:opacity-50">{busy ? "Working…" : "Prepare free request"}</button>
      {pending && <p className="text-xs text-amber-200">Resolve the tracked acquisition before preparing another request. The schedule remains available above.</p>}
      {plan && <div>
        <p>Game: {eligibleGames.find(game => game.id === plan.games[0].gameId)?.awayTeam.displayName} at {eligibleGames.find(game => game.id === plan.games[0].gameId)?.homeTeam.displayName} ({plan.date}).</p>
        <p>Markets: {plan.games[0].refreshMarkets.join(", ")}.</p>
        <p>Regions: {plan.regions.join(", ")}.</p>
        <p>Estimated {plan.estimatedCredits} credits / {plan.estimatedRequests} request(s). Actual provider charges may differ. Review expires {reviewExpiresAt === null ? "unavailable" : new Date(reviewExpiresAt).toLocaleString()}.</p>
        {plan.estimatedCredits > 0 && <button type="button" disabled={busy} onClick={() => void approve()}
          className="min-h-9 font-semibold text-amber-100 disabled:opacity-50">Review exact request and approve with passkey</button>}
        {plan.estimatedCredits === 0 && <p>No new quote request is required for this plan.</p>}
      </div>}
    {acknowledgement && <p role="status" className="text-emerald-300">{acknowledgement.message}{" "}
      {acknowledgement.sessionId && <a className="underline" href={`/ai?${new URLSearchParams({ sport: "nba", date: acknowledgement.date,
        researchSessionId: acknowledgement.sessionId })}`}>Open historical research</a>}
    </p>}
    {error && <p role="alert" className="text-rose-300">{error}</p>}
  </div>;
}
