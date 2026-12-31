import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { NBACandidate } from '../../finder/nbaEngine';
import { predictNBAMarket } from './engine';
import type { NBAProjectionInput, NBAProjectionResult } from './types';

type GameBinding = { gameId: string; eventId: string; scheduledStart: string; teamIds: readonly number[] };
type ManifestEntry = { file: string; sha256: string; gameId: string; playerId: number };

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const time = (value: string | undefined) => typeof value === 'string' ? Date.parse(value) : NaN;
const positiveId = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const supportedMarkets = new Set(['points', 'rebounds', 'assists', '3pm', 'blocks', 'steals', 'turnovers', 'pra', 'pr', 'pa', 'ra']);

function rejectSensitiveData(value: unknown): void {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error('NBA_LOCAL_RESEARCH_NONFINITE_DATA');
  } else if (typeof value === 'string') {
    if (/\bBearer\s+\S+|(?:api[_-]?key|access[_-]?token|authorization|password|secret|token)\s*[=:]\s*[^\s&,]+/i.test(value)
      || /https?:\/\/[^\s/@]+:[^\s/@]+@/i.test(value)) throw new Error('NBA_LOCAL_RESEARCH_SENSITIVE_DATA');
  } else if (Array.isArray(value)) {
    value.forEach(rejectSensitiveData);
  } else if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (/^(?:api[_-]?key|access[_-]?token|authorization|password|secret|token)$/i.test(key) && child != null && child !== '') {
        throw new Error('NBA_LOCAL_RESEARCH_SENSITIVE_DATA');
      }
      rejectSensitiveData(child);
    }
  }
}

export function adaptLocalResearchCandidates(input: {
  candidates: readonly NBACandidate[];
  games: readonly GameBinding[];
  capturedAt: string;
}): { manifest: { admission: 'NOT_ADMITTED'; capturedAt: string; gameBindings: GameBinding[]; candidates: ManifestEntry[] };
  candidates: Array<{ file: string; bytes: Buffer }> } {
  const capturedAt = time(input.capturedAt);
  if (!Number.isFinite(capturedAt) || !input.candidates.length) throw new Error('NBA_LOCAL_RESEARCH_INPUT_INVALID');
  const games = new Map<string, GameBinding>();
  const eventIds = new Set<string>();
  for (const game of input.games) {
    if (!game.gameId || !game.eventId || games.has(game.gameId) || eventIds.has(game.eventId) || !Number.isFinite(time(game.scheduledStart))
      || game.teamIds.length !== 2 || !game.teamIds.every(positiveId) || game.teamIds[0] === game.teamIds[1]) {
      throw new Error('NBA_LOCAL_RESEARCH_GAME_INVALID');
    }
    games.set(game.gameId, game);
    eventIds.add(game.eventId);
  }
  const grouped = new Map<string, { gameId: string; playerId: number; playerName: string; teamId: number; team: string | null;
    unpricedMarkets: Record<string, { output: NBAProjectionResult; finderEvidence: Omit<NBACandidate, 'nbaProjectionInput' | 'nbaPrediction'>;
      proof: { inputBase64: string; inputSha256: string; outputBase64: string; outputSha256: string } }> }>();
  const seen = new Map<string, NBACandidate>();
  const selected = new Map<string, string>();
  const identities = new Map<string, number>();
  for (const candidate of input.candidates) {
    const projection = candidate.nbaProjectionInput;
    const prediction = candidate.nbaPrediction;
    const game = games.get(candidate.gameId);
    if (!game || candidate.eventId !== game.eventId || candidate.sport !== 'nba' || candidate.playerMatch !== 'MATCHED'
      || !positiveId(candidate.playerId) || !positiveId(candidate.teamId) || !game.teamIds.includes(candidate.teamId)
      || typeof candidate.playerName !== 'string' || !candidate.playerName.trim() || !supportedMarkets.has(candidate.market) || !Number.isFinite(candidate.line)
      || (candidate.id != null && (typeof candidate.id !== 'string' || !candidate.id.trim()))
      || typeof candidate.book !== 'string' || !candidate.book.trim() || !['over', 'under'].includes(candidate.side)
      || !Number.isInteger(candidate.oddsAmerican) || !projection || !prediction
      || projection.playerId !== candidate.playerId || projection.teamId !== candidate.teamId
      || projection.playerName !== candidate.playerName || projection.targetGameId !== candidate.gameId
      || projection.market !== candidate.market || time(projection.targetTipoff) !== time(game.scheduledStart)
      || projection.line !== candidate.line || projection.direction !== candidate.side || projection.americanOdds !== candidate.oddsAmerican
      || projection.sportsbook !== candidate.book || (projection.quoteTimestamp ?? null) !== candidate.priceTimestamp
      || (projection.researchContext && (projection.researchContext.playerId !== candidate.playerId
        || projection.researchContext.teamId !== candidate.teamId || projection.researchContext.gameId !== candidate.gameId))
      || (projection.intelligenceSnapshot && (projection.intelligenceSnapshot.target.gameId !== candidate.gameId
        || time(projection.intelligenceSnapshot.target.startsAt) !== time(game.scheduledStart)
        || !game.teamIds.includes(projection.intelligenceSnapshot.target.homeTeamId)
        || !game.teamIds.includes(projection.intelligenceSnapshot.target.awayTeamId)
        || projection.intelligenceSnapshot.target.homeTeamId === projection.intelligenceSnapshot.target.awayTeamId))) {
      throw new Error('NBA_LOCAL_RESEARCH_IDENTITY_INVALID');
    }
    const evaluatedAt = time(projection.evaluatedAt);
    const tipoff = time(game.scheduledStart);
    const quoteTimes = [candidate.priceTimestamp, projection.oppositeQuote?.quoteTimestamp || null].filter(value => value != null);
    const sourceTimes = [
      ...(projection.researchContext?.evidence ?? []).flatMap(evidence => evidence.sourceRefs.flatMap(source =>
        [source.fetchedAt, source.publishedAt, source.updatedAt])),
      ...(projection.intelligenceSnapshot?.claims ?? []).flatMap(({ claim, document }) =>
        [claim.statementAt, claim.reportedAt, claim.reviewedAt, document.publishedAt, document.updatedAt,
          document.firstSeenAt, document.fetchedAt]),
      ...(projection.intelligenceSnapshot?.changes ?? []).map(change => change.detectedAt),
      projection.intelligenceSnapshot?.coverage.lastAttemptAt, projection.intelligenceSnapshot?.coverage.lastSuccessAt,
    ].filter(value => value != null);
    if (!Number.isFinite(evaluatedAt) || capturedAt >= tipoff || evaluatedAt > capturedAt || evaluatedAt >= tipoff
      || quoteTimes.some(value => !Number.isFinite(time(value)) || time(value) > evaluatedAt || time(value) >= tipoff)
      || sourceTimes.some(value => !Number.isFinite(time(value)) || time(value) > evaluatedAt || time(value) >= tipoff)
      || projection.gameCompleted === true || !Array.isArray(projection.observations)
      || projection.observations.some(observation => !Number.isFinite(time(observation.log.date)) || time(observation.log.date) > evaluatedAt)
      || (projection.researchContext && (!Number.isFinite(time(projection.researchContext.asOf)) || time(projection.researchContext.asOf) > evaluatedAt))
      || (projection.intelligenceSnapshot && (!Number.isFinite(time(projection.intelligenceSnapshot.asOf)) || time(projection.intelligenceSnapshot.asOf) > evaluatedAt))) {
      throw new Error('NBA_LOCAL_RESEARCH_TIME_INVALID');
    }
    rejectSensitiveData(candidate);
    const inputBytes = Buffer.from(JSON.stringify(projection));
    const outputBytes = Buffer.from(JSON.stringify(prediction));
    const replayInput: NBAProjectionInput = JSON.parse(inputBytes.toString('utf8'));
    const output: NBAProjectionResult = JSON.parse(outputBytes.toString('utf8'));
    if (!isDeepStrictEqual(predictNBAMarket(replayInput), output)) throw new Error('NBA_LOCAL_RESEARCH_REPLAY_MISMATCH');
    const sourceId = candidate.id ?? JSON.stringify([candidate.eventId, candidate.playerName, candidate.market,
      candidate.line, candidate.side, candidate.book]);
    const prior = seen.get(sourceId);
    if (prior) throw new Error('NBA_LOCAL_RESEARCH_DUPLICATE_OR_CONFLICT');
    seen.set(sourceId, candidate);
    const key = JSON.stringify([candidate.gameId, candidate.playerId]);
    const nameKey = JSON.stringify([candidate.gameId, candidate.playerName.trim().toLowerCase()]);
    const playerId = identities.get(nameKey);
    if (playerId != null && playerId !== candidate.playerId) throw new Error('NBA_LOCAL_RESEARCH_DUPLICATE_OR_CONFLICT');
    identities.set(nameKey, candidate.playerId);
    let record = grouped.get(key);
    if (!record) {
      record = { gameId: candidate.gameId, playerId: candidate.playerId, playerName: candidate.playerName,
        teamId: candidate.teamId, team: candidate.team, unpricedMarkets: {} };
      grouped.set(key, record);
    }
    if (record.playerName !== candidate.playerName || record.teamId !== candidate.teamId || record.team !== candidate.team) {
      throw new Error('NBA_LOCAL_RESEARCH_DUPLICATE_OR_CONFLICT');
    }
    const selectionKey = JSON.stringify([candidate.gameId, candidate.playerId, candidate.market]);
    const previousSource = selected.get(selectionKey);
    if (previousSource != null && previousSource <= sourceId) continue;
    selected.set(selectionKey, sourceId);
    const { nbaProjectionInput: ignoredInput, nbaPrediction: ignoredOutput, ...finderEvidence } = candidate;
    void ignoredInput;
    void ignoredOutput;
    record.unpricedMarkets[candidate.market] = { output, finderEvidence, proof: { inputBase64: inputBytes.toString('base64'),
      inputSha256: digest(inputBytes), outputBase64: outputBytes.toString('base64'), outputSha256: digest(outputBytes) } };
  }
  const manifest: { admission: 'NOT_ADMITTED'; capturedAt: string; gameBindings: GameBinding[]; candidates: ManifestEntry[] } = {
    admission: 'NOT_ADMITTED', capturedAt: input.capturedAt, gameBindings: [...games.values()], candidates: [] };
  const candidates = [...grouped.values()].sort((left, right) => left.gameId < right.gameId ? -1 : left.gameId > right.gameId ? 1
    : left.playerId - right.playerId).map((record, index) => {
    record.unpricedMarkets = Object.fromEntries(Object.entries(record.unpricedMarkets).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
    const file = `candidate-${index}.json`;
    const bytes = Buffer.from(JSON.stringify(record));
    manifest.candidates.push({ file, sha256: digest(bytes), gameId: record.gameId, playerId: record.playerId });
    return { file, bytes };
  });
  return { manifest, candidates };
}