import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, extname, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

export const WORKSPACE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TARGET_DATE = '2026-11-01';
const SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const WEB = 'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba';
const local = filename => {
  const path = relative(WORKSPACE, filename);
  return path !== '..' && !path.startsWith('../') && !isAbsolute(path) && !path.split('/').includes('node_modules');
};

export function installLocalTypeScriptLoader() {
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
        const parent = fileURLToPath(context.parentURL);
        const candidate = fileURLToPath(new URL(specifier, context.parentURL));
        if (local(parent) && local(candidate) && !extname(candidate) && existsSync(`${candidate}.ts`)) {
          return nextResolve(pathToFileURL(`${candidate}.ts`).href, context);
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.startsWith('file:')) {
        const filename = fileURLToPath(url);
        if (local(filename) && extname(filename) === '.ts') {
          const result = ts.transpileModule(readFileSync(filename, 'utf8'), {
            fileName: filename, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
          });
          return { format: 'module', source: result.outputText, shortCircuit: true };
        }
      }
      return nextLoad(url, context);
    },
  });
}

export function allowedESPNURL(input) {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  assert.equal(url.protocol, 'https:', 'Only HTTPS ESPN requests allowed');
  assert.ok(!url.username && !url.password && !url.port && !url.hash, 'URL credentials/ports/fragments denied');
  const site = url.hostname === 'site.api.espn.com'
    && /^\/apis\/site\/v2\/sports\/basketball\/nba\/(scoreboard|teams\/\d+\/(roster|statistics)|athletes\/\d+)$/.test(url.pathname);
  const web = url.hostname === 'site.web.api.espn.com'
    && /^\/apis\/common\/v3\/sports\/basketball\/nba\/athletes\/\d+(\/gamelog)?$/.test(url.pathname);
  assert.ok(site || web, `Denied non-approved endpoint: ${url.hostname}${url.pathname}`);
  for (const [key, value] of url.searchParams) {
    assert.ok(['dates', 'season', 'seasontype', 'limit'].includes(key) && /^\d+$/.test(value), 'Unapproved query parameter');
  }
  return url.href;
}

export function sanitize(value) {
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/odds|sportsbook|predictor|pickcenter|token|secret|password|api.?key|authorization/i.test(key))
    .map(([key, entry]) => [key, sanitize(entry)]));
  return value;
}

export function createESPNBoundary(transport = globalThis.fetch) {
  const receipts = [];
  const cache = new Map();
  async function fetchESPN(input, options = {}) {
    const url = allowedESPNURL(input);
    assert.ok(!options.method || options.method === 'GET', 'Only GET allowed');
    assert.ok(!options.body, 'Request bodies denied');
    if (!cache.has(url)) cache.set(url, (async () => {
      const fetchedAt = new Date().toISOString();
      const response = await transport(url, { method: 'GET', headers: { accept: 'application/json' },
        redirect: 'error', signal: AbortSignal.timeout(25000) });
      assert.ok(!response.redirected, 'Redirected ESPN response denied');
      if (response.url) assert.equal(allowedESPNURL(response.url), url, 'Response endpoint changed');
      const raw = sanitize(await response.json());
      receipts.push({ url, fetchedAt, status: response.status, raw });
      return { raw, status: response.status };
    })());
    const { raw, status } = await cache.get(url);
    return new Response(JSON.stringify(raw), { status, headers: { 'content-type': 'application/json' } });
  }
  return { fetch: fetchESPN, receipts };
}

export function easternDate(iso) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(iso));
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type).value).join('-');
}

export function selectMatchups(scoreboard, asOf) {
  return (scoreboard.events ?? []).flatMap(event => {
    const competition = event.competitions?.[0];
    const tipoff = competition?.date ?? event.date;
    if (!tipoff || !Number.isFinite(Date.parse(tipoff)) || easternDate(tipoff) !== TARGET_DATE
      || Date.parse(tipoff) <= Date.parse(asOf) || event.status?.type?.completed
      || (competition?.status?.type?.state ?? event.status?.type?.state) !== 'pre'
      || event.season?.year !== 2027 || event.season?.type !== 2) return [];
    const teams = (competition.competitors ?? []).map(entry => ({ id: Number(entry.team?.id),
      name: entry.team?.displayName, abbreviation: entry.team?.abbreviation, homeAway: entry.homeAway }));
    if (teams.length !== 2 || teams.some(team => !Number.isInteger(team.id) || team.id <= 0 || !team.name)) return [];
    return [{ eventId: String(event.id), name: event.name, targetTipoff: tipoff, season: 2027, phase: 'REGULAR', teams }];
  }).sort((first, second) => Date.parse(first.targetTipoff) - Date.parse(second.targetTipoff)).slice(0, 3);
}

export function rosterAthletes(roster, teamId) {
  if (Number(roster.team?.id) !== teamId) return [];
  return (roster.athletes ?? []).flatMap(group => group.items ?? [group]).filter(athlete =>
    /^\d+$/.test(String(athlete.id)) && athlete.displayName);
}

export function confirmIdentity(athlete, profile, teamId) {
  return String(profile.athlete?.id ?? profile.id) === String(athlete.id)
    && (profile.athlete?.displayName ?? profile.displayName) === athlete.displayName
    && Number(profile.athlete?.team?.id ?? profile.team?.id) === teamId;
}

export function normalizeOpponentStats(raw) {
  return (raw.results?.stats?.categories ?? []).flatMap(category => (category.stats ?? []).map(stat => ({
    category: category.name ?? category.displayName ?? null, name: stat.name ?? null,
    displayName: stat.displayName ?? stat.name ?? null,
    value: stat.value != null && stat.value !== '' && Number.isFinite(Number(stat.value)) ? Number(stat.value) : null,
    rank: stat.rank != null && stat.rank !== '' && Number.isFinite(Number(stat.rank)) ? Number(stat.rank) : null,
    explicitlyDefensive: /defen/i.test(category.name ?? category.displayName ?? ''),
  })));
}

export async function loadResearchModules() {
  installLocalTypeScriptLoader();
  const [stats, seasonal, research, elite] = await Promise.all([
    import('../lib/nba/stats.ts'), import('../lib/nba/seasonalResearch.ts'),
    import('../lib/nba/research.ts'), import('../lib/ai/eliteResearchFilter.ts'),
  ]);
  return { ...stats, ...seasonal, ...research, ...elite };
}

export function researchPlayer(modules, player) {
  return ['points', 'rebounds', 'assists'].map(market => {
    const evidence = modules.buildNBASeasonalResearch({ playerId: player.playerId, playerName: player.playerName,
      currentTeamId: player.team.id, market, targetSeason: 2027, targetPhase: 'REGULAR', targetTipoff: player.analysisCutoff,
      logs: player.currentLogs, priorLogs: player.priorLogs, injuryStatus: 'UNKNOWN', roleStatus: 'UNKNOWN',
      rosterChange: 'UNKNOWN', coachingChange: 'UNKNOWN', roleEvidence: [], opponentEvidence: [] });
    const analysis = modules.analyzePickCandidate(modules.buildNBAEliteCandidate({
      candidateId: `free-espn-${player.playerId}-${market}`, playerId: player.playerId, player: player.playerName,
      market, line: null, direction: 'over', projection: evidence.expectedStat, projectionUncertainty: evidence.statUncertainty,
      logs: player.currentLogs, matchupAvailable: false, injuryTier: 'UNKNOWN', oddsAmerican: null,
      lastUpdatedAt: null, isAlternate: false, marketSupport: 'full',
    }));
    assert.ok(analysis.rejectedReasons.includes('Missing sportsbook line'));
    assert.equal(analysis.trueProbability, null);
    assert.equal(analysis.evPercent, null);
    return { market, evidence, line: null, oddsAmerican: null, pricedRank: null, active: false,
      pricingGate: { rejectedReasons: analysis.rejectedReasons, trueProbability: null, evPercent: null } };
  });
}

export function verifyReport(report, modules) {
  assert.equal(report.targetDate, TARGET_DATE);
  assert.equal(report.timezone, 'America/New_York');
  assert.ok(Number.isFinite(Date.parse(report.asOf)) && Date.parse(report.completedAt) >= Date.parse(report.asOf));
  assert.equal(report.players.length <= 3, true);
  assert.equal(report.matchups.length <= 3, true);
  assert.equal(new Set(report.players.map(player => player.playerId)).size, report.players.length);
  for (const receipt of report.receipts) {
    allowedESPNURL(receipt.url);
    assert.ok(Date.parse(receipt.fetchedAt) >= Date.parse(report.asOf)
      && Date.parse(receipt.fetchedAt) <= Date.parse(report.completedAt));
    assert.deepEqual(receipt.raw, sanitize(receipt.raw));
  }
  const scoreboard = report.receipts.find(receipt => receipt.url === report.scoreboardURL && receipt.status === 200);
  assert.ok(scoreboard, 'Missing actual scoreboard receipt');
  assert.deepEqual(report.matchups, selectMatchups(scoreboard.raw, report.asOf));
  for (const player of report.players) {
    const find = url => report.receipts.find(receipt => receipt.url === url && receipt.status === 200)?.raw;
    assert.equal(player.sources.roster, `${SITE}/teams/${player.team.id}/roster`);
    assert.equal(player.sources.profile, `${WEB}/athletes/${player.playerId}`);
    const athlete = rosterAthletes(find(player.sources.roster) ?? {}, player.team.id)
      .find(entry => Number(entry.id) === player.playerId);
    assert.ok(athlete && confirmIdentity(athlete, find(player.sources.profile) ?? {}, player.team.id));
    assert.equal(athlete.displayName, player.playerName);
    assert.ok(report.matchups.some(matchup => matchup.eventId === player.eventId
      && matchup.targetTipoff === player.targetTipoff && matchup.teams.some(team => JSON.stringify(team) === JSON.stringify(player.team))
      && matchup.teams.some(team => team.id !== player.team.id && JSON.stringify(team) === JSON.stringify(player.opponent))));
    assert.equal(player.analysisCutoff, new Date(Math.min(Date.parse(report.asOf), Date.parse(player.targetTipoff))).toISOString());
    for (const [cohort, season] of [['currentLogs', 2027], ['priorLogs', 2026]]) {
      assert.equal(player.sources[cohort], `${WEB}/athletes/${player.playerId}/gamelog?season=${season}`);
      assert.ok(find(player.sources[cohort]));
      assert.ok(player[cohort].every(log => log.season === season || log.season == null));
    }
    if (player.sources.opponentStats) {
      assert.equal(player.sources.opponentStats, `${SITE}/teams/${player.opponent.id}/statistics?season=2027&seasontype=2`);
      assert.ok(find(player.sources.opponentStats));
      assert.deepEqual(player.opponentStats, normalizeOpponentStats(find(player.sources.opponentStats)));
    } else assert.deepEqual(player.opponentStats, []);
    assert.deepEqual(player.markets, researchPlayer(modules, player));
  }
  return true;
}

export function markdownReport(report) {
  const rows = report.players.flatMap(player => player.markets.map(({ market, evidence }) =>
    `| ${player.playerName} (${player.playerId}) | ${market} | ${evidence.currentGames}/${evidence.priorGames} | ${format(evidence.expectedStat)} | ${format(evidence.expectedMinutes)} | ${format(evidence.statUncertainty)} | ${format(evidence.currentWeight)}/${format(evidence.priorWeight)} | ${format(evidence.effectiveSampleSize)} | ${evidence.eligibleForResearch} |`));
  return `# Free ESPN Seasonal Research: ${TARGET_DATE}\n\nAs of ${report.asOf}; fetched through ${report.completedAt}. Slate timezone: America/New_York (tipoff-specific EST/EDT).\n\n${report.matchups.map(game => `- ${game.eventId}: ${game.name}; ${game.targetTipoff}`).join('\n')}\n\n| Athlete (ESPN ID) | Stat | Current/prior games | Expected stat | Expected minutes | Heuristic uncertainty | Current/prior weight | ESS | Data eligible |\n|---|---|---|---|---|---|---|---|---|\n${rows.join('\n')}\n\n## Readiness and Limitations\n\n${report.limitations.map(item => `- ${item}`).join('\n')}\n${report.failures.map(item => `- Unavailable: ${item}`).join('\n')}\n\n${report.players.map(player => `### ${player.playerName} (${player.playerId})\n\n${player.team.name} vs ${player.opponent.name}; event ${player.eventId}. Current role: UNKNOWN; observed minutes only, no starter inference. Injury, coaching and team continuity: UNKNOWN.\n\n${player.markets.map(item => `- ${item.market}: ${item.evidence.blockedReasons.join(', ') || 'Data eligible only'}. ${item.evidence.limitations.join(' ')}`).join('\n')}\n\nOpponent public metrics: ${player.opponentStats.length}; explicitly defensive: ${player.opponentStats.filter(stat => stat.explicitlyDefensive && stat.value != null).length}. No scheme or adjustment inferred.\n\n${Object.entries(player.sources).map(([kind, url]) => `- ${kind}: ${url}`).join('\n')}`).join('\n\n')}\n\nFull sanitized ESPN response receipts, parsed histories, category metrics and calculation observations are retained in the companion JSON. Module sourceVerified remains false (caller supplied); this script verifies fetch receipts separately.\n`;
}
const format = value => value == null ? 'unknown' : Number(value).toFixed(3);

export async function runVerification({ transport = globalThis.fetch } = {}) {
  const asOf = new Date().toISOString();
  const boundary = createESPNBoundary(transport);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = boundary.fetch;
  try {
    const modules = await loadResearchModules();
    const json = async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`ESPN HTTP ${response.status}: ${url}`);
      return response.json();
    };
    const scoreboardURL = `${SITE}/scoreboard?dates=20261101&limit=100`;
    const scoreboard = await json(scoreboardURL);
    const matchups = selectMatchups(scoreboard, asOf);
    const players = [];
    const failures = [];
    if (!matchups.length) failures.push('No verified upcoming 2027 regular-season matchups on the November 1 Eastern slate.');
    const preferred = ['Nikola Jokic', 'Luka Doncic', 'Shai Gilgeous-Alexander', 'Giannis Antetokounmpo',
      'Jayson Tatum', 'Anthony Edwards', 'Stephen Curry', 'Donovan Mitchell', 'LeBron James', 'Devin Booker',
      'Paolo Banchero', 'Tyrese Haliburton', 'Pascal Siakam', 'Desmond Bane'];
    for (const matchup of matchups) {
      let selected = false;
      for (const team of matchup.teams) {
        if (selected) break;
        const rosterURL = `${SITE}/teams/${team.id}/roster`;
        let athletes;
        try { athletes = rosterAthletes(await json(rosterURL), team.id); }
        catch { failures.push(`Roster unavailable for team ${team.id}`); continue; }
        if (!athletes.length) failures.push(`No usable roster athletes with confirmed roster team ${team.id}`);
        athletes.sort((first, second) => {
          const order = name => preferred.includes(name) ? preferred.indexOf(name) : preferred.length;
          return order(first.displayName) - order(second.displayName) || first.displayName.localeCompare(second.displayName);
        });
        for (const athlete of athletes.slice(0, 4)) {
          const profileURL = `${WEB}/athletes/${athlete.id}`;
          try {
            const profile = await json(profileURL);
            if (!confirmIdentity(athlete, profile, team.id)) {
              failures.push(`Roster/profile identity or team mismatch: ${athlete.id}`); continue;
            }
            const currentLogs = await modules.getNBAPlayerGameLogs(athlete.id, 2027);
            const priorLogs = await modules.getNBAPlayerGameLogs(athlete.id, 2026);
            const opponent = matchup.teams.find(entry => entry.id !== team.id);
            const analysisCutoff = new Date(Math.min(Date.parse(asOf), Date.parse(matchup.targetTipoff))).toISOString();
            const player = { playerId: Number(athlete.id), playerName: athlete.displayName, team, opponent,
              eventId: matchup.eventId, targetTipoff: matchup.targetTipoff, analysisCutoff, currentLogs, priorLogs,
              opponentStats: [], sources: { roster: rosterURL, profile: profileURL,
                currentLogs: `${WEB}/athletes/${athlete.id}/gamelog?season=2027`,
                priorLogs: `${WEB}/athletes/${athlete.id}/gamelog?season=2026` } };
            player.markets = researchPlayer(modules, player);
            if (player.markets.some(item => !item.evidence.eligibleForResearch || item.evidence.priorGames < 20)) {
              failures.push(`${athlete.displayName} (${athlete.id}): insufficient usable current/prior regular-season data`); continue;
            }
            const opponentURL = `${SITE}/teams/${opponent.id}/statistics?season=2027&seasontype=2`;
            try { player.opponentStats = normalizeOpponentStats(await json(opponentURL)); player.sources.opponentStats = opponentURL; }
            catch { failures.push(`Opponent statistics unavailable for ${opponent.id}`); }
            players.push(player);
            selected = true;
            break;
          } catch (error) { failures.push(`Athlete ${athlete.id}: ${error.message}`); }
        }
      }
    }
    const report = { targetDate: TARGET_DATE, asOf, completedAt: new Date().toISOString(),
      scoreboardURL, timezone: 'America/New_York', targetSeason: 2027, priorSeason: 2026,
      matchups, players, failures, receipts: boundary.receipts,
      limitations: [
        'FREE ESPN only; all non-approved fetch endpoints and redirects denied. No paid, sportsbook, Redis or account calls.',
        'No real sportsbook lines or prices: no probabilities, EV, active picks or priced rankings. Data eligibility is not pick readiness.',
        'Expectations and heuristic uncertainty are unvalidated estimates, not calibrated confidence intervals.',
        'Injury, starter status, role stability, coaching and team-change continuity remain UNKNOWN.',
        'Expected minutes derive only from observed current regular-season minutes. No prior-only role assumptions.',
        'Previous regular-season baseline is capped at the latest 40 qualifying games; full parsed histories and source responses are retained.',
        'Analysis cutoff is the earlier of asOf and target tipoff, with the module six-hour completion buffer; other phases are excluded.',
        'Opponent category metrics are descriptive only. No defensive scheme, adjustment, or category freshness is inferred.',
        'Public ESPN responses are fetched observations, not an independent confirmation of ESPN accuracy. Module caller provenance remains unchanged.',
      ] };
    verifyReport(report, modules);
    return report;
  } finally { globalThis.fetch = originalFetch; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const modules = await loadResearchModules();
  const base = resolve(WORKSPACE, `reports/nba-v2/seasonal-real-evidence-${TARGET_DATE}`);
  if (process.argv.includes('--verify-report')) {
    const report = JSON.parse(readFileSync(`${base}.json`, 'utf8'));
    const boundary = createESPNBoundary(async () => { throw new Error('Offline verification forbids network'); });
    globalThis.fetch = boundary.fetch;
    for (const player of report.players) for (const [cohort, season] of [['currentLogs', 2027], ['priorLogs', 2026]]) {
      const raw = report.receipts.find(receipt => receipt.url === player.sources[cohort] && receipt.status === 200)?.raw;
      globalThis.fetch = async input => {
        assert.equal(allowedESPNURL(input), player.sources[cohort]);
        return Response.json(raw);
      };
      assert.deepEqual(await modules.getNBAPlayerGameLogs(player.playerId, season), player[cohort]);
    }
    verifyReport(report, modules);
    assert.equal(readFileSync(`${base}.md`, 'utf8'), markdownReport(report));
    console.log(`Verified stored report offline: ${report.players.length} athletes, ${report.receipts.length} ESPN receipts.`);
  } else {
    const report = await runVerification();
    await mkdir(dirname(base), { recursive: true });
    await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
    await writeFile(`${base}.md`, markdownReport(report));
    console.log(JSON.stringify({ asOf: report.asOf, matchups: report.matchups, players: report.players.map(player => ({
      id: player.playerId, name: player.playerName, team: player.team.name, opponent: player.opponent.name,
      markets: player.markets.map(({ market, evidence }) => ({ market, currentGames: evidence.currentGames,
        priorGames: evidence.priorGames, expectedStat: evidence.expectedStat, expectedMinutes: evidence.expectedMinutes,
        statUncertainty: evidence.statUncertainty, currentWeight: evidence.currentWeight, priorWeight: evidence.priorWeight,
        effectiveSampleSize: evidence.effectiveSampleSize, eligibleForResearch: evidence.eligibleForResearch })),
    })), receipts: report.receipts.length, failures: report.failures }, null, 2));
  }
}