import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { resolveIdentity } from '../intelligence/identity';
import type { IdentityEntry } from '../intelligence/types';
import { createLocalSlateApprovalScope } from './localSlateApprovalScope';
import type { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { fetchAndVerifyOfficialInjuries, verifyLocalInjuryPdf, type InjuryGame } from './localVerifiedInjuries';
import { predictNBAMarket } from './engine';
import type { NBAProjectionInput, NBAProjectionResult } from './types';

const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const markets = { player_points: 'points', player_rebounds: 'rebounds', player_assists: 'assists', player_threes: '3pm',
  player_blocks: 'blocks', player_steals: 'steals', player_turnovers: 'turnovers',
  player_points_rebounds_assists: 'pra', player_points_rebounds: 'pr', player_points_assists: 'pa',
  player_rebounds_assists: 'ra' } as const;
type Plan = ReturnType<typeof prepareLocalSlateAcquisitionPlan>;
type Receipt = { eventId: string; planSha256: string; requestPath: string; actualCredits: number; httpStatus: number;
  observedAt: string; bodySha256: string; bodyBase64: string };
type Candidate = { gameId: string; playerId: number; playerName: string; teamId: number;
  unpricedMarkets: Record<string, { output: NBAProjectionResult; proof: { inputBase64: string; inputSha256: string; outputBase64: string; outputSha256: string } }> };

type FinderInput = {
  plan: Plan; game: InjuryGame; receipt: Receipt; candidates: Array<{ bytes: Uint8Array; sha256: string }>;
  identities: IdentityEntry[]; evaluatedAt: string;
};
type Injury = Awaited<ReturnType<typeof verifyLocalInjuryPdf>> | (Awaited<ReturnType<typeof fetchAndVerifyOfficialInjuries>>['games'][number]
  & { sourceOrigin: 'AUTHENTICATED_HTTPS_AT_FETCH'; observedAt: string });

function validatePlan(plan: Plan) {
  const { planSha256, ...unsigned } = plan;
  const scope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games,
    markets: plan.markets, regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
  if (digest(JSON.stringify(unsigned)) !== planSha256 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH'
    || plan.paidAuthorization !== 'NOT_GRANTED' || JSON.stringify(scope) !== JSON.stringify(plan.approvalScope)
    || !Array.isArray(plan.markets) || plan.markets.length < 1 || new Set(plan.markets).size !== plan.markets.length
    || plan.markets.some(market => !(market in markets))
    || JSON.stringify(plan.markets) !== JSON.stringify(Object.keys(markets).filter(market => plan.markets.includes(market)))) {
    throw new Error('FINDER_PLAN_INVALID');
  }
}

async function buildSnapshot(input: FinderInput, injury: Injury) {
  const { planSha256 } = input.plan;
  validatePlan(input.plan);
  if (!Number.isFinite(Date.parse(input.evaluatedAt))) throw new Error('FINDER_PROOF_IDENTITY_INVALID');
  const games = input.plan.games.filter(game => game.gameId === input.game.gameId);
  if (games.length !== 1 || input.game.slateDate !== input.plan.slateDate
    || Date.parse(input.game.startsAt) !== Date.parse(games[0].scheduledStart)
    || !input.game.teams.some(team => team.teamId === input.game.homeTeamId && sameLocalSlateTeam(team.reportName, games[0].home))
    || !input.game.teams.some(team => team.teamId === input.game.awayTeamId && sameLocalSlateTeam(team.reportName, games[0].away))) throw new Error('FINDER_GAME_INVALID');
  const game = games[0];
  const receipt = input.receipt;
  const body = Buffer.from(receipt.bodyBase64, 'base64');
  if (receipt.eventId !== game.eventId || receipt.planSha256 !== planSha256 || receipt.requestPath !== game.path
    || receipt.httpStatus !== 200 || !Number.isSafeInteger(receipt.actualCredits) || receipt.actualCredits < 0
    || receipt.actualCredits > game.expectedCredits || digest(body) !== receipt.bodySha256
    || !Number.isFinite(Date.parse(receipt.observedAt)) || Date.parse(receipt.observedAt) > Date.parse(input.evaluatedAt)) {
    throw new Error('FINDER_RECEIPT_INVALID');
  }
  const payload = JSON.parse(body.toString('utf8'));
  if (payload.id !== game.eventId || payload.sport_key !== 'basketball_nba'
    || !sameLocalSlateTeam(payload.home_team, game.home) || !sameLocalSlateTeam(payload.away_team, game.away)
    || Date.parse(payload.commence_time) !== Date.parse(game.providerStart) || !Array.isArray(payload.bookmakers)) {
    throw new Error('FINDER_RECEIPT_IDENTITY_INVALID');
  }
  if (payload.bookmakers.some((book: { markets?: Array<{ key: string }> }) => !Array.isArray(book.markets)
    || book.markets.some(market => !input.plan.markets.includes(market.key)))) throw new Error('FINDER_MARKET_OUT_OF_SCOPE');
  const candidates = input.candidates.map(entry => {
    if (digest(entry.bytes) !== entry.sha256) throw new Error('FINDER_CANDIDATE_HASH_INVALID');
    const candidate: Candidate = JSON.parse(Buffer.from(entry.bytes).toString('utf8'));
    if (candidate.gameId !== game.gameId || !input.game.teams.some(team => team.teamId === candidate.teamId)
      || resolveIdentity(candidate.playerName, candidate.teamId, input.game.startsAt, input.identities).playerId !== candidate.playerId) {
      throw new Error('FINDER_CANDIDATE_IDENTITY_INVALID');
    }
    return candidate;
  });
  if (new Set(candidates.map(candidate => candidate.playerId)).size !== candidates.length) throw new Error('FINDER_CANDIDATE_IDENTITY_INVALID');
  const cards = [];
  for (const candidate of candidates) {
    for (const [providerMarket, market] of Object.entries(markets)) {
      if (!input.plan.markets.includes(providerMarket)) continue;
      const research = candidate.unpricedMarkets?.[market];
      if (!research) continue;
      const proofInput = Buffer.from(research.proof.inputBase64, 'base64');
      const proofOutput = Buffer.from(research.proof.outputBase64, 'base64');
      if (digest(proofInput) !== research.proof.inputSha256 || digest(proofOutput) !== research.proof.outputSha256) throw new Error('FINDER_PROOF_INVALID');
      const modelInput: NBAProjectionInput = JSON.parse(proofInput.toString('utf8'));
      const modelOutput = JSON.parse(proofOutput.toString('utf8'));
      const sourceTimes = [
        modelInput.quoteTimestamp, modelInput.oppositeQuote?.quoteTimestamp,
        ...(modelInput.researchContext?.evidence ?? []).flatMap(evidence => [evidence.sample?.from, evidence.sample?.to,
          ...evidence.sourceRefs.flatMap(source => [source.fetchedAt, source.publishedAt, source.updatedAt])]),
        ...[...(modelInput.intelligenceSnapshot?.claims ?? []), ...(modelInput.intelligenceSnapshot?.coaching ?? [])]
          .flatMap(({ claim, document }) => [claim.statementAt, claim.reportedAt, claim.reviewedAt,
            claim.speaker?.verifiedAt, claim.speaker?.eventDate, document.publishedAt, document.updatedAt,
            document.firstSeenAt, document.fetchedAt, document.statementAt, document.lastModified]),
        ...(modelInput.intelligenceSnapshot?.changes ?? []).flatMap(change => [change.detectedAt, change.eventAt]),
        modelInput.intelligenceSnapshot?.coverage.lastAttemptAt, modelInput.intelligenceSnapshot?.coverage.lastSuccessAt,
      ].filter(value => value != null);
      if (modelInput.targetGameId !== game.gameId || modelInput.playerId !== candidate.playerId || modelInput.market !== market
        || modelInput.teamId !== candidate.teamId || typeof modelInput.playerName !== 'string'
        || resolveIdentity(modelInput.playerName, candidate.teamId, input.game.startsAt, input.identities).playerId !== candidate.playerId
        || Date.parse(modelInput.targetTipoff) !== Date.parse(game.scheduledStart)
        || !modelInput.evaluatedAt || !Number.isFinite(Date.parse(modelInput.evaluatedAt))
        || Date.parse(modelInput.evaluatedAt) > Date.parse(input.evaluatedAt)
        || Date.parse(modelInput.evaluatedAt) >= Date.parse(game.scheduledStart) || modelInput.gameCompleted === true
        || !Array.isArray(modelInput.observations) || modelInput.observations.some(observation =>
          !Number.isFinite(Date.parse(observation.log.date)) || Date.parse(observation.log.date) > Date.parse(modelInput.evaluatedAt!))
        || sourceTimes.some(value => !Number.isFinite(Date.parse(value)) || Date.parse(value) > Date.parse(modelInput.evaluatedAt!))
        || (modelInput.researchContext && (!Number.isFinite(Date.parse(modelInput.researchContext.asOf))
          || Date.parse(modelInput.researchContext.asOf) > Date.parse(modelInput.evaluatedAt)))
        || (modelInput.intelligenceSnapshot && (!Number.isFinite(Date.parse(modelInput.intelligenceSnapshot.asOf))
          || Date.parse(modelInput.intelligenceSnapshot.asOf) > Date.parse(modelInput.evaluatedAt)))) throw new Error('FINDER_PROOF_IDENTITY_INVALID');
      const replayInput = modelInput;
      let replay;
      try { replay = predictNBAMarket(replayInput); } catch { throw new Error('FINDER_PROOF_INVALID'); }
      if (!isDeepStrictEqual(replay, modelOutput) || !isDeepStrictEqual(replay, research.output)) throw new Error('FINDER_PROOF_INVALID');
      const lines = new Map<number, Array<{ book: string; bookKey: string; side: string; price: number; lastUpdated: string | null }>>();
      for (const book of payload.bookmakers) {
        if (typeof book.key !== 'string' || typeof book.title !== 'string' || !Array.isArray(book.markets)) throw new Error('FINDER_QUOTE_INVALID');
        for (const quoteMarket of book.markets.filter((item: { key: string }) => item.key === providerMarket)) {
          if (!Array.isArray(quoteMarket.outcomes)) throw new Error('FINDER_QUOTE_INVALID');
          for (const quote of quoteMarket.outcomes) {
            if (typeof quote.description !== 'string' || !['Over', 'Under'].includes(quote.name)
              || !Number.isFinite(quote.point) || !Number.isSafeInteger(quote.price) || Math.abs(quote.price) < 100) continue;
            const matches = input.game.teams.map(team => resolveIdentity(quote.description, team.teamId, input.game.startsAt, input.identities).playerId).filter(id => id !== null);
            if (matches.length !== 1 || matches[0] !== candidate.playerId) continue;
            const line = lines.get(quote.point) ?? [];
            const updated = typeof quoteMarket.last_update === 'string' ? Date.parse(quoteMarket.last_update) : NaN;
            line.push({ book: book.title, bookKey: book.key, side: quote.name, price: quote.price,
              lastUpdated: Number.isFinite(updated) && updated <= Date.parse(receipt.observedAt) ? quoteMarket.last_update : null });
            lines.set(quote.point, line);
          }
        }
      }
      if (!lines.size) continue;
      const officialAvailability = 'observedAt' in injury
        ? { status: 'UNKNOWN_BINDING_UNVERIFIED', binding: 'UNVERIFIED', reportAuthentication: 'AUTHENTICATED_HTTPS_AT_FETCH',
          observedAt: injury.observedAt,
          validUntil: new Date(Math.min(Date.parse(injury.reportTime) + 6 * 60 * 60 * 1000,
            Date.parse(game.scheduledStart), Date.parse(game.providerStart))).toISOString(),
          sourceSha256: injury.sourceSha256, sourceUrl: injury.sourceUrl, reportTime: injury.reportTime, sourceOrigin: injury.sourceOrigin }
        : { status: 'UNKNOWN_UNVERIFIED_SOURCE', binding: 'UNVERIFIED', reportAuthentication: 'UNVERIFIED',
          validUntil: new Date(Math.min(Date.parse(game.scheduledStart), Date.parse(game.providerStart))).toISOString(), sourceSha256: injury.sourceSha256,
          sourceUrl: injury.sourceUrl, reportTime: injury.reportTime, sourceOrigin: injury.sourceOrigin };
      cards.push({ gameId: game.gameId, matchup: `${game.away} at ${game.home}`, providerEventId: game.eventId,
        playerId: candidate.playerId, player: candidate.playerName, teamId: candidate.teamId, market,
        identityBinding: 'UNVERIFIED', projection: null, lineMenu: [...lines].map(([line, quotes]) => ({ line, quotes })),
        officialAvailability,
        recomputation: { status: 'HOLD_UNVERIFIED_PLAYER_BINDING', modelVersion: replay.modelVersion, proofInputSha256: research.proof.inputSha256,
          proofOutputSha256: research.proof.outputSha256, evaluatedAt: new Date(input.evaluatedAt).toISOString() },
        rankingStatus: 'HOLD_AVAILABILITY_UNKNOWN', qualification: 'RESEARCH_ONLY_NO_PROBABILITY_OR_EV',
        receipt: { bodySha256: receipt.bodySha256, observedAt: receipt.observedAt, eventId: receipt.eventId,
          sourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED' },
        researchSourceOrigin: 'LOCALLY_SUPPLIED_UNVERIFIED' });
    }
  }
  return { version: 1, planSha256, slateDate: input.plan.slateDate, generatedAt: input.evaluatedAt,
    snapshotStatus: 'ACTIVE_SNAPSHOT', cardsSha256: digest(JSON.stringify(cards)), cards };
}

export async function buildLocalReceiptFinderSnapshot(input: FinderInput & { pdf: Uint8Array; pdfSha256: string; pdfUrl: string }) {
  validatePlan(input.plan);
  const injury = await verifyLocalInjuryPdf({ bytes: input.pdf, expectedSha256: input.pdfSha256,
    sourceUrl: input.pdfUrl, evaluatedAt: input.evaluatedAt, game: input.game, identities: input.identities });
  return buildSnapshot(input, injury);
}

export async function buildOfficialReceiptFinderSlate(input: { plan: Plan; sourceUrl: string; identities: IdentityEntry[];
  games: Array<{ game: InjuryGame; receipt: Receipt; candidates: Array<{ bytes: Uint8Array; sha256: string }> }> }) {
  validatePlan(input.plan);
  const planned = input.plan.games.map(game => game.gameId);
  const supplied = input.games.map(entry => entry.game.gameId);
  if (!planned.length || new Set(planned).size !== planned.length || new Set(supplied).size !== supplied.length
    || planned.length !== supplied.length || planned.some(gameId => !supplied.includes(gameId))) throw new Error('FINDER_SLATE_INCOMPLETE');
  const report = await fetchAndVerifyOfficialInjuries({ sourceUrl: input.sourceUrl,
    games: input.games.map(entry => entry.game), identities: input.identities });
  const snapshots = [];
  for (const entry of input.games) {
    const injury = report.games.find(game => game.gameId === entry.game.gameId);
    if (!injury) throw new Error('FINDER_SLATE_INCOMPLETE');
    snapshots.push(await buildSnapshot({ ...entry, plan: input.plan, identities: input.identities, evaluatedAt: report.evaluatedAt },
      { ...injury, sourceOrigin: report.sourceOrigin, observedAt: report.observedAt }));
  }
  const generatedAt = new Date().toISOString();
  if (Date.parse(generatedAt) < Date.parse(report.evaluatedAt) || report.games.some(game =>
    Date.parse(generatedAt) - Date.parse(game.reportTime) >= 6 * 60 * 60 * 1000
    || Date.parse(generatedAt) >= Date.parse(input.games.find(entry => entry.game.gameId === game.gameId)!.game.startsAt))) {
    throw new Error('INJURY_PDF_STALE_OR_WRONG_DATE');
  }
  const cards = snapshots.flatMap(snapshot => snapshot.cards);
  return { version: 1, planSha256: input.plan.planSha256, slateDate: input.plan.slateDate, generatedAt,
    snapshotStatus: 'ACTIVE_SNAPSHOT', coverage: { status: 'ALL_PLANNED_GAMES_PROCESSED', plannedGames: planned.length,
      excluded: input.plan.excluded, games: snapshots.map((snapshot, index) => ({ gameId: input.games[index].game.gameId, cards: snapshot.cards.length })) },
    cardsSha256: digest(JSON.stringify(cards)), cards };
}