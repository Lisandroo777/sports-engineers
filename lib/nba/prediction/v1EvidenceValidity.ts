import { createPreparedPlayerAvailabilityResolver } from './preparedPlayerAvailability';
import { readNBAPreparedGameStatuses, readNBAPreparedSourceCaptures, readNBAStrictPublicEvidence,
  type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import type { NBACandidate } from '../../finder/nbaEngine';
import type { GameRecommendation } from './gameLines/recommendations';
import { GAME_MODEL_VERSION } from './gameLines/types';
import { preparedNBAEvidenceRevision, withAdditionalSharedRevision } from './evidenceRefreshComparison';

export type V1CandidateValidity = {
  candidateId: string;
  gameId: string;
  modelVersion: string;
  evidenceHash: string;
  sourceHashes: string[];
  sourceObservedAt: number;
  playerId: number | null;
  sourceRevision: { shared: string; player: string };
  quoteExpiresAt: number;
  evidenceExpiresAt: number;
  gameStartsAt: number;
  expiresAt: number;
};

export function boundV1PublicationEvidence(input: {
  token: NBAPreparedPublicEvidence;
  date: string;
  gameId: string;
  evidenceHash: string;
  playerCandidates: readonly (Pick<NBACandidate, 'id' | 'gameId' | 'playerId' | 'teamId'> & {
    nbaPrediction: Pick<NonNullable<NBACandidate['nbaPrediction']>, 'modelVersion'> | null;
  })[];
  gameCandidates: GameRecommendation[];
  quoteDeadlines: ReadonlyMap<string, number>;
  now: number;
}) {
  if (!/^[a-f0-9]{64}$/.test(input.evidenceHash) || !Number.isSafeInteger(input.now)) {
    throw new Error('V1_EVIDENCE_VALIDITY_INVALID');
  }
  const prepared = readNBAStrictPublicEvidence(input.token, input.date);
  const captures = readNBAPreparedSourceCaptures(input.token, input.date);
  const sourceHashes = [...new Set([...captures.publicCaptures, ...captures.officialCaptures]
    .map(capture => capture.sha256))].sort();
  if (!sourceHashes.length || sourceHashes.some(hash => !/^[a-f0-9]{64}$/.test(hash))) {
    throw new Error('V1_EVIDENCE_VALIDITY_INVALID');
  }
  const revision = preparedNBAEvidenceRevision(input.token, input.date);
  const resolver = createPreparedPlayerAvailabilityResolver(input.token, input.date);
  const game = prepared.schedule.find(row => row.id === input.gameId);
  const gameStartsAt = Date.parse(game?.gameTime ?? '');
  if (!game || game.completed || readNBAPreparedGameStatuses(input.token, input.date).get(input.gameId) !== 'SCHEDULED'
    || !Number.isSafeInteger(gameStartsAt) || gameStartsAt <= input.now) {
    throw new Error('V1_EVIDENCE_VALIDITY_GAME_INVALID');
  }
  const records: V1CandidateValidity[] = [];
  const excluded: Array<{ candidateId: string; reason: string }> = [];
  const seen = new Set<string>();
  const requireUnique = (candidateId: string) => {
    if (seen.has(candidateId)) throw new Error('V1_EVIDENCE_VALIDITY_DUPLICATE');
    seen.add(candidateId);
  };
  const add = (candidateId: string, modelVersion: string, quoteExpiresAt: number, evidenceExpiresAt: number,
    playerId: number | null, additionalSharedRevision?: string) => {
    if (![quoteExpiresAt, evidenceExpiresAt].every(value => Number.isSafeInteger(value) && value > input.now)) {
      excluded.push({ candidateId, reason: 'EVIDENCE_OR_QUOTE_EXPIRED' });
      return;
    }
    const playerRevision = playerId == null ? revision.allPlayers : revision.players.get(playerId);
    if (!playerRevision) {
      excluded.push({ candidateId, reason: 'PLAYER_SOURCE_REVISION_UNAVAILABLE' });
      return;
    }
    records.push({ candidateId, gameId: input.gameId, modelVersion, evidenceHash: input.evidenceHash,
      sourceHashes: additionalSharedRevision ? [...sourceHashes, additionalSharedRevision].sort() : sourceHashes,
      sourceObservedAt: prepared.observedAt, playerId,
      sourceRevision: { shared: withAdditionalSharedRevision(revision.shared, additionalSharedRevision), player: playerRevision },
      quoteExpiresAt, evidenceExpiresAt, gameStartsAt,
      expiresAt: Math.min(quoteExpiresAt, evidenceExpiresAt, gameStartsAt) });
  };
  for (const candidate of input.playerCandidates) {
    requireUnique(candidate.id);
    if (candidate.gameId !== input.gameId || candidate.playerId == null || candidate.teamId == null
      || candidate.nbaPrediction?.modelVersion !== 'NBA_MODEL_V1') {
      excluded.push({ candidateId: candidate.id, reason: 'PLAYER_OR_MODEL_UNVERIFIED' });
      continue;
    }
    const quoteExpiresAt = input.quoteDeadlines.get(candidate.id);
    if (quoteExpiresAt == null) {
      excluded.push({ candidateId: candidate.id, reason: 'QUOTE_UNVERIFIED' });
      continue;
    }
    const validity = resolver.expiry({ gameId: input.gameId, playerId: candidate.playerId,
      teamId: candidate.teamId, now: input.now, quoteExpiresAt });
    if (validity.status !== 'BOUNDED') {
      excluded.push({ candidateId: candidate.id, reason: `AVAILABILITY_${validity.status}` });
      continue;
    }
    add(candidate.id, candidate.nbaPrediction.modelVersion, quoteExpiresAt, validity.expiresAt, candidate.playerId);
  }
  for (const candidate of input.gameCandidates) {
    requireUnique(candidate.candidateId);
    const availability = candidate.availability;
    const updated = Date.parse(candidate.quote.updatedAt);
    const observed = Date.parse(candidate.quote.observedAt);
    const expiresAt = Date.parse(availability?.expiresAt ?? '');
    const assessedAt = Date.parse(availability?.assessedAt ?? '');
    if (candidate.gameId !== input.gameId || candidate.projection.modelVersion !== GAME_MODEL_VERSION
      || !availability?.injuriesVerified || !availability.impactReviewResolved || !availability.conflictsResolved
      || !availability.phase.verified || !(availability.startingLineupsVerified || availability.futureLineupVerified)
      || Date.parse(candidate.quote.commenceTime) !== gameStartsAt
      || !Number.isFinite(assessedAt) || assessedAt > input.now
      || !Number.isFinite(updated) || !Number.isFinite(observed) || updated > observed || observed > input.now
      || !Number.isSafeInteger(expiresAt)) {
      excluded.push({ candidateId: candidate.candidateId, reason: 'GAME_AVAILABILITY_UNVERIFIED' });
      continue;
    }
    add(candidate.candidateId, candidate.projection.modelVersion, Math.min(updated, observed) + 300000,
      Math.min(expiresAt, prepared.observedAt + 300000), null,
      typeof availability.sourceRevision === 'string' ? availability.sourceRevision : undefined);
  }
  return { records, excluded };
}
