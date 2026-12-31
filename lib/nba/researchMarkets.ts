import { NBA_FULL_SLATE_MARKETS } from './fullSlateScope.ts';
import type { GameLineMarket, PickPresentationSubject } from './presentation/types';

export function isAllowedNBAAmericanOdds(odds: number | null | undefined): boolean {
  return odds == null || Number.isSafeInteger(odds) && (odds >= 100 || odds >= -600 && odds <= -100);
}

export function bestNBASportsbookSelections<T>(rows: readonly T[], selection: (row: T) => {
  subject: PickPresentationSubject; odds: number | null | undefined; book: string | null | undefined; status?: string | null;
}): T[] {
  const groups = new Map<string, number[]>();
  rows.forEach((row, index) => {
    const { subject, book } = selection(row);
    if (!subject.gameId || !subject.market.key || !book?.trim()) return;
    if (subject.kind === 'PLAYER_PROP' && (!Number.isSafeInteger(subject.player.id) || subject.player.id == null || subject.player.id < 1 || !subject.player.name.trim()
      || subject.market.line == null || !Number.isFinite(subject.market.line))) return;
    const key = JSON.stringify(subject.kind === 'PLAYER_PROP'
      ? [subject.kind, subject.gameId, subject.player.id, subject.player.name.trim().toLowerCase(),
        subject.market.key, subject.market.line, subject.market.side]
      : [subject.kind, subject.gameId, subject.market.key, subject.market.type,
        subject.market.line, subject.market.selection, subject.market.team]);
    groups.set(key, [...groups.get(key) ?? [], index]);
  });
  const excluded = new Set<number>();
  const freshness = (value: string | null | undefined) => ['CURRENT', 'FRESH', 'LIVE'].includes(value ?? '') ? 1 : 0;
  for (const indices of groups.values()) {
    if (new Set(indices.map(index => selection(rows[index]).book!.trim().toLowerCase())).size < 2) continue;
    let best = indices[0];
    for (const index of indices.slice(1)) {
      const current = selection(rows[index]);
      const previous = selection(rows[best]);
      if (freshness(current.status) > freshness(previous.status)
        || freshness(current.status) === freshness(previous.status)
          && (current.odds ?? -Infinity) > (previous.odds ?? -Infinity)) best = index;
    }
    for (const index of indices) if (index !== best) excluded.add(index);
  }
  return rows.filter((_, index) => !excluded.has(index));
}

export type NBAMarketCategory = 'Team' | 'Scoring & Shooting' | 'Combined Stats' | 'Other Player Stats' | 'Quarter Props';
export type NBAMarketConnection = 'Connected' | 'Partial' | 'Not connected';
export interface NBAResearchMarket {
  id: string;
  label: string;
  category: NBAMarketCategory;
  connection: NBAMarketConnection;
  candidateKey: string | null;
}

const LOW_THRESHOLD_MAX_BY_MARKET: Readonly<Record<string, number>> = {
  points: 14.5, rebounds: 5.5, assists: 4.5, '3pm': 1.5, blocks: 0.5, steals: 0.5,
  turnovers: 2.5, pra: 24.5, pr: 19.5, pa: 19.5, ra: 9.5,
};

export function isLowThresholdNBAMarket(key: string, line: number | null): boolean {
  const maximum = LOW_THRESHOLD_MAX_BY_MARKET[key];
  return maximum != null && line != null && Number.isFinite(line) && line >= 0 && line <= maximum;
}

const market = (id: string, label: string, category: NBAMarketCategory, connection: NBAMarketConnection,
  candidateKey: string | null = null): NBAResearchMarket => ({ id, label, category, connection, candidateKey });

export const NBA_RESEARCH_MARKETS: NBAResearchMarket[] = [
  market('h2h', 'Moneyline', 'Team', 'Partial', 'MONEYLINE'),
  market('spreads', 'Spread', 'Team', 'Partial', 'SPREAD'),
  market('totals', 'Game Total', 'Team', 'Partial', 'TOTAL'),
  market('team_totals', 'Team Total', 'Team', 'Partial', 'TEAM_TOTAL'),
  market('alternate_spreads', 'Alternate Spread', 'Team', 'Partial', 'alternate_spreads'),
  market('alternate_totals', 'Alternate Total', 'Team', 'Partial', 'alternate_totals'),
  market('alternate_team_totals', 'Alternate Team Total', 'Team', 'Partial', 'alternate_team_totals'),
  market('player_points', 'Points', 'Scoring & Shooting', 'Partial', 'points'),
  market('player_threes', 'Threes', 'Scoring & Shooting', 'Partial', '3pm'),
  market('player_field_goals', 'Field Goals Made', 'Scoring & Shooting', 'Not connected', 'player_field_goals'),
  market('field_goals_attempted', 'Field Goals Attempted', 'Scoring & Shooting', 'Not connected'),
  market('three_pointers_attempted', '3-Pointers Attempted', 'Scoring & Shooting', 'Not connected'),
  market('two_pointers_made', '2-Pointers Made', 'Scoring & Shooting', 'Not connected'),
  market('dunks', 'Dunks', 'Scoring & Shooting', 'Not connected'),
  market('player_frees_made', 'Free Throws Made', 'Scoring & Shooting', 'Not connected', 'player_frees_made'),
  market('player_frees_attempts', 'Free Throws Attempted', 'Scoring & Shooting', 'Not connected', 'player_frees_attempts'),
  market('player_points_rebounds_assists', 'PRA', 'Combined Stats', 'Partial', 'pra'),
  market('player_points_rebounds', 'Points + Rebounds', 'Combined Stats', 'Partial', 'pr'),
  market('player_points_assists', 'Points + Assists', 'Combined Stats', 'Partial', 'pa'),
  market('player_rebounds_assists', 'Rebounds + Assists', 'Combined Stats', 'Partial', 'ra'),
  market('player_blocks_steals', 'Blocks + Steals', 'Combined Stats', 'Partial', 'player_blocks_steals'),
  market('player_rebounds', 'Rebounds', 'Other Player Stats', 'Partial', 'rebounds'),
  market('player_assists', 'Assists', 'Other Player Stats', 'Partial', 'assists'),
  market('player_steals', 'Steals', 'Other Player Stats', 'Partial', 'steals'),
  market('player_blocks', 'Blocks', 'Other Player Stats', 'Partial', 'blocks'),
  market('player_turnovers', 'Turnovers', 'Other Player Stats', 'Partial', 'turnovers'),
  market('player_double_double', 'Double-Double', 'Other Player Stats', 'Partial', 'player_double_double'),
  market('player_triple_double', 'Triple-Double', 'Other Player Stats', 'Partial', 'player_triple_double'),
  market('player_fantasy_points', 'Fantasy Score', 'Other Player Stats', 'Not connected', 'player_fantasy_points'),
  market('defensive_rebounds', 'Defensive Rebounds', 'Other Player Stats', 'Not connected'),
  market('offensive_rebounds', 'Offensive Rebounds', 'Other Player Stats', 'Not connected'),
  market('personal_fouls', 'Personal Fouls', 'Other Player Stats', 'Not connected'),
  market('h2h_q1', '1Q Moneyline', 'Quarter Props', 'Partial', 'h2h_q1'),
  market('spreads_q1', '1Q Spread', 'Quarter Props', 'Partial', 'spreads_q1'),
  market('totals_q1', '1Q Total', 'Quarter Props', 'Partial', 'totals_q1'),
  market('player_points_q1', '1Q Points', 'Quarter Props', 'Partial', 'player_points_q1'),
  market('points_q2', '2Q Points', 'Quarter Props', 'Not connected'),
  market('points_q3', '3Q Points', 'Quarter Props', 'Not connected'),
  market('points_q4', '4Q Points', 'Quarter Props', 'Not connected'),
  market('player_rebounds_q1', '1Q Rebounds', 'Quarter Props', 'Partial', 'player_rebounds_q1'),
  market('player_assists_q1', '1Q Assists', 'Quarter Props', 'Partial', 'player_assists_q1'),
];

const GAME_LINE_TYPES: Readonly<Record<string, GameLineMarket>> = {
  h2h: 'MONEYLINE', spreads: 'SPREAD', totals: 'TOTAL', team_totals: 'TEAM_TOTAL',
  alternate_spreads: 'SPREAD', alternate_totals: 'TOTAL', alternate_team_totals: 'TEAM_TOTAL',
  h2h_q1: 'MONEYLINE', spreads_q1: 'SPREAD', totals_q1: 'TOTAL',
};

export function isSupportedNBAResearchSubject(subject: PickPresentationSubject): boolean {
  return NBA_RESEARCH_MARKETS.some(entry => {
    if (entry.connection === 'Not connected' || ![entry.id, entry.candidateKey].includes(subject.market.key)) return false;
    const gameType = GAME_LINE_TYPES[entry.id];
    return subject.kind === 'GAME_LINE' ? gameType === subject.market.type : gameType === undefined;
  });
}

export const NBA_MARKET_CATEGORIES = [...new Set(NBA_RESEARCH_MARKETS.map(entry => entry.category))];
const HISTORY_ONLY_NBA_MARKETS = ['player_field_goals', 'player_frees_made', 'player_frees_attempts', 'player_fantasy_points'];
export function nbaMarketAvailability(entry: NBAResearchMarket): string {
  if (entry.id.endsWith('_q1') || entry.id.startsWith('alternate_')) return 'Partial: verified US/US2 quotes and exact-line research path connected. Exact period history required; missing data stays unavailable. Research-only, without probability or EV.';
  if (entry.connection === 'Connected') return 'Live activation and historical/model research connected. Quotes, sufficient samples and unchanged publication gates are required.';
  if (HISTORY_ONLY_NBA_MARKETS.includes(entry.id)) return 'Unsupported for live research: completed-game historical evaluation exists, but no verified provider quote path is connected. Quotes are never requested, so no priced picks are produced.';
  if ((NBA_FULL_SLATE_MARKETS as readonly string[]).includes(entry.id)) return 'Partial: eligible for explicitly authorized full-slate quote acquisition when verified execution is enabled, with exact-line historical and model research. Model-specific probability and EV publication validation is not approved; no qualified picks can be published.';
  if (entry.connection === 'Partial' && entry.candidateKey === entry.id) return 'Partial: cached provider quotes and completed-game historical evaluation connected. No prediction model or qualified picks for this market. Not included in automatic full-slate acquisition.';
  if (entry.category === 'Team' && entry.connection === 'Partial') return 'Partial: provider quotes and team model connected. Validated publication/readiness requirements still apply.';
  if (entry.connection === 'Partial') return 'Partial: historical/model research connected when matching quotes are cached. Not included in automatic full-slate acquisition; publication validation is not approved.';
  if (['field_goals_attempted', 'three_pointers_attempted', 'two_pointers_made', 'defensive_rebounds', 'offensive_rebounds', 'personal_fouls'].includes(entry.id)) return 'Unsupported for live research: historical evaluator exists when exact ESPN stats are supplied, but this quote market is not documented by the connected provider. No substitute market used.';
  if (entry.id === 'dunks' || ['points_q2', 'points_q3', 'points_q4'].includes(entry.id)) return 'Unsupported: no documented quote contract or connected exact dunk/quarter historical data. Full-game points are never substituted.';
  return 'Unsupported in the current research pipeline. Provider may offer quotes, but the required market/period evaluation is not connected. No substitute market used.';
}
export interface NBAResearchFilter {
  marketIds: string[] | null;
  sides: Array<'over' | 'under'>;
  ranking: 'BEST' | 'MOST_LIKELY' | 'BEST_VALUE';
  playerName?: string;
  minOdds?: number | string;
  maxOdds?: number | string;
}

export const DEFAULT_NBA_RESEARCH_FILTER: NBAResearchFilter = {
  marketIds: null, sides: ['over', 'under'], ranking: 'BEST',
};

export function nbaResearchFilterForQuery(query: string, value: NBAResearchFilter | undefined): NBAResearchFilter {
  const filter = normalizeNBAResearchFilter(value);
  if (/\b(?:quarter|qtr|period|half|[1-4]q|[12]h)\b/i.test(query)) return { ...filter, marketIds: [] };
  if (/\b(?:field[\s-]*goals?|free[\s-]*throws?|attempt(?:s|ed)?|two[\s-]*pointers?|fantasy|double[\s-]*double|triple[\s-]*double|(?:offensive|defensive)\s+rebounds?|personal\s+fouls?|dunks?)\b/i.test(query)) {
    return { ...filter, marketIds: [] };
  }
  if (filter.marketIds !== null) return filter;
  if (/\b(?:all|every)\s+(?:nba\s+)?markets\b/i.test(query)) return filter;
  const markets = new Set<string>();
  let remaining = query.toLowerCase();
  const consume = (pattern: RegExp, marketId: string) => {
    remaining = remaining.replace(pattern, () => { markets.add(marketId); return ' '; });
  };
  consume(/\b(?:points?\s*\+\s*rebounds?\s*\+\s*assists?|pra)\b/g, 'player_points_rebounds_assists');
  consume(/\bpoints?\s*\+\s*rebounds?\b/g, 'player_points_rebounds');
  consume(/\bpoints?\s*\+\s*assists?\b/g, 'player_points_assists');
  consume(/\brebounds?\s*\+\s*assists?\b/g, 'player_rebounds_assists');
  consume(/\b(?:blocks?\s*\+\s*steals?|steals?\s*\+\s*blocks?)\b/g, 'player_blocks_steals');
  consume(/\b(?:alternate|alt)\s+team\s+totals?(?:\s+points?)?\b/g, 'alternate_team_totals');
  consume(/\b(?:alternate|alt)\s+(?:game\s+)?totals?\b/g, 'alternate_totals');
  consume(/\b(?:alternate|alt)\s+(?:point\s+)?spreads?\b/g, 'alternate_spreads');
  consume(/\bteam\s+totals?(?:\s+points?)?\b/g, 'team_totals');
  consume(/\b(?:game|full[\s-]+game|nba)\s+totals?\b/g, 'totals');
  consume(/\bmoney\s*lines?\b/g, 'h2h');
  consume(/\b(?:point\s+)?spreads?\b/g, 'spreads');
  consume(/\b(?:(?:three|3)[\s-]*pointers?(?:\s+made)?|threes|3pm)\b/g, 'player_threes');
  consume(/\bpoints?\b/g, 'player_points');
  consume(/\brebounds?\b/g, 'player_rebounds');
  consume(/\bassists?\b/g, 'player_assists');
  consume(/\bsteals?\b/g, 'player_steals');
  consume(/\bblocks?\b/g, 'player_blocks');
  consume(/\bturnovers?\b/g, 'player_turnovers');
  return markets.size ? { ...filter, marketIds: [...markets] } : filter;
}

export function normalizeNBAResearchFilter(value: unknown): NBAResearchFilter {
  if (!value || typeof value !== 'object') return { ...DEFAULT_NBA_RESEARCH_FILTER };
  const input = value as Partial<NBAResearchFilter>;
  return {
    marketIds: Array.isArray(input.marketIds)
      ? [...new Set(input.marketIds.filter(id => NBA_RESEARCH_MARKETS.some(entry => entry.id === id)))] : null,
    sides: Array.isArray(input.sides) ? [...new Set(input.sides.filter(side => side === 'over' || side === 'under'))] : ['over', 'under'],
    ranking: input.ranking === 'MOST_LIKELY' || input.ranking === 'BEST_VALUE' ? input.ranking : 'BEST',
    ...(input.playerName !== undefined ? { playerName: typeof input.playerName === 'string' ? input.playerName.trim().replace(/\s+/g, ' ') : input.playerName } : {}),
    ...(input.minOdds !== undefined ? { minOdds: input.minOdds } : {}),
    ...(input.maxOdds !== undefined ? { maxOdds: input.maxOdds } : {}),
  };
}

function parseNBAFilterOdds(value: unknown): number | null {
  if (value === undefined || value === '') return null;
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?\d+$/.test(value.trim()))) return NaN;
  const odds = Number(value);
  return Number.isSafeInteger(odds) && Math.abs(odds) >= 100 ? odds === -100 ? 100 : odds : NaN;
}

export function nbaResearchFilterError(filter: NBAResearchFilter): string | null {
  if (filter.playerName !== undefined && (typeof filter.playerName !== 'string' || filter.playerName.length > 120
    || /[\u0000-\u001f\u007f]/.test(filter.playerName))) return 'Player name must be text of at most 120 characters.';
  const minimum = parseNBAFilterOdds(filter.minOdds);
  const maximum = parseNBAFilterOdds(filter.maxOdds);
  if (Number.isNaN(minimum) || Number.isNaN(maximum)) return 'American odds must be whole numbers at or below -100, or at or above +100.';
  if (minimum != null && maximum != null && minimum > maximum) return 'Minimum odds must not exceed maximum odds (-100 and +100 are equal).';
  return null;
}

export function matchesNBAResearchCandidate(filter: NBAResearchFilter, candidateKey: string, side: string,
  candidate: { player?: string | null; odds?: number | null }): boolean {
  if (nbaResearchFilterError(filter) || !matchesNBAResearchFilter(filter, candidateKey, side)) return false;
  const playerName = filter.playerName?.trim().replace(/\s+/g, ' ').toLowerCase();
  if (playerName && candidate.player?.trim().replace(/\s+/g, ' ').toLowerCase() !== playerName) return false;
  const minimum = parseNBAFilterOdds(filter.minOdds);
  const maximum = parseNBAFilterOdds(filter.maxOdds);
  if (minimum == null && maximum == null) return true;
  const odds = parseNBAFilterOdds(candidate.odds);
  return odds != null && !Number.isNaN(odds) && (minimum == null || odds >= minimum) && (maximum == null || odds <= maximum);
}

export function matchesNBAResearchFilter(filter: NBAResearchFilter, candidateKey: string, side: string): boolean {
  const connected = NBA_RESEARCH_MARKETS.filter(entry => entry.candidateKey != null
    && (filter.marketIds == null || filter.marketIds.includes(entry.id)));
  if (!connected.some(entry => entry.candidateKey === candidateKey || entry.id === candidateKey)) return false;
  return !['over', 'under'].includes(side.toLowerCase()) || filter.sides.includes(side.toLowerCase() as 'over' | 'under');
}

export function nbaFilterRankingQuery(query: string, filter: NBAResearchFilter): string {
  const base = query.replace(/\bbest\s+value\b|\bmost\s+likely\b|\bhighest\s+probability\b|\bsafest\b|\bbest\b/gi, '')
    .replace(/\s+/g, ' ').trim();
  return `${filter.ranking === 'BEST_VALUE' ? 'Best value' : filter.ranking === 'MOST_LIKELY' ? 'Most likely' : 'Best'} ${base}`;
}