import fs from 'node:fs';

const outcomes = JSON.parse(fs.readFileSync('reports/nba-v2/public-outcome-ledger.json', 'utf8'));
const computation = JSON.parse(fs.readFileSync('reports/nba-v2/receipt-line-computation-v2.json', 'utf8'));
const nameKey = value => value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.,']/g, '').replace(/\s+/g, ' ').trim();
const linked = [];
const unresolved = [];

for (const row of computation.rows) {
  const matches = outcomes.rows.filter(outcome => outcome.espnGameId === row.gameId && nameKey(outcome.playerName) === nameKey(row.player));
  if (matches.length !== 1) {
    unresolved.push({ candidateId: row.candidateId, reason: matches.length ? 'AMBIGUOUS' : 'PLAYER_GAME_OUTCOME_UNMATCHED' });
    continue;
  }
  const outcome = matches[0];
  const statMap = { points: outcome.points, rebounds: outcome.rebounds, assists: outcome.assists, '3pm': outcome.threes,
    blocks: outcome.blocks, steals: outcome.steals, turnovers: outcome.turnovers };
  const actual = statMap[row.market];
  if (!Number.isFinite(actual)) {
    unresolved.push({ candidateId: row.candidateId, reason: 'MARKET_STAT_UNAVAILABLE' });
    continue;
  }
  const grade = actual === row.line ? 'PUSH' : row.side === 'over'
    ? (actual > row.line ? 'WIN' : 'LOSS')
    : (actual < row.line ? 'WIN' : 'LOSS');
  linked.push({ ...row, actual, grade, sourceSignature: outcome.sourceSignature,
    settlement: 'STATISTICAL_ONLY_BOOK_CONTRACT_UNVERIFIED' });
}

const report = { schema: 'deepside-nba-outcome-linkage/1', generatedAt: new Date().toISOString(), providerRequests: 0,
  computationRows: computation.rows.length, linked: linked.length, unresolved: unresolved.length,
  linkedRows: linked, unresolvedRows: unresolved };
fs.writeFileSync('reports/nba-v2/outcome-linkage.json', JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
console.log(JSON.stringify({ out: 'reports/nba-v2/outcome-linkage.json', computationRows: computation.rows.length,
  linked: linked.length, unresolved: unresolved.length, providerRequests: 0 }, null, 2));
