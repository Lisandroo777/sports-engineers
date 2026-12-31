import { createHash } from 'node:crypto';
import { closeSync, constants, fsyncSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const slateDate = process.argv[2] ?? new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
if (!/^\d{4}-\d{2}-\d{2}$/.test(slateDate) || !Number.isFinite(Date.parse(`${slateDate}T00:00:00Z`))) {
  throw new Error('NBA_PUBLIC_RESEARCH_DATE_INVALID');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const games = [
  { gameId: '0022600064', matchup: 'MIA@NYK' }, { gameId: '0022600065', matchup: 'MIL@DET' },
  { gameId: '0022600066', matchup: 'PHI@IND' }, { gameId: '0022600067', matchup: 'BKN@TOR' },
  { gameId: '0022600068', matchup: 'ATL@BOS' }, { gameId: '0022600069', matchup: 'MEM@MIN' },
  { gameId: '0022600070', matchup: 'DAL@PHX' }, { gameId: '0022600071', matchup: 'LAL@SAS' },
  { gameId: '0022600072', matchup: 'DEN@UTA' }, { gameId: '0022600073', matchup: 'NOP@LAC' },
  { gameId: '0022600074', matchup: 'GSW@POR' },
];
const espnAbbreviationAliases = { NY: 'NYK', SA: 'SAS', UTAH: 'UTA', NO: 'NOP', GS: 'GSW' };
const sourceSpecs = [
  { name: 'official-injury-index.html', url: 'https://www.nba.com/players/injury-report', maxBytes: 2_000_000 },
  { name: 'projected-lineups.html', url: 'https://www.nba.com/players/todays-lineups', maxBytes: 2_000_000 },
  { name: 'espn-scoreboard.json', url: `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${slateDate.replaceAll('-', '')}`, maxBytes: 2_000_000 },
  ...games.map(game => ({ name: `preview-${game.gameId}.html`, url: `https://www.nba.com/game/${game.matchup.toLowerCase().replace('@', '-vs-')}-${game.gameId}`, maxBytes: 2_000_000 })),
];

async function fetchBounded(spec) {
  const url = new URL(spec.url);
  const officialInjuryPdf = url.hostname === 'ak-static.cms.nba.com' && !url.search && !url.hash
    && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(AM|PM)\.pdf$/.test(url.pathname);
  if (url.protocol !== 'https:' || (!['www.nba.com', 'site.api.espn.com'].includes(url.hostname) && !officialInjuryPdf)) {
    throw new Error('NBA_PUBLIC_SOURCE_HOST_REJECTED');
  }
  const fetchedAt = new Date().toISOString();
  const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { accept: spec.name.endsWith('.json') ? 'application/json' : 'text/html' } });
  if (!response.ok || response.redirected || !response.body) throw new Error(`NBA_PUBLIC_SOURCE_HTTP_${response.status}`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > spec.maxBytes) { await response.body.cancel(); throw new Error('NBA_PUBLIC_SOURCE_TOO_LARGE'); }
    chunks.push(bytes);
  }
  const bytes = Buffer.concat(chunks);
  if (!bytes.length) throw new Error('NBA_PUBLIC_SOURCE_EMPTY');
  return { bytes, receipt: { url: url.href, fetchedAt, status: response.status,
    contentType: response.headers.get('content-type'), byteLength: bytes.length, sha256: digest(bytes) } };
}

function saveExclusive(directory, name, bytes) {
  const fd = openSync(path.join(directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = writeSync(fd, bytes, offset, bytes.length - offset);
      if (written <= 0) throw new Error('NBA_PUBLIC_ARCHIVE_WRITE_FAILED');
      offset += written;
    }
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

function officialPreview(bytes) {
  const html = Buffer.from(bytes).toString('utf8');
  const marker = 'id="__NEXT_DATA__"';
  const markerIndex = html.indexOf(marker);
  const payloadStart = markerIndex < 0 ? -1 : html.indexOf('>', markerIndex) + 1;
  const payloadEnd = payloadStart < 0 ? -1 : html.indexOf('</script>', payloadStart);
  if (payloadStart < 1 || payloadEnd <= payloadStart) return null;
  try {
    const data = JSON.parse(html.slice(payloadStart, payloadEnd));
    const story = data?.props?.pageProps?.story;
    const content = Array.isArray(story?.content) ? story.content.filter(text => typeof text === 'string') : [];
    return { headline: story?.header?.headline ?? data?.props?.pageProps?.headline ?? null,
      publishedAt: story?.date ?? null, byline: story?.header?.byline || null,
      paragraphs: content.slice(0, 16).map(text => text.slice(0, 1200)) };
  } catch { return null; }
}

const outputParent = path.join(root, '.cache', 'nba-public-research', slateDate);
mkdirSync(outputParent, { recursive: true, mode: 0o700 });
if (realpathSync(outputParent) !== outputParent) throw new Error('NBA_PUBLIC_ARCHIVE_PATH_UNSAFE');
const observedAt = new Date().toISOString();
const output = path.join(outputParent, observedAt.replaceAll(':', '-'));
mkdirSync(output, { mode: 0o700 });

try {
  const sourceResults = new Map();
  const receipts = [];
  const sourceFailures = [];
  for (const spec of sourceSpecs) {
    try {
      const result = await fetchBounded(spec);
      saveExclusive(output, spec.name, result.bytes);
      sourceResults.set(spec.name, result.bytes);
      receipts.push({ file: spec.name, ...result.receipt });
    } catch (error) {
      if (spec.name.startsWith('preview-')) {
        sourceFailures.push({ file: spec.name, reason: 'PUBLIC_PREVIEW_UNAVAILABLE' });
        continue;
      }
      throw error;
    }
  }

  const indexHtml = sourceResults.get('official-injury-index.html').toString('utf8');
  const linkedReports = [...new Set(indexHtml.match(/https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(?:AM|PM)\.pdf/g) ?? [])];
  const latest = linkedReports.map(url => {
    const match = /Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/.exec(url);
    if (!match || match[1] !== slateDate) return null;
    const hours = Number(match[2]) % 12 + (match[4] === 'PM' ? 12 : 0);
    const eastern = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
      .formatToParts(new Date(`${match[1]}T${String(hours).padStart(2, '0')}:${match[3]}:00Z`))
      .find(part => part.type === 'timeZoneName')?.value;
    const offset = Number(eastern?.replace('GMT', ''));
    const reportedAt = Date.parse(`${match[1]}T${String(hours).padStart(2, '0')}:${match[3]}:00Z`) - offset * 3_600_000;
    return Number.isFinite(reportedAt) && reportedAt <= Date.parse(observedAt) ? { url, reportedAt } : null;
  }).filter(Boolean).sort((left, right) => right.reportedAt - left.reportedAt)[0];
  if (!latest) throw new Error('NBA_PUBLIC_OFFICIAL_INJURY_REPORT_NOT_FOUND');

  const report = await fetchBounded({ name: 'official-injury-report.pdf', url: latest.url, maxBytes: 5_000_000 });
  saveExclusive(output, 'official-injury-report.pdf', report.bytes);
  receipts.push({ file: 'official-injury-report.pdf', ...report.receipt });

  const hook = installLocalTypeScriptLoader();
  let parsed;
  try {
    const { extractOfficialPdf, parseOfficialItems } = await import('../lib/nba/intelligence/adapters/officialInjuries.ts');
    parsed = parseOfficialItems(await extractOfficialPdf(report.bytes));
  } finally { hook.deregister(); }
  if (parsed.issues.length || !parsed.reportedAt || Date.parse(parsed.reportedAt) !== latest.reportedAt) {
    throw new Error('NBA_PUBLIC_OFFICIAL_INJURY_PARSE_UNVERIFIED');
  }

  const scoreboard = JSON.parse(sourceResults.get('espn-scoreboard.json').toString('utf8'));
  const events = Array.isArray(scoreboard.events) ? scoreboard.events : [];
  const liveGames = games.map(game => {
    const matches = events.flatMap(event => {
      const competition = event.competitions?.[0];
      const home = competition?.competitors?.find(item => item.homeAway === 'home');
      const away = competition?.competitors?.find(item => item.homeAway === 'away');
      const homeCode = espnAbbreviationAliases[home?.team?.abbreviation] ?? home?.team?.abbreviation;
      const awayCode = espnAbbreviationAliases[away?.team?.abbreviation] ?? away?.team?.abbreviation;
      const matchup = `${awayCode}@${homeCode}`;
      const easternDate = event.date ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
        year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(event.date)) : null;
      return matchup === game.matchup && easternDate === slateDate ? [{ event, home, away }] : [];
    });
    const uniqueMatch = matches.length === 1 ? matches[0] : null;
    const event = uniqueMatch?.event;
    const home = uniqueMatch?.home;
    const away = uniqueMatch?.away;
    const status = event?.status?.type;
    const startsAt = event?.date ?? null;
    const eligiblePregame = Boolean(uniqueMatch && event && home && away && startsAt && status?.name === 'STATUS_SCHEDULED'
      && status.state === 'pre' && status.completed === false && Date.parse(startsAt) > Date.parse(observedAt));
    return { ...game, espnEventId: event?.id ?? null, startsAt, home: home?.team?.displayName ?? null, away: away?.team?.displayName ?? null,
      status: status?.name ?? 'NOT_IN_CURRENT_SCOREBOARD', state: status?.state ?? null,
      completed: status?.completed ?? null, matchupBinding: matches.length === 1 ? 'UNIQUE_HOME_AWAY_AND_EASTERN_DATE'
        : matches.length === 0 ? 'UNMATCHED' : 'AMBIGUOUS', eligiblePregame };
  });
  const eligible = liveGames.filter(game => game.eligiblePregame);
  const earliestStart = eligible.length ? Math.min(...eligible.map(game => Date.parse(game.startsAt))) : null;
  const expiresAt = earliestStart === null ? null : new Date(earliestStart - 17 * 60_000).toISOString();
  const scopeDraft = { status: eligible.length === games.length ? 'AWAITING_AUTHENTIC_PROVIDER_EVENT_IDS_AND_OPERATOR_APPROVAL'
      : 'INCOMPLETE_OR_STARTED_GAMES_EXCLUDED', slateDate, evaluatedAt: observedAt,
    games: eligible.map(({ gameId, matchup, startsAt, home, away }) => ({ espnGameId: gameId, providerEventId: null,
      matchup, home, away, scheduledStart: startsAt })), excluded: liveGames.filter(game => !game.eligiblePregame)
      .map(({ gameId, matchup, status, startsAt }) => ({ espnGameId: gameId, matchup, status, startsAt })),
    markets: ['player_points', 'player_rebounds', 'player_assists'], regions: ['us', 'us2'], oddsFormat: 'american',
    maximumRequests: eligible.length, expectedCredits: eligible.length * 6, retries: 0, expiresAt,
    providerEventIdsVerified: false, paidAuthorization: 'NOT_GRANTED', note: 'Provider event IDs were not requested or inferred; this is not executable authorization.' };
  const injuryByMatchup = Object.groupBy(parsed.rows.filter(row => row.gameDate === slateDate), row => row.matchup);
  const injurySummary = Object.fromEntries(Object.entries(injuryByMatchup).map(([matchup, rows]) => [matchup,
    rows.map(({ teamName, playerName, status, reason, page }) => ({ teamName, playerName, status, reason, page }))]));
  const lineupHtml = sourceResults.get('projected-lineups.html').toString('utf8');
  const lineupText = lineupHtml.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/\s+/g, ' ');
  const previewResearch = Object.fromEntries(games.map(game => [game.matchup,
    officialPreview(sourceResults.get(`preview-${game.gameId}.html`))]));
  const evidence = { schema: 'deepside-nba-public-research/1', slateDate, observedAt,
    sources: receipts, sourceFailures, previewResearch,
    lineupSource: { url: 'https://www.nba.com/players/todays-lineups', classification: 'PROJECTED_NOT_CONFIRMED',
      pageContainsSlateDate: new RegExp(`NOV\\s+${Number(slateDate.slice(-2))},\\s*${slateDate.slice(0, 4)}`, 'i').test(lineupText) },
    games: liveGames, currentAcquisitionScope: scopeDraft, officialInjuryReport: { url: latest.url,
      reportedAt: parsed.reportedAt, sourceSha256: digest(report.bytes), parseIssues: parsed.issues, rowsByMatchup: injurySummary,
      identityBinding: 'UNRESOLVED_PLAYER_IDS; raw official names/statuses preserved without guessed aliases' },
    limitations: ['Official projected lineups are not confirmed starters or minutes.',
      'No sportsbook quotes, player props, or provider event IDs were requested.',
      'The official report rows have not been bound to dated player IDs for each game.',
      'NBA preview pages are source archives, not independent scheme or minutes projections.',
      'No predictions, probabilities, EV, confidence rankings, or qualified picks were generated.'] };
  const serialized = Buffer.from(`${JSON.stringify(evidence, null, 2)}\n`);
  saveExclusive(output, 'research-evidence.json', serialized);
  const directoryFd = openSync(output, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
  console.log(JSON.stringify({ status: 'PUBLIC_EVIDENCE_ARCHIVED', outputDirectory: output, slateDate, observedAt,
    officialReportTime: parsed.reportedAt, officialReportSha256: digest(report.bytes), parsedGames: Object.keys(injurySummary).length,
    pregameGames: eligible.length, estimatedCredits: scopeDraft.expectedCredits, expiresAt,
    providerEventIdsVerified: false, paidRequests: 0, productionWrites: 0 }));
} catch (error) {
  const code = error instanceof Error && /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'NBA_PUBLIC_ARCHIVE_FAILED';
  process.stderr.write(`${JSON.stringify({ status: 'FAILED', code, name: error instanceof Error ? error.name : 'UNKNOWN' })}\n`);
  process.exitCode = 1;
}