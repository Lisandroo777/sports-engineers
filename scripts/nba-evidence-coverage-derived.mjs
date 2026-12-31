import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function deriveEvidenceCoverage(picks) {
  const players = new Set();
  const categories = new Map();
  for (const pick of picks) {
    const playerId = pick?.subject?.player?.id;
    const gameId = pick?.subject?.gameId;
    if (!Number.isSafeInteger(playerId) || playerId <= 0 || typeof gameId !== 'string' || !gameId) continue;
    const identity = JSON.stringify([gameId, playerId]);
    players.add(identity);
    for (const evidence of pick.researchEvidence ?? []) {
      if (evidence.supportable !== true || typeof evidence.category !== 'string' || !evidence.category
        || typeof evidence.source !== 'string' || !/^https:\/\//.test(evidence.source)
        || !Number.isFinite(Date.parse(evidence.observedAt))
        || !['SUPPORTING', 'COUNTER', 'CONTEXT'].includes(evidence.stance)) continue;
      const category = categories.get(evidence.category) ?? { players: new Set(), latestObservedAt: null };
      category.players.add(identity);
      if (!category.latestObservedAt || Date.parse(evidence.observedAt) > Date.parse(category.latestObservedAt)) {
        category.latestObservedAt = evidence.observedAt;
      }
      categories.set(evidence.category, category);
    }
  }
  return { playerGameCount: players.size, categories: Object.fromEntries([...categories].sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => [name, { playerGames: value.players.size,
      percent: players.size ? 100 * value.players.size / players.size : null, latestObservedAt: value.latestObservedAt }])) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = process.argv[2];
  const destination = process.argv[3];
  if (!source || !destination) throw new Error('NBA_EVIDENCE_COVERAGE_SOURCE_AND_DESTINATION_REQUIRED');
  const report = JSON.parse(readFileSync(source, 'utf8'));
  if (!Array.isArray(report.presentation?.picks)) throw new Error('NBA_EVIDENCE_COVERAGE_PICKS_REQUIRED');
  const coverage = { source, generatedAt: new Date().toISOString(), criteria: 'Source URL, observation timestamp, exact player/game identity, classified stance and supportable evidence required.',
    ...deriveEvidenceCoverage(report.presentation.picks) };
  writeFileSync(destination, JSON.stringify(coverage, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify(coverage));
}