import { register } from 'node:module';
import { createHash } from 'node:crypto';
import { constants, closeSync, fsyncSync, lstatSync, openSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';

register('./nba-v1-forward-loader.mjs', import.meta.url);
register(`data:text/javascript,${encodeURIComponent(`
  export function load(url, context, nextLoad) {
    return nextLoad(url, url.endsWith('.json')
      ? { ...context, importAttributes: { ...context.importAttributes, type: 'json' } } : context);
  }
`)}`, import.meta.url);

const options = new Map();
let mode;
for (const argument of process.argv.slice(2)) {
  if (['--collect-free', '--build-packet', '--verify-free'].includes(argument) && !mode) { mode = argument; continue; }
  const match = /^(--root|--date|--game-id|--player-id|--provider-tipoff|--provider-event|--manifest-hash|--input)=(.+)$/.exec(argument);
  if (!match || options.has(match[1])) throw new Error('V1_PRODUCER_ARGUMENTS_INVALID');
  options.set(match[1], match[2]);
}
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const transport = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (mode !== '--collect-free' || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash
    || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
    || init?.method && init.method !== 'GET') throw new Error('V1_PRODUCER_NETWORK_DENIED');
  return transport(url, { ...init, redirect: 'error' });
};

try {
  if (!mode || !isAbsolute(options.get('--root') ?? '') || !/^[a-f0-9]{64}$/.test(options.get('--manifest-hash') ?? '')) {
    throw new Error('V1_PRODUCER_ARGUMENTS_INVALID');
  }
  const root = resolve(options.get('--root'));
  let directory = sep;
  for (const part of root.split(sep).filter(Boolean)) {
    directory = join(directory, part);
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('V1_PRODUCER_DIRECTORY_INVALID');
  }
  const privateRoot = lstatSync(root);
  if (privateRoot.uid !== process.getuid() || (privateRoot.mode & 0o077) !== 0) throw new Error('V1_PRODUCER_DIRECTORY_NOT_PRIVATE');
  const { V1ForwardStore, readForwardJSON } = await import('../lib/nba/prediction/v1ForwardStore.ts');
  const { requireV1SchedulerRegistration } = await import('../lib/nba/prediction/v1SchedulerRegistration.ts');
  const { produceV1ESPNPacket, requireExactV1EventTime } = await import('../lib/nba/prediction/v1ESPNPacketProducer.ts');
  const { normalizeSummary, normalizeScheduleEvent, normalizeInjuries, list, record } = await import('../lib/nba/context/normalize.ts');
  const receiptRoot = join(root, 'receipts');
  const store = new V1ForwardStore(join(root, 'store'), receiptRoot);
  store.manifest(options.get('--manifest-hash'));
  const persist = (path, value) => {
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > 16 * 1024 * 1024) throw new Error('V1_PRODUCER_FILE_TOO_LARGE');
    const parent = join(receiptRoot, path.split('/').slice(0, -1).join('/'));
    const stat = lstatSync(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
      throw new Error('V1_PRODUCER_DIRECTORY_NOT_PRIVATE');
    }
    const descriptor = openSync(join(receiptRoot, path), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
    try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); } finally { closeSync(descriptor); }
    const parentDescriptor = openSync(parent, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(parentDescriptor); } finally { closeSync(parentDescriptor); }
  };
  if (mode === '--verify-free') {
    const bundle = readForwardJSON(receiptRoot, options.get('--input'));
    for (const raw of bundle.rawSources) {
      const url = new URL(raw.url);
      if (url.protocol !== 'https:' || !['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname)
        || url.username || url.password || url.port || url.hash || !Number.isFinite(Date.parse(raw.observedAt))
        || Date.parse(raw.observedAt) > Date.now() || sha(raw.body) !== raw.sha256) throw new Error('V1_PRODUCER_SOURCE_INVALID');
    }
    const targetEvents = list(JSON.parse(bundle.schedule.body).events).filter(event => event.id === bundle.gameId);
    const reference = raw => ({ id: raw.sha256, provider: 'ESPN', url: raw.url, recordId: null, publishedAt: null,
      updatedAt: null, fetchedAt: raw.observedAt, freshness: 'UNKNOWN' });
    const target = targetEvents.length === 1 ? normalizeScheduleEvent(targetEvents[0], reference(bundle.schedule)) : null;
    if (!target || target.completed || target.phase !== 'REGULAR') throw new Error('V1_PRODUCER_SCHEDULE_INVALID');
    let timing = 'EXACT';
    try { requireExactV1EventTime(target.startsAt, bundle.providerTipoff); } catch { timing = 'UNRESOLVED_CONFLICT'; }
    const teamId = Number(record(JSON.parse(bundle.profile.body).athlete).team?.id);
    const availability = normalizeInjuries(JSON.parse(bundle.injuries.body), reference(bundle.injuries))
      .filter(row => row.playerId === bundle.playerId && row.teamId === teamId);
    const games = bundle.summaries.map(raw => normalizeSummary(JSON.parse(raw.body), reference(raw)));
    const usable = games.filter(game => {
      const players = game?.teams.filter(team => team.teamId === teamId).flatMap(team => team.players)
        .filter(player => player.playerId === bundle.playerId) ?? [];
      return game?.completed && game.phase === target.phase && game.seasonId === target.seasonId
        && players.length === 1 && players[0].didNotPlay === false && players[0].stats.minutes > 0
        && ['points', 'rebounds', 'assists'].every(key => Number.isSafeInteger(players[0].stats[key]) && players[0].stats[key] >= 0);
    });
    if (new Set(usable.map(game => game.gameId)).size !== usable.length || usable.length !== bundle.usableFinalGames) {
      throw new Error('V1_PRODUCER_FINAL_HISTORY_INVALID');
    }
    console.log(JSON.stringify({ status: 'REAL_FREE_RECEIPTS_REPLAYED_PACKET_BLOCKED', gameId: target.gameId,
      playerId: bundle.playerId, tipoff: target.startsAt, timing,
      explicitAvailability: availability.length === 1 ? availability[0].status : 'NOT_REPORTED',
      usableFinalGames: usable.length, originalBodyHashesVerified: bundle.rawSources.length,
      registrationVerified: true, collectionWindowOpen: Date.now() >= Date.parse(store.manifest(options.get('--manifest-hash')).registration.windowStart),
      quoteStatus: bundle.quoteStatus, networkRequests: 0, writes: 0, paidRequests: 0, predictionCaptured: false, publishable: false }));
  } else if (mode === '--build-packet') {
    requireV1SchedulerRegistration(store, options.get('--manifest-hash'), new Date());
    const input = readForwardJSON(receiptRoot, options.get('--input'));
    if (input.manifestHash !== options.get('--manifest-hash')) throw new Error('V1_PRODUCER_REGISTRATION_MISMATCH');
    const output = produceV1ESPNPacket(input);
    for (const [path, value] of Object.entries(output.receipts)) persist(path, value);
    persist(`sources/${sha(JSON.stringify(output.rawSources))}.json`, output.rawSources);
    const prediction = store.check(output.packet.forward);
    if (prediction.status !== 'PROVISIONAL_RESEARCH') throw new Error('V1_PRODUCER_MODEL_BLOCKED');
    persist(`forward-packets/${input.snapshot.predictionId}.json`, output.packet);
    console.log(JSON.stringify({ status: 'PACKET_CHECKED_RESEARCH_ONLY', predictionCaptured: false,
      publishable: false, paidRequests: 0 }));
  } else {
    if (options.has('--input') || !/^\d{4}-\d{2}-\d{2}$/.test(options.get('--date') ?? '')
      || !/^\d+$/.test(options.get('--game-id') ?? '') || !/^\d+$/.test(options.get('--player-id') ?? '')
      || !/^[a-f0-9]{32}$/.test(options.get('--provider-event') ?? '')) throw new Error('V1_PRODUCER_ARGUMENTS_INVALID');
    let requests = 0;
    const rawSources = [];
    const read = async url => {
      if (++requests > 24) throw new Error('V1_PRODUCER_FREE_REQUEST_LIMIT');
      const response = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) throw new Error('V1_PRODUCER_ESPN_UNAVAILABLE');
      const body = await response.text();
      if (Buffer.byteLength(body) > 16 * 1024 * 1024) throw new Error('V1_PRODUCER_FILE_TOO_LARGE');
      const raw = { url, body, observedAt: new Date().toISOString(), sha256: sha(body) };
      const data = JSON.parse(body);
      rawSources.push(raw);
      return { raw, data, reference: { id: raw.sha256, provider: 'ESPN', url, recordId: null, publishedAt: null,
        updatedAt: null, fetchedAt: raw.observedAt, freshness: 'UNKNOWN' } };
    };
    const base = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
    const scoreboard = await read(`${base}/scoreboard?dates=${options.get('--date').replaceAll('-', '')}`);
    const events = list(scoreboard.data.events).filter(event => event.id === options.get('--game-id'));
    if (events.length !== 1) throw new Error('V1_PRODUCER_SCHEDULE_AMBIGUOUS');
    const target = normalizeScheduleEvent(events[0], scoreboard.reference);
    if (!target || target.completed || target.phase !== 'REGULAR' || !target.seasonId
      || Date.now() >= Date.parse(target.startsAt) - 3600000) throw new Error('V1_PRODUCER_CUTOFF_CLOSED');
    let timing = 'EXACT';
    try { requireExactV1EventTime(target.startsAt, options.get('--provider-tipoff')); } catch { timing = 'UNRESOLVED_CONFLICT'; }
    const profile = await read(`https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${options.get('--player-id')}`);
    const athlete = record(profile.data.athlete);
    const teamId = Number(record(athlete.team).id);
    const playerId = Number(options.get('--player-id'));
    if (Number(athlete.id) !== playerId || ![target.homeTeamId, target.awayTeamId].includes(teamId)) throw new Error('V1_PRODUCER_PROFILE_INVALID');
    const rosters = await Promise.all([target.homeTeamId, target.awayTeamId].map(id => read(`${base}/teams/${id}/roster`)));
    const matches = rosters.flatMap(roster => list(roster.data.athletes).filter(row => Number(row.id) === playerId
      || row.fullName === athlete.fullName).map(row => ({ row, teamId: Number(roster.data.team?.id) })));
    if (matches.length !== 1 || Number(matches[0].row.id) !== playerId || matches[0].row.fullName !== athlete.fullName
      || matches[0].teamId !== teamId) throw new Error('V1_PRODUCER_ROSTER_INVALID');
    const injuries = await read(`${base}/injuries`);
    const availability = normalizeInjuries(injuries.data, injuries.reference).filter(row => row.playerId === playerId && row.teamId === teamId);
    const historySchedule = await read(`${base}/teams/${teamId}/schedule?season=${target.seasonId}&seasontype=2`);
    const selected = list(historySchedule.data.events).map(event => normalizeScheduleEvent(event, historySchedule.reference))
      .filter(game => game && game.completed && game.phase === target.phase && game.seasonId === target.seasonId
        && game.gameId !== target.gameId && Date.parse(game.startsAt) < Date.now()).slice(-16);
    const summaries = [];
    let usable = 0;
    for (const game of selected) {
      const summary = await read(`${base}/summary?event=${game.gameId}`);
      summaries.push(summary.raw);
      const parsed = normalizeSummary(summary.data, summary.reference);
      const players = parsed?.teams.filter(team => team.teamId === teamId).flatMap(team => team.players).filter(player => player.playerId === playerId) ?? [];
      if (parsed?.completed && parsed.phase === target.phase && parsed.seasonId === target.seasonId
        && parsed.gameId === game.gameId && players.length === 1 && players[0].didNotPlay === false
        && players[0].stats.minutes > 0 && ['points', 'rebounds', 'assists'].every(key => Number.isSafeInteger(players[0].stats[key])
          && players[0].stats[key] >= 0)) usable++;
    }
    const bundle = { collectedAt: new Date().toISOString(), gameId: target.gameId, playerId, player: athlete.fullName,
      tipoff: target.startsAt, providerEventId: options.get('--provider-event'), providerTipoff: options.get('--provider-tipoff'),
      providerMappingMeaning: 'CALLER_SUPPLIED_CACHED_MAPPING_NOT_ORIGINAL_QUOTE_PROOF', timing,
      schedule: scoreboard.raw, roster: rosters.find(roster => Number(roster.data.team?.id) === teamId).raw,
      profile: profile.raw, injuries: injuries.raw, summaries, rawSources,
      explicitAvailability: availability.length === 1 ? availability[0].status : 'NOT_REPORTED', usableFinalGames: usable,
      quoteStatus: 'NOT_SUPPLIED', predictionCaptured: false, publishable: false };
    const path = `sources/free-${sha(JSON.stringify(bundle))}.json`;
    persist(path, bundle);
    console.log(JSON.stringify({ status: 'FREE_SOURCES_COLLECTED_PACKET_BLOCKED', evidencePath: path,
      checkedAt: bundle.collectedAt, gameId: target.gameId, playerId, player: athlete.fullName, tipoff: target.startsAt,
      timing, explicitAvailability: bundle.explicitAvailability, usableFinalGames: usable, quoteStatus: 'NOT_SUPPLIED',
      freeESPNRequests: requests, paidRequests: 0, predictionCaptured: false, publishable: false }));
  }
} catch (error) {
  console.error(JSON.stringify({ status: 'BLOCKED_REVIEW_BEFORE_RETRY', reason: /^V1_PRODUCER_[A-Z_]+$/.test(error.message)
    ? error.message : 'V1_PRODUCER_EVIDENCE_OR_REGISTRATION_REJECTED', paidRequests: 0, predictionCaptured: false, publishable: false }));
  process.exitCode = 1;
} finally { globalThis.fetch = transport; }