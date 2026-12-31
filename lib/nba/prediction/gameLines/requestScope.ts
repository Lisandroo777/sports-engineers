const NBA_TEAMS = [
  'Atlanta Hawks', 'Boston Celtics', 'Brooklyn Nets', 'Charlotte Hornets', 'Chicago Bulls', 'Cleveland Cavaliers',
  'Dallas Mavericks', 'Denver Nuggets', 'Detroit Pistons', 'Golden State Warriors', 'Houston Rockets', 'Indiana Pacers',
  'Los Angeles Clippers', 'Los Angeles Lakers', 'Memphis Grizzlies', 'Miami Heat', 'Milwaukee Bucks', 'Minnesota Timberwolves',
  'New Orleans Pelicans', 'New York Knicks', 'Oklahoma City Thunder', 'Orlando Magic', 'Philadelphia 76ers', 'Phoenix Suns',
  'Portland Trail Blazers', 'Sacramento Kings', 'San Antonio Spurs', 'Toronto Raptors', 'Utah Jazz', 'Washington Wizards',
];

export function requestedNBATeams(query: string): string[] {
  return NBA_TEAMS.filter(team => [team, team.split(' ').at(-1)!].some(alias => new RegExp(`\\b${alias}\\b`, 'i').test(query)));
}

export interface NBARequestScope {
  includedTeams: string[];
  includedTeamGroups: string[][];
  excludedGames: string[][];
  inclusionText: string;
  clarification: string | null;
}

function teamCity(team: string): string {
  return team === 'Portland Trail Blazers' ? 'Portland' : team.slice(0, team.lastIndexOf(' '));
}

const CITY_ALIASES: Record<string, string[]> = {
  'Golden State': ['Golden State', 'GS'],
  'Los Angeles': ['Los Angeles', 'LA'],
  'New York': ['New York', 'NY'],
};

function hasUnsupportedCityReference(clause: string, teams: string[]): boolean {
  const cities = new Set(NBA_TEAMS.map(teamCity));
  return [...cities].some(city => {
    const aliases = CITY_ALIASES[city] ?? [city];
    const mentioned = aliases.some(alias => new RegExp(`\\b${alias}\\b`, 'i').test(clause));
    return mentioned && !teams.some(team => teamCity(team) === city);
  });
}

export function parseNBARequestScope(query: string): NBARequestScope {
  const marker = /\b(?:exclude|excluding|except|without|skip|leave\s+out)\b/gi;
  const excludedGames: string[][] = [];
  let inclusionText = '';
  let position = 0;
  let clarification: string | null = null;
  for (const match of query.matchAll(marker)) {
    if (match.index < position) continue;
    inclusionText += query.slice(position, match.index);
    const start = match.index + match[0].length;
    const remainder = query.slice(start);
    const end = remainder.search(/[.!?;]|\b(?:exclude|excluding|except|without|skip|leave\s+out|include|including|but|only|while)\b/i);
    const clause = remainder.slice(0, end < 0 ? undefined : end);
    const teams = requestedNBATeams(clause);
    const matchup = /\b(?:vs\.?|versus|against)\b|@/i.test(clause);
    if (!teams.length || hasUnsupportedCityReference(clause, teams)) clarification = 'Which NBA team or matchup should be excluded?';
    else if (matchup) {
      if (teams.length !== 2) clarification = 'Which two NBA teams make up the matchup to exclude?';
      else excludedGames.push(teams);
    } else excludedGames.push(...teams.map(team => [team]));
    position = start + clause.length;
  }
  inclusionText += query.slice(position);
  const includedTeams = requestedNBATeams(inclusionText);
  const includedMatchup = /\b(?:vs\.?|versus|against)\b|@/i.test(inclusionText);
  let includedTeamGroups = includedTeams.map(team => [team]);
  if (hasUnsupportedCityReference(inclusionText, includedTeams)) {
    clarification = 'Which NBA team or matchup should be included?';
  } else if (includedMatchup) {
    if (includedTeams.length !== 2) clarification = 'Which two NBA teams make up the matchup to include?';
    else includedTeamGroups = [includedTeams];
  }
  return { includedTeams, includedTeamGroups, excludedGames, inclusionText, clarification };
}

export function matchesNBATeams(teams: string[], names: Array<string | null | undefined>): boolean {
  const normalized = names.filter((name): name is string => Boolean(name)).map(name => name.toLowerCase().replace(/^la /, 'los angeles '));
  const requested = teams.map(team => team.toLowerCase());
  return requested.every(team => normalized.includes(team))
    || (requested.length > 2 && normalized.length === 2 && normalized.every(name => requested.includes(name)));
}

export function matchesNBARequestScope(scope: NBARequestScope, names: Array<string | null | undefined>): boolean {
  if (scope.clarification) return false;
  const inclusionGroups = scope.includedTeamGroups?.length
    ? scope.includedTeamGroups
    : scope.includedTeams.map(team => [team]);
  const included = !scope.includedTeams.length || inclusionGroups.some(group => matchesNBATeams(group, names));
  if (!included) return false;
  if (scope.excludedGames.length && names.filter(name => Boolean(name?.trim())).length !== 2) return false;
  return !scope.excludedGames.some(teams => matchesNBATeams(teams, names));
}

/**
 * A broad, explicit game-set request is not an unresolved player request.
 * Keep the legacy player clarification for research queries whose target
 * cannot be resolved to a player or team.
 */
export function requiresNBAPlayerClarification(query: string, players: readonly string[],
  includedTeams: readonly string[]): boolean {
  if (players.length || includedTeams.length) return false;
  if (/\bresearch\s+(?:all|every|each)\s+(?:the\s+)?(?:(?:nba|basketball)\s+)?(?:games?|matchups?|slate)\b/i.test(query)) {
    return false;
  }
  return /\bresearch\s+(?!(?:nba|the|a|an|basketball|plays?|picks?|props?|matchups?)\b)[a-z]/i.test(query);
}