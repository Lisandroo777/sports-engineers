const markets = { points: 'player_points', rebounds: 'player_rebounds', assists: 'player_assists', '3pm': 'player_threes',
  blocks: 'player_blocks', steals: 'player_steals', turnovers: 'player_turnovers', pra: 'player_points_rebounds_assists',
  pr: 'player_points_rebounds', pa: 'player_points_assists', ra: 'player_rebounds_assists' };
const parsedSources = new WeakMap();

export function assessNBAV1Prospective({ candidate, game, receipt, publicSources, capturedAt }) {
  if (candidate?.historicalReplay === true || candidate?.prospectivePrediction === false) {
    return { eligible: false, reasons: ['HISTORICAL_REPLAY_NOT_PROSPECTIVE'] };
  }
  const reasons = [];
  const input = candidate?.nbaProjectionInput;
  const output = candidate?.nbaPrediction;
  const evaluated = Date.parse(input?.evaluatedAt ?? '');
  const captured = Date.parse(capturedAt ?? '');
  const tipoff = Date.parse(game?.scheduledStart ?? '');
  const received = Date.parse(receipt?.observedAt ?? '');
  const quoted = Date.parse(input?.quoteTimestamp ?? '');
  if (!input || !output || output.modelVersion !== 'NBA_MODEL_V1' || output.validationStatus !== 'UNVALIDATED'
    || candidate.gameId !== game?.gameId || candidate.eventId !== game?.eventId || input.targetGameId !== game?.gameId
    || input.playerId !== candidate.playerId || input.teamId !== candidate.teamId || input.market !== candidate.market
    || input.line !== candidate.line || input.direction !== candidate.side || input.americanOdds !== candidate.oddsAmerican
    || input.sportsbook !== candidate.book || Date.parse(input.targetTipoff ?? '') !== tipoff
    || output.playerId !== candidate.playerId || output.market !== candidate.market || output.evaluatedAt !== input.evaluatedAt) reasons.push('MODEL_IDENTITY_MISMATCH');
  if (![evaluated, captured, tipoff, received, quoted].every(Number.isFinite) || quoted > received || received > evaluated
    || evaluated > captured || captured >= tipoff || evaluated >= tipoff || evaluated - quoted > 300000) reasons.push('PREGAME_CHRONOLOGY_UNVERIFIED');
  const books = receipt?.data?.bookmakers ?? [];
  const matchingQuote = books.some(book => book.title === candidate?.book && (book.markets ?? []).some(market => market.key === markets[candidate.market]
    &&
    Date.parse(market.last_update ?? '') === quoted && (market.outcomes ?? []).some(outcome =>
      outcome.description === candidate.playerName && outcome.name?.toLowerCase() === candidate.side
      && outcome.point === candidate.line && outcome.price === candidate.oddsAmerican)));
  if (!matchingQuote || receipt?.eventId !== game?.eventId || receipt?.data?.id !== game?.eventId
    || receipt?.data?.sport_key !== 'basketball_nba' || Date.parse(receipt?.data?.commence_time ?? '') !== Date.parse(game?.providerStart ?? '')) {
    reasons.push('QUOTE_PROVENANCE_UNVERIFIED');
  }
  const playerHistory = (publicSources?.responses ?? []).some(source => {
    const observed = Date.parse(source.observedAt ?? '');
    return source.url === `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${candidate?.playerId}/gamelog`
      && /^[a-f0-9]{64}$/.test(source.sha256 ?? '') && Number.isFinite(observed) && observed <= evaluated;
  });
  if (!playerHistory || !Array.isArray(input?.observations) || !input.observations.length
    || input.observations.some(observation => !Number.isFinite(Date.parse(observation.log?.date ?? ''))
      || Date.parse(observation.log.date) >= evaluated || observation.log.gameId === game?.gameId)) reasons.push('HISTORY_PROVENANCE_UNVERIFIED');
  const timely = source => {
    const time = Date.parse(source.observedAt ?? '');
    return Number.isFinite(time) && time <= evaluated && /^[a-f0-9]{64}$/.test(source.sha256 ?? '');
  };
  const parsed = source => {
    if (!parsedSources.has(source)) {
      try { parsedSources.set(source, JSON.parse(Buffer.from(source.bodyBase64, 'base64').toString('utf8'))); }
      catch { parsedSources.set(source, null); }
    }
    return parsedSources.get(source);
  };
  const responses = (publicSources?.responses ?? []).filter(timely);
  const profile = responses.find(source => source.url === `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${candidate?.playerId}`);
  const roster = responses.find(source => source.url === `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${candidate?.teamId}/roster`);
  const player = profile && parsed(profile)?.athlete;
  const rosterData = roster && parsed(roster);
  const rosterMatches = (rosterData?.athletes ?? []).filter(item => Number(item.id) === candidate?.playerId
    && (item.fullName ?? item.displayName) === candidate?.playerName);
  if (!player || Number(player.id) !== candidate?.playerId || (player.fullName ?? player.displayName) !== candidate?.playerName
    || Number(player.team?.id) !== candidate?.teamId || rosterData?.team?.id !== String(candidate?.teamId) || rosterMatches.length !== 1) {
    reasons.push('PLAYER_IDENTITY_UNVERIFIED');
  }
  const schedule = responses.filter(source => source.url.startsWith('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?'))
    .some(source => (parsed(source)?.events ?? []).some(event => event.id === game?.gameId
      && Date.parse(event.date ?? '') === tipoff && event.status?.type?.state === 'pre' && event.status.type.completed === false
      && (event.competitions?.[0]?.competitors ?? []).some(team => team.homeAway === 'home' && team.team?.displayName === game.home)
      && (event.competitions?.[0]?.competitors ?? []).some(team => team.homeAway === 'away' && team.team?.displayName === game.away)));
  if (!schedule) reasons.push('SCHEDULE_IDENTITY_UNVERIFIED');
  const historySource = responses.find(source => source.url === `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${candidate?.playerId}/gamelog`);
  const history = historySource && parsed(historySource);
  const sourceRows = new Map();
  for (const season of history?.seasonTypes ?? []) for (const category of season.categories ?? []) {
    if (category.type !== 'event') continue;
    for (const item of category.events ?? []) {
      const event = history.events?.[item.eventId];
      if (!event || !Array.isArray(item.stats) || !Array.isArray(history.names)) continue;
      const stats = {};
      for (const [index, raw] of item.stats.entries()) {
        const key = history.names[index];
        if (typeof key !== 'string' || typeof raw !== 'string') continue;
        if (key === 'minutes' && /^\d+:\d{2}$/.test(raw)) {
          const [minutes, seconds] = raw.split(':').map(Number);
          if (seconds < 60) stats[key] = minutes + seconds / 60;
        } else if (key.includes('-') && /^\d+-\d+$/.test(raw)) {
          const names = key.split('-');
          const values = raw.split('-').map(Number);
          stats[key] = values[0];
          if (names.length === 2) { stats[names[0]] = values[0]; stats[names[1]] = values[1]; }
        } else if (raw.trim() && Number.isFinite(Number(raw))) stats[key] = Number(raw);
      }
      sourceRows.set(item.eventId, { event, stats });
    }
  }
  if (!history || (input?.observations ?? []).some(({ log }) => {
    const row = sourceRows.get(log?.gameId);
    return !row || Date.parse(row.event.gameDate ?? '') !== Date.parse(log.date ?? '') || row.event.gameResult !== log.result
      || !log.stats || Object.entries(log.stats).some(([key, value]) => !Number.isFinite(value) || row.stats[key] !== value);
  })) reasons.push('HISTORY_OBSERVATIONS_UNVERIFIED');
  if (input?.officialInjuryProvenance) {
    const official = input.officialInjuryProvenance;
    const reported = Date.parse(official.report?.publishedAt ?? '');
    const fetched = Date.parse(official.report?.fetchedAt ?? '');
    const rosterAt = Date.parse(official.identity?.fetchedAt ?? '');
    const pdf = (publicSources?.officialReports ?? []).find(item => item.source?.recordId === official.report?.recordId
      && item.source?.url === official.report?.url && item.source?.fetchedAt === official.report?.fetchedAt);
    if (official.gameId !== game?.gameId || official.playerId !== candidate?.playerId || official.teamId !== candidate?.teamId
      || Date.parse(official.tipoff ?? '') !== tipoff || ![reported, fetched, rosterAt].every(Number.isFinite)
      || reported > fetched || fetched > evaluated || rosterAt > evaluated || evaluated - reported >= 6 * 3600000
      || !pdf || typeof pdf.bodyBase64 !== 'string') reasons.push('OFFICIAL_INJURY_PROVENANCE_UNVERIFIED');
  }
  if (input?.researchContext) {
    const context = input.researchContext;
    const asOf = Date.parse(context.asOf ?? '');
    if (context.gameId !== game?.gameId || context.playerId !== candidate?.playerId || context.teamId !== candidate?.teamId
      || !Number.isFinite(asOf) || asOf > evaluated || (context.evidence ?? []).some(entry => (entry.sourceRefs ?? [])
        .some(source => !Number.isFinite(Date.parse(source.fetchedAt ?? '')) || Date.parse(source.fetchedAt) > evaluated
          || !(publicSources?.responses ?? []).some(saved => saved.url === source.url
            && Date.parse(saved.observedAt ?? '') <= Date.parse(source.fetchedAt))
            && !(publicSources?.officialReports ?? []).some(saved => saved.source?.url === source.url
              && saved.source?.recordId === source.recordId && saved.source?.fetchedAt === source.fetchedAt)))) {
      reasons.push('CONTEXT_PROVENANCE_UNVERIFIED');
    }
  }
  if (input?.intelligenceSnapshot && ((input.intelligenceSnapshot.claims ?? []).length > 0
    || (input.intelligenceSnapshot.coaching ?? []).length > 0 || (input.intelligenceSnapshot.changes ?? []).length > 0)) {
    reasons.push('INTELLIGENCE_ARCHIVE_NOT_VERIFIED');
  }
  if (!output?.probabilities || !Number.isFinite(output.probabilities[candidate?.side]) || !Number.isFinite(output.expectedValuePercent)) {
    reasons.push('MODEL_OUTPUT_UNAVAILABLE');
  }
  return { eligible: reasons.length === 0, reasons };
}