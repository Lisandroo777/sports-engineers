import { createHash } from 'node:crypto';
import { isNBAArchivedPublicEvidence, nbaArchivedEvidenceAsOf, readNBAArchivedPublicEvidence,
  readNBAArchivedSourceCaptures, readNBAPreparedSourceCaptures, readNBAStrictPublicEvidence,
  restoreNBAArchivedPublicEvidence, serializeNBAStrictPublicEvidence,
  type NBAArchivedPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { isV1FinderProgressBound, type V1FinderProgress } from './v1FinderProgress';
import type { NBACandidate } from '../../finder/nbaEngine';
import { freshness, iso } from '../context/evidence';
import { normalizeInjuries } from '../context/normalize';
import type { SourceReference } from '../context/types';

const refreshBindings = new WeakMap<object, { evidenceKey: string; gameId: string; eventId: string }>();

type Capture = { url: string; sha256: string; status?: number; body: Uint8Array; [key: string]: unknown };
export type NBAEvidenceRefreshReuse = { find: (id: string) => Promise<NBACandidate | null> };

export function withAdditionalSharedRevision(shared: string, additional?: string) {
  if (!additional) return shared;
  if (!/^[a-f0-9]{64}$/.test(shared) || !/^[a-f0-9]{64}$/.test(additional)) {
    throw new Error('NBA_EVIDENCE_REVISION_INVALID');
  }
  return createHash('sha256').update(JSON.stringify([shared, additional])).digest('hex');
}

function contentRevision(capture: Capture, at: number | 'captured'): { content: string; freshness?: unknown } {
  const url = new URL(capture.url);
  if (url.origin !== 'https://site.api.espn.com'
    || url.pathname !== '/apis/site/v2/sports/basketball/nba/injuries') return { content: capture.sha256 };
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(capture.body)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('NBA_EVIDENCE_REVISION_INVALID');
  const payload = parsed as Record<string, unknown>;
  const content = Object.fromEntries(Object.entries(parsed).filter(([key]) => key !== 'timestamp'));
  const fetchedAt = typeof capture.completedAt === 'string' ? capture.completedAt : '';
  const evaluatedAt = at === 'captured' ? Date.parse(fetchedAt) : at;
  if (!Number.isFinite(evaluatedAt) || !iso(fetchedAt)) throw new Error('NBA_EVIDENCE_REVISION_INVALID');
  const cutoff = new Date(evaluatedAt).toISOString();
  const source: SourceReference = { id: 'injuries', provider: 'ESPN', url: capture.url, recordId: capture.sha256,
    publishedAt: null, updatedAt: iso(payload.timestamp), fetchedAt, freshness: 'UNKNOWN' };
  const valid = Array.isArray(payload.injuries) && source.updatedAt !== null;
  // Capture-time is a conservative lower bound for archived work; every intervening freshness
  // transition must invalidate reuse even when the response bytes themselves did not change.
  const rows = valid ? normalizeInjuries(payload, source).map(row => {
    const stamp = row.source.updatedAt ?? row.source.publishedAt;
    const reported = Date.parse(stamp ?? '');
    return { sixHours: freshness(row.source, cutoff, 6), fortyEightHours: freshness(row.source, cutoff, 48),
      corroborationFresh: Number.isFinite(reported) && reported <= Date.parse(fetchedAt)
        && Date.parse(fetchedAt) <= evaluatedAt && evaluatedAt - reported < 6 * 3600000 };
  }) : [];
  return { content: createHash('sha256').update(JSON.stringify(content)).digest('hex'),
    freshness: { valid, feed: freshness(source, cutoff, 6), rows } };
}

function signatures(captures: Capture[], at: number | 'captured') {
  const shared: string[] = [];
  const players = new Map<number, string[]>();
  for (const capture of captures) {
    const url = new URL(capture.url);
    const athlete = url.origin === 'https://site.web.api.espn.com'
      ? url.pathname.match(/^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/(\d+)(?:\/gamelog)?$/) : null;
    const { body: _body, sha256: _sha256, startedAt: _startedAt, completedAt: _completedAt, observedAt: _observedAt,
      requestId: _requestId, ...metadata } = capture;
    void _body; void _sha256; void _startedAt; void _completedAt; void _observedAt; void _requestId;
    const revision = contentRevision(capture, at);
    const signatureValue = { ...metadata, contentRevision: revision };
    const signature = JSON.stringify(Object.fromEntries(Object.entries(signatureValue).sort(([left], [right]) => left.localeCompare(right))));
    if (athlete) {
      const id = Number(athlete[1]);
      const entries = players.get(id) ?? [];
      entries.push(signature);
      players.set(id, entries);
    } else shared.push(signature);
  }
  shared.sort();
  for (const entries of players.values()) entries.sort();
  return { shared, players };
}

export function preparedNBAEvidenceRevision(token: NBAPreparedPublicEvidence | NBAArchivedPublicEvidence, date: string) {
  const archived = isNBAArchivedPublicEvidence(token);
  const captures = archived
    ? readNBAArchivedSourceCaptures(token as NBAArchivedPublicEvidence, date)
    : readNBAPreparedSourceCaptures(token as NBAPreparedPublicEvidence, date);
  const sources = signatures([...captures.publicCaptures, ...captures.officialCaptures, ...captures.unavailablePublicCaptures],
    archived ? nbaArchivedEvidenceAsOf(token as NBAArchivedPublicEvidence) : Date.now());
  const digest = (entries: string[]) => createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  const players = new Map([...sources.players].map(([playerId, entries]) => [playerId, digest(entries)]));
  const allPlayers = createHash('sha256').update(JSON.stringify([...players].sort(([first], [second]) => first - second))).digest('hex');
  return { shared: digest(sources.shared), players, allPlayers };
}

export function compareNBAEvidenceRefresh(previous: NBAArchivedPublicEvidence, current: NBAPreparedPublicEvidence,
  date: string, gameId: string) {
  const oldEvidence = readNBAArchivedPublicEvidence(previous, date);
  const newEvidence = readNBAStrictPublicEvidence(current, date);
  const oldGame = oldEvidence.schedule.find(game => game.id === gameId);
  const newGame = newEvidence.schedule.find(game => game.id === gameId);
  if (!oldGame || !newGame || oldGame.completed || newGame.completed || oldGame.gameTime !== newGame.gameTime
    || oldGame.homeTeam.id !== newGame.homeTeam.id || oldGame.awayTeam.id !== newGame.awayTeam.id) {
    throw new Error('NBA_EVIDENCE_REFRESH_GAME_CHANGED');
  }
  const before = readNBAArchivedSourceCaptures(previous, date);
  const after = readNBAPreparedSourceCaptures(current, date);
  const now = Date.now();
  const oldSources = signatures([...before.publicCaptures, ...before.officialCaptures, ...before.unavailablePublicCaptures], 'captured');
  const oldSourcesNow = signatures([...before.publicCaptures, ...before.officialCaptures, ...before.unavailablePublicCaptures], now);
  const newSources = signatures([...after.publicCaptures, ...after.officialCaptures, ...after.unavailablePublicCaptures], now);
  const sharedChanged = JSON.stringify(oldSources.shared) !== JSON.stringify(newSources.shared)
    || JSON.stringify(oldSources.shared) !== JSON.stringify(oldSourcesNow.shared);
  const playerIds = new Set([...oldSources.players.keys(), ...newSources.players.keys()]);
  const changedPlayers = [...playerIds].filter(id => JSON.stringify(oldSources.players.get(id) ?? [])
    !== JSON.stringify(newSources.players.get(id) ?? [])).sort((left, right) => left - right);
  return { sharedChanged, changedPlayers, previousObservedAt: oldEvidence.observedAt, refreshedObservedAt: newEvidence.observedAt };
}

export async function createNBAEvidenceRefreshReuse(input: { previousBytes: Uint8Array; previousAsOf: number;
  current: NBAPreparedPublicEvidence; date: string; gameId: string; eventId: string; progress: V1FinderProgress;
  fallback?: NBAEvidenceRefreshReuse }) {
  const previousKey = createHash('sha256').update(input.previousBytes).digest('hex');
  if (!isV1FinderProgressBound(input.progress, previousKey, input.gameId, input.eventId)) throw new Error('NBA_EVIDENCE_REFRESH_SCOPE_INVALID');
  return makeEvidenceRefreshReuse(input, id => input.progress.find(id));
}

export async function createNBAEvidenceRefreshReuseFromPublication(input: { previousBytes: Uint8Array; previousAsOf: number;
  current: NBAPreparedPublicEvidence; date: string; gameId: string; eventId: string; candidates: readonly NBACandidate[] }) {
  const candidates = new Map<string, NBACandidate>();
  for (const candidate of input.candidates) {
    if (candidate.gameId !== input.gameId || candidate.eventId !== input.eventId || candidates.has(candidate.id)) {
      throw new Error('NBA_EVIDENCE_REFRESH_SCOPE_INVALID');
    }
    candidates.set(candidate.id, candidate);
  }
  return makeEvidenceRefreshReuse(input, async id => candidates.get(id) ?? null);
}

async function makeEvidenceRefreshReuse(input: { previousBytes: Uint8Array; previousAsOf: number;
  current: NBAPreparedPublicEvidence; date: string; gameId: string; eventId: string; fallback?: NBAEvidenceRefreshReuse },
  find: (id: string) => Promise<NBACandidate | null>) {
  const previous = await restoreNBAArchivedPublicEvidence(input.previousBytes, input.date, input.previousAsOf);
  const comparison = compareNBAEvidenceRefresh(previous, input.current, input.date, input.gameId);
  const currentKey = createHash('sha256').update(serializeNBAStrictPublicEvidence(input.current, input.date)).digest('hex');
  if (input.fallback && !isNBAEvidenceRefreshReuseBound(input.fallback, currentKey, input.gameId, input.eventId)) {
    throw new Error('NBA_EVIDENCE_REFRESH_SCOPE_INVALID');
  }
  const changedPlayers = new Set(comparison.changedPlayers);
  const reuse = { find: async (id: string) => {
    const candidate = comparison.sharedChanged ? null : await find(id);
    if (candidate?.playerId != null && !changedPlayers.has(candidate.playerId)) return candidate;
    return input.fallback ? input.fallback.find(id) : null;
  } };
  refreshBindings.set(reuse, { evidenceKey: currentKey, gameId: input.gameId, eventId: input.eventId });
  return reuse;
}

export function isNBAEvidenceRefreshReuseBound(reuse: NBAEvidenceRefreshReuse, evidenceKey: string, gameId: string, eventId: string) {
  const binding = refreshBindings.get(reuse);
  return Boolean(binding && binding.evidenceKey === evidenceKey && binding.gameId === gameId && binding.eventId === eventId);
}