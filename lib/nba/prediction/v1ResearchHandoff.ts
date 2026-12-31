import { getNBAHistoricalValue } from '../market';
import { createHash } from 'node:crypto';
import { resolveNBAMatchup, type NBAMatchupEvidence, type NBAMatchupReceipt } from '../presentation/matchup';
import { validateNBAProspectiveSnapshot } from '../prospectiveLedger/core';
import type { NBAProspectivePredictionRecord, NBAProspectivePredictionSnapshot } from '../prospectiveLedger/types';
import { forwardHash, type ForwardCaptureInput } from './v1Forward';
import type { V1ForwardStore } from './v1ForwardStore';

export function captureV1FromV2Research(input: {
  snapshot: NBAProspectivePredictionSnapshot;
  forward: ForwardCaptureInput;
  identityEvidence: NBAMatchupEvidence;
  profileReceipt: NBAMatchupReceipt;
  store: Pick<V1ForwardStore, 'check' | 'capture'>;
  archive: { persist: (packet: { snapshot: NBAProspectivePredictionSnapshot; forward: ForwardCaptureInput;
    identityEvidence: NBAMatchupEvidence; profileReceipt: NBAMatchupReceipt }) => string;
    link: (predictionHash: string, evidenceHash: string) => void };
}) {
  const { snapshot, forward, identityEvidence, profileReceipt, store, archive } = input;
  validateNBAProspectiveSnapshot(snapshot);
  const now = Date.now();
  const created = Date.parse(snapshot.createdAt);
  const tipoff = Date.parse(snapshot.tipoff);
  const quote = snapshot.inputs.quote as { quoteUpdatedAt?: unknown; cacheObservedAt?: unknown } | null;
  const availability = snapshot.inputs.availability as { playerId?: unknown; status?: unknown } | null;
  const quoteTime = Date.parse(typeof quote?.quoteUpdatedAt === 'string' ? quote.quoteUpdatedAt : '');
  const observed = Date.parse(typeof quote?.cacheObservedAt === 'string' ? quote.cacheObservedAt : '');
  if (!Number.isFinite(created) || created > now || now >= tipoff - 3600000 || !Number.isFinite(quoteTime)
    || !Number.isFinite(observed) || quoteTime > observed || observed > created || now - quoteTime > 300000
    || Date.parse(forward.input.quoteTimestamp ?? '') !== quoteTime || forward.input.injury !== 'REPORTED_AVAILABLE'
    || availability?.playerId !== snapshot.playerId || availability.status !== forward.input.injury) {
    throw new Error('V1_HANDOFF_PREGAME_EVIDENCE_INCOMPLETE');
  }
  const matchup = resolveNBAMatchup(identityEvidence);
  if (matchup.status !== 'VERIFIED' || identityEvidence.kind !== 'PLAYER_PROP'
    || identityEvidence.playerId !== snapshot.playerId || matchup.espnGameId !== snapshot.gameId
    || matchup.providerEventId !== snapshot.eventId || matchup.playerTeamId !== forward.input.teamId
    || matchup.scheduledTipoffUTC == null || Date.parse(matchup.scheduledTipoffUTC) !== tipoff
    || matchup.home?.name !== snapshot.homeTeam || matchup.away?.name !== snapshot.awayTeam
    || snapshot.team !== (matchup.playerTeamId === matchup.home?.id ? matchup.home?.name : matchup.away?.name)
    || snapshot.opponent !== (matchup.playerTeamId === matchup.home?.id ? matchup.away?.name : matchup.home?.name)
    || identityEvidence.schedules.some(row => Date.parse(row.receipt.observedAt) > created)
    || identityEvidence.playerTeamFacts?.some(row => Date.parse(row.knownAt) > created)) {
    throw new Error('V1_HANDOFF_IDENTITY_UNVERIFIED');
  }
  try {
    const url = new URL(profileReceipt.url);
    const profile = JSON.parse(profileReceipt.body) as { athlete?: { id?: string | number; fullName?: string; displayName?: string;
      team?: { id?: string | number; displayName?: string } } };
    const observedAt = Date.parse(profileReceipt.observedAt);
    if (url.protocol !== 'https:' || url.hostname !== 'site.web.api.espn.com' || url.username || url.password || url.port
      || url.search || url.hash || url.pathname !== `/apis/common/v3/sports/basketball/nba/athletes/${snapshot.playerId}`
      || !Number.isFinite(observedAt) || observedAt > created || !/^[a-f0-9]{64}$/.test(profileReceipt.sha256)
      || createHash('sha256').update(profileReceipt.body).digest('hex') !== profileReceipt.sha256
      || Number(profile.athlete?.id) !== snapshot.playerId || (profile.athlete?.fullName ?? profile.athlete?.displayName) !== snapshot.player
      || Number(profile.athlete?.team?.id) !== matchup.playerTeamId || profile.athlete?.team?.displayName !== snapshot.team) {
      throw new Error('PROFILE_MISMATCH');
    }
  } catch { throw new Error('V1_HANDOFF_PROFILE_UNVERIFIED'); }
  const original = forward.input;
  const contract = forward.contract;
  if (original.playerId !== snapshot.playerId || original.playerName !== snapshot.player || original.targetGameId !== snapshot.gameId
    || Date.parse(original.targetTipoff) !== tipoff || original.market !== snapshot.market || original.line !== snapshot.line
    || original.direction !== snapshot.direction || original.sportsbook !== snapshot.sportsbook || original.americanOdds !== snapshot.americanOdds
    || contract.gameId !== snapshot.gameId || contract.playerId !== snapshot.playerId || contract.market !== snapshot.market
    || contract.line !== snapshot.line || contract.direction !== snapshot.direction || contract.sportsbook !== snapshot.sportsbook) {
    throw new Error('V1_HANDOFF_CONTRACT_MISMATCH');
  }
  const current = snapshot.inputs.currentSeason;
  if (!Array.isArray(current) || current.length !== original.observations.length || !current.every((row, index) => {
    const observation = original.observations[index];
    return row && typeof row === 'object' && observation && row.gameId === observation.log.gameId
      && Date.parse(row.date) === Date.parse(observation.log.date) && row.minutes === observation.log.stats.minutes
      && row.value === getNBAHistoricalValue(original.market, observation.log.stats) && !!observation.source;
  })) throw new Error('V1_HANDOFF_HISTORY_MISMATCH');
  const checked = store.check(forward);
  if (checked.status !== 'PROVISIONAL_RESEARCH' || checked.publishable !== false || checked.admission !== 'NOT_ADMITTED') {
    throw new Error('V1_HANDOFF_NOT_ELIGIBLE');
  }
  const packet = { snapshot, forward, identityEvidence, profileReceipt };
  const evidenceHash = archive.persist(packet);
  if (evidenceHash !== forwardHash(packet)) throw new Error('V1_HANDOFF_ARCHIVE_REQUIRED');
  if (Date.now() >= tipoff - 3600000 || Date.now() - quoteTime > 300000) throw new Error('V1_HANDOFF_WINDOW_CLOSED');
  const captured = store.capture(forward);
  if (Date.parse(captured.prediction.predictedAt) >= tipoff - 3600000) throw new Error('V1_HANDOFF_CAPTURED_AFTER_CUTOFF_REVIEW_REQUIRED');
  archive.link(captured.predictionHash, evidenceHash);
  return { ...captured, evidenceHash };
}

export async function handoffV2RecordsToV1(input: {
  records: readonly NBAProspectivePredictionRecord[];
  loadEvidence: (snapshot: NBAProspectivePredictionSnapshot) => Promise<{
    forward: ForwardCaptureInput; identityEvidence: NBAMatchupEvidence; profileReceipt: NBAMatchupReceipt;
  } | null>;
  store: Parameters<typeof captureV1FromV2Research>[0]['store'];
  archive: Parameters<typeof captureV1FromV2Research>[0]['archive'];
}) {
  const counts = { considered: 0, captured: 0, missingEvidence: 0 };
  const seen = new Set<string>();
  for (const record of input.records) {
    if (seen.has(record.snapshot.predictionId)) continue;
    seen.add(record.snapshot.predictionId);
    counts.considered++;
    try {
      const evidence = await input.loadEvidence(record.snapshot);
      if (!evidence) { counts.missingEvidence++; continue; }
      captureV1FromV2Research({ snapshot: record.snapshot, ...evidence, store: input.store, archive: input.archive });
      counts.captured++;
    } catch {
      return { status: 'REVIEW_REQUIRED' as const, counts };
    }
  }
  return { status: 'COMPLETED' as const, counts };
}