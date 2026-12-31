import { createHash } from 'node:crypto';
import { serialize } from 'node:v8';
import { isDeepStrictEqual } from 'node:util';
import type { ResearchCandidateRecord, ResearchSession } from '../../ai/agent/session';
import { PICK_PRESENTATION_SCHEMA_VERSION, type NBAMatchup, type PickPresentationInput,
  type PresentedPick } from '../presentation/types';
import { isNBAPublicationEligible } from '../publication';
import { bestNBASportsbookSelections } from '../researchMarkets';
import { nbaResearchRankingSummary, researchRankingExclusionsAt } from '../researchRankings';
import { buildNBAResearchPresentation } from './gameLines/presentationBridge';
import { classifyGameRecommendation } from './gameLines/recommendations';
import type { V1CandidateValidity } from './v1EvidenceValidity';

type GameCandidate = NonNullable<ResearchSession['gameCandidates']>[number];
type ModeledGame = NonNullable<ResearchSession['modeledGames']>[number];
type Row = { pick: PresentedPick; validity: V1CandidateValidity | null; section: number; order: number; sourceScore: number | null };
type Seen = { digest: string; stored?: PickPresentationInput; matchup?: NBAMatchup };

// This adapter does not verify publications or validity. Call only after the complete
// source document has been verified; validity records remain references, not authority.
export function createV1StreamingRanking(options: {
  date: string; query: string; now: number; recommendedIds?: readonly string[];
  maxInputs: number; maxInputBytes: number; maxRetainedBytes: number;
  preserveBooks?: boolean;
  /** RESEARCH_SCORE reproduces buildResearchSessionFromCandidates' stable sort. */
  candidateOrder?: 'INPUT' | 'RESEARCH_SCORE';
}) {
  for (const limit of [options.maxInputs, options.maxInputBytes, options.maxRetainedBytes]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('STREAM_LIMIT_INVALID');
  }
  if (!Number.isSafeInteger(options.now)) throw new Error('STREAM_TIME_INVALID');
  if (options.candidateOrder !== undefined && options.candidateOrder !== 'INPUT' && options.candidateOrder !== 'RESEARCH_SCORE'
    || options.preserveBooks !== undefined && typeof options.preserveBooks !== 'boolean') throw new Error('STREAM_OPTIONS_INVALID');
  const rows: Row[] = [];
  const seen = new Map<string, Seen>();
  const otherIds = new Set<string>();
  const games = new Set<string>();
  const gameContexts = new Map<string, string>();
  const counts = [0, 0, 0, 0];
  let inputs = 0;
  let retainedBytes = 0;
  let failed = false;
  let finished = false;
  const fail = (reason: string): never => { failed = true; throw new Error(reason); };
  const check = () => { if (failed || finished) throw new Error('STREAM_CLOSED'); };
  const bytes = (value: unknown) => serialize(value);
  const bounded = (value: unknown) => {
    const data = bytes(value);
    if (data.byteLength > options.maxInputBytes) fail('STREAM_INPUT_LIMIT');
    return data;
  };
  const charge = (value: unknown) => {
    retainedBytes += bytes(value).byteLength;
    if (retainedBytes > options.maxRetainedBytes) fail('STREAM_RETAINED_LIMIT');
  };
  const count = (amount = 1) => { inputs += amount; if (inputs > options.maxInputs) fail('STREAM_COUNT_LIMIT'); };
  const context = (gameId: string | undefined, game: ModeledGame | null) => {
    if (game && game.gameId !== gameId) fail('STREAM_GAME_SCOPE');
    const digest = createHash('sha256').update(bounded(game)).digest('hex');
    const id = gameId ?? '';
    const existing = gameContexts.get(id);
    if (existing && existing !== digest) fail('STREAM_GAME_CONTEXT_MISMATCH');
    if (!existing) { gameContexts.set(id, digest); charge({ id, digest }); }
  };
  const empty = (): ResearchSession => ({
    sport: 'nba', date: options.date, queryIntent: options.query, generatedAt: new Date(options.now).toISOString(),
    candidates: [], gameCandidates: [], modeledGames: [],
    toolMeta: { gamesFound: 0, gamesScheduled: 0, propsFound: 0, booksFound: 0, candidatesFound: 0,
      eliteFound: 0, cached: true, dataFreshnessSeconds: null, budgetLimited: false },
  });
  const render = (session: ResearchSession, matchup?: ReadonlyMap<string, NBAMatchup>) =>
    buildNBAResearchPresentation(session, options.query, [], options.now, matchup,
      { preserveBooks: true, summarizeRankings: false, summarizeExclusions: false }).picks;
  const put = (pick: PresentedPick, validity: V1CandidateValidity | null, section: number, order: number, sourceScore: number | null = null) => {
    const row: Row = structuredClone({ pick, validity, section, order, sourceScore });
    charge(row);
    rows.push(row);
  };
  const binding = (validity: V1CandidateValidity | null, id: string, gameId: string | undefined, playerId: number | null) => {
    if (validity && (validity.candidateId !== id || validity.gameId !== gameId || validity.playerId !== playerId))
      fail('STREAM_VALIDITY_MISMATCH');
  };

  return {
    // On repeated IDs the caller must resupply the exact first record. Supply the
    // first modeled game for this candidate's game every time, or null if absent.
    // This avoids retaining raw inputs while preserving the bridge's lookups.
    addCandidate(record: ResearchCandidateRecord, validity: V1CandidateValidity | null, details?: {
      stored?: PickPresentationInput; matchup?: NBAMatchup; firstRecord?: ResearchCandidateRecord;
      gameContext?: ModeledGame | null;
    }) {
      check(); count();
      context(record.gameId, details?.gameContext ?? null);
      const digest = createHash('sha256').update(bounded(record)).digest('hex');
      bounded({ validity, details });
      if (options.candidateOrder === 'RESEARCH_SCORE' && !Number.isFinite(record.researchScore)) fail('STREAM_SCORE_INVALID');
      if (otherIds.has(record.candidateId)) fail('STREAM_CROSS_KIND_ID');
      binding(validity, record.candidateId, record.gameId, record.playerId);
      if (details?.stored && details.stored.candidateId !== record.candidateId) fail('STREAM_RESEARCH_ID');
      let first = seen.get(record.candidateId);
      if (!first) {
        if (details?.firstRecord) fail('STREAM_FIRST_RECORD_UNEXPECTED');
        const stored = details?.stored && {
          candidateId: details.stored.candidateId, subject: details.stored.subject,
          matchup: details.stored.matchup, seasonPhase: details.stored.seasonPhase,
          seasonPhaseCertainty: details.stored.seasonPhaseCertainty,
        };
        first = structuredClone({ digest, stored, matchup: details?.matchup });
        charge({ id: record.candidateId, first });
        seen.set(record.candidateId, first);
      } else {
        // A later input might sort ahead of the first occurrence; that changes
        // the bridge's first-ID model/availability lookup. Fail closed.
        if (options.candidateOrder === 'RESEARCH_SCORE') fail('STREAM_DUPLICATE_SCORE_ORDER_UNSUPPORTED');
        if (!details?.firstRecord || details.firstRecord.candidateId !== record.candidateId
          || createHash('sha256').update(bounded(details.firstRecord)).digest('hex') !== first.digest)
          fail('STREAM_FIRST_RECORD_REQUIRED');
      }
      const proof = first.matchup ? new Map([[record.candidateId, first.matchup]]) : undefined;
      // Check the current input survives filtering before asking the bridge to apply
      // first-record lookups; otherwise the first record could masquerade as it.
      const single = empty();
      single.candidates = [record];
      single.modeledGames = details?.gameContext ? [details.gameContext] : [];
      single.nbaPresentationResearch = first.stored ? [first.stored] : [];
      const current = render(single, proof).find(pick => pick.candidateId === record.candidateId);
      const order = counts[0]++;
      if (current) {
        // For a first occurrence, single and session have identical contents.
        // Only duplicates need a second render to apply first-record lookups.
        const pick = details?.firstRecord
          ? render({ ...single, candidates: [details.firstRecord, record] }, proof)
            .find(item => item.candidateId === record.candidateId) : current;
        if (!pick) return fail('STREAM_RENDER_MISMATCH');
        put(pick, validity, 0, order, record.researchScore);
      }
    },
    // Unclassified inputs must be precomputed at the same fixed clock as the full session.
    addResearch(input: PickPresentationInput, validity: V1CandidateValidity | null = null,
      gameContext: ModeledGame | null = null, matchup?: NBAMatchup) {
      check(); count(); bounded({ input, validity });
      context(input.subject.gameId, gameContext);
      if (seen.has(input.candidateId) || otherIds.has(input.candidateId)) fail('STREAM_CROSS_KIND_ID');
      binding(validity, input.candidateId, input.subject.gameId,
        input.subject.kind === 'PLAYER_PROP' ? input.subject.player.id : null);
      otherIds.add(input.candidateId); charge(input.candidateId);
      const session = empty(); session.nbaPresentationResearch = [input]; session.modeledGames = gameContext ? [gameContext] : [];
      const order = counts[1]++;
      const proof = matchup ? new Map([[input.candidateId, matchup]]) : undefined;
      for (const pick of render(session, proof).filter(row => row.candidateId === input.candidateId)) put(pick, validity, 1, order);
    },
    // Supply all game candidates and the single modeled game together, in original
    // game order. The full session's game candidates must be grouped in that
    // order too. Cross-kind IDs are rejected rather than approximated.
    addGame(gameId: string, candidates: GameCandidate[], game: ModeledGame | null,
      validities: ReadonlyMap<string, V1CandidateValidity>) {
      check(); count(1 + candidates.length + (game?.quotes?.length ?? 0));
      bounded({ gameId, candidates, game, validities: [...validities] });
      context(gameId, game);
      if (games.has(gameId) || (game && game.gameId !== gameId)
        || candidates.some(candidate => candidate.gameId !== gameId)) fail('STREAM_GAME_SCOPE');
      games.add(gameId); charge(gameId);
      const rawIds = new Set<string>();
      for (const candidate of candidates) {
        if (candidate.candidateId.startsWith('research.') || rawIds.has(candidate.candidateId)
          || seen.has(candidate.candidateId) || otherIds.has(candidate.candidateId)) fail('STREAM_CROSS_KIND_ID');
        rawIds.add(candidate.candidateId);
        binding(validities.get(candidate.candidateId) ?? null, candidate.candidateId, gameId, null);
      }
      const represented = candidates.filter(candidate => candidate.gameId === gameId);
      const quotes = (game?.quotes ?? []).filter(quote => !represented.some(candidate =>
        JSON.stringify(candidate.quote) === JSON.stringify(quote)));
      const generated = quotes.map((quote, index) => `research.${gameId}.${index}.${quote.market}.${quote.sportsbookKey}`);
      if (game && !represented.length && !quotes.length) generated.push(`research.${gameId}`);
      for (const [id, validity] of validities) binding(validity, id, gameId, null);
      for (const id of generated) {
        if (rawIds.has(id) || seen.has(id) || otherIds.has(id)) fail('STREAM_CROSS_KIND_ID');
        rawIds.add(id);
      }
      for (const id of rawIds) { otherIds.add(id); charge(id); }
      const order = new Map<string, { section: number; order: number }>();
      for (const candidate of candidates) order.set(candidate.candidateId, { section: 2, order: counts[2]++ });
      for (const id of generated) order.set(id, { section: 3, order: counts[3]++ });
      const session = empty(); session.gameCandidates = candidates; session.modeledGames = game ? [game] : [];
      for (const pick of render(session)) {
        const candidate = candidates.find(row => row.candidateId === pick.candidateId);
        // The bridge currently classifies game lines with the wall clock, not its
        // `now` argument. Never retain a decision differing from the fixed clock.
        if (candidate && !isDeepStrictEqual(pick.tierDecision, classifyGameRecommendation(candidate, new Date(options.now))))
          fail('STREAM_GAME_CLOCK_MISMATCH');
        const position = order.get(pick.candidateId);
        if (!position) return fail('STREAM_RENDER_MISMATCH');
        put(pick, validities.get(pick.candidateId) ?? null, position.section, position.order);
      }
    },
    finish() {
      check(); finished = true;
      const nullDigest = createHash('sha256').update(bytes(null)).digest('hex');
      for (const [id, digest] of gameContexts) {
        if (digest !== nullDigest && !games.has(id)) fail('STREAM_GAME_BATCH_REQUIRED');
      }
      const orderedRows = [...rows].sort((a, b) => a.section - b.section
        || (a.section === 0 && options.candidateOrder === 'RESEARCH_SCORE' ? b.sourceScore! - a.sourceScore! : 0)
        || a.order - b.order);
      const identity = (pick: PresentedPick) => JSON.stringify([pick.subject.kind,
        pick.subject.kind === 'GAME_LINE' ? [pick.subject.home.name, pick.subject.away.name] : pick.subject.player.name,
        pick.subject.market, pick.pricing.sportsbook, pick.pricing.americanOdds]);
      const modeled = new Set(orderedRows.filter(row => !row.pick.candidateId.startsWith('provider.')).map(row => identity(row.pick)));
      const unique = orderedRows.filter(row => !row.pick.candidateId.startsWith('provider.') || !modeled.has(identity(row.pick)));
      const selected = options.preserveBooks ? unique : bestNBASportsbookSelections(unique, row => ({
        subject: row.pick.subject, odds: row.pick.pricing.americanOdds, book: row.pick.pricing.sportsbook,
        status: row.pick.pricing.quoteStatus,
      }));
      const last = new Map(selected.map(row => [row.pick.candidateId, row]));
      const sorted = [...selected].sort((a, b) => a.pick.candidateId.localeCompare(b.pick.candidateId));
      const records = sorted.flatMap(row => {
        const found = last.get(row.pick.candidateId);
        if (!found) return [];
        last.delete(row.pick.candidateId);
        return [found];
      });
      const picks = records.map(row => row.pick);
      const ids = new Set(picks.filter(pick => options.recommendedIds?.includes(pick.candidateId)
        && pick.availabilityEvidence?.actionable !== false && isNBAPublicationEligible(pick.publicationEligibility)
        && ['RECOMMENDED', 'LEAN'].includes(pick.disposition)).map(pick => pick.candidateId));
      const mode = /best\s+value|highest\s+ev/i.test(options.query) ? 'BEST_VALUE'
        : /most\s+likely|safest|highest\s+probability/i.test(options.query) ? 'MOST_LIKELY' : 'BEST';
      return {
        schemaVersion: PICK_PRESENTATION_SCHEMA_VERSION, requestedSort: mode, sortStatus: 'UPSTREAM_ORDER' as const,
        outcome: ids.size ? 'PICKS_AVAILABLE' as const
          : picks.some(pick => pick.disposition === 'RESEARCH_ONLY' || pick.pricing.state === 'UNPRICED')
            ? 'RESEARCH_ONLY' as const : 'NO_QUALIFIED_PICKS' as const,
        picks, recommendedCandidateIds: [...ids],
        researchRankings: nbaResearchRankingSummary(picks.filter(pick => !ids.has(pick.candidateId)), options.now, mode),
        researchRankingExclusions: picks.filter(pick => !ids.has(pick.candidateId))
          .map(pick => ({ candidateId: pick.candidateId, reasons: researchRankingExclusionsAt(pick, options.now) }))
          .filter(entry => entry.reasons.length > 0),
        recommendations: picks.filter(pick => ids.has(pick.candidateId) && pick.tierDecision?.pickTier !== 'PASS'),
        researchedCandidates: picks.filter(pick => !ids.has(pick.candidateId)),
        records: records.map(({ pick, validity }) => ({ pick, validity })),
      };
    },
  };
}
