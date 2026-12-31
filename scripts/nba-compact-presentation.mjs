import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const finite = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const text = value => typeof value === 'string' ? value : null;

export function compactPresentation(snapshot, evidenceSha256) {
  if (snapshot?.presentation?.schemaVersion !== 'deepside-nba-pick-presentation/1'
    || !Array.isArray(snapshot.presentation.picks) || !/^[a-f0-9]{64}$/.test(evidenceSha256)) throw new Error('NBA_COMPACT_INPUT_INVALID');
  const explanations = {};
  const probabilityIds = new Set(snapshot.researchRankingIds?.MOST_LIKELY ?? []);
  const valueIds = new Set(snapshot.researchRankingIds?.BEST_VALUE ?? []);
  const cards = snapshot.presentation.picks.filter(pick => pick.subject?.kind === 'PLAYER_PROP').map(pick => {
    const source = pick.provisionalModel?.provenance ?? {};
    const shared = { history: (pick.researchCandidate?.history ?? []).filter(item => typeof item === 'string').slice(0, 3),
      missing: [...new Set((pick.researchCandidate?.missing ?? pick.missing ?? []).filter(item => typeof item === 'string'))].slice(0, 3),
      evidence: (pick.researchEvidence ?? []).filter(item => item && typeof item === 'object'
        && typeof item.source === 'string' && /^https:\/\//.test(item.source) && typeof item.detail === 'string').slice(0, 2).map(item => ({
        detail: item.detail.slice(0, 400), stance: text(item.stance), sourceUrl: item.source, observedAt: text(item.observedAt) })) };
    const explanationRef = digest(JSON.stringify(shared));
    explanations[explanationRef] = shared;
    return { id: text(pick.candidateId), evidenceRef: `${evidenceSha256}:${text(pick.candidateId) ?? ''}`, explanationRef,
      gameId: text(pick.subject.gameId), playerId: pick.subject.player?.id ?? null, player: text(pick.subject.player?.name),
      team: text(pick.researchCandidate?.team), opponent: text(pick.researchCandidate?.opponent),
      market: text(pick.subject.market?.label), marketKey: text(pick.subject.market?.key),
      line: finite(pick.subject.market?.line), side: text(pick.subject.market?.side),
      book: text(source.sportsbook), price: finite(source.americanOdds), quoteTimestamp: text(source.quoteTimestamp),
      evaluatedAt: text(source.evaluatedAt), tipoff: text(pick.researchCandidate?.gameTime),
      projection: finite(pick.provisionalModel?.expectedStat), uncertainty: finite(pick.provisionalModel?.statUncertainty),
      researchProbability: probabilityIds.has(pick.candidateId) ? finite(pick.provisionalModel?.probability) : null,
      researchEV: valueIds.has(pick.candidateId) ? finite(pick.provisionalModel?.evPercent) : null,
      availability: text(pick.researchCandidate?.injuryStatus), validation: 'UNVALIDATED', disposition: 'RESEARCH_ONLY' };
  });
  return { schema: 'deepside-nba-compact-research/1', slateDate: snapshot.slateDate,
    generatedAt: snapshot.generatedAt, evidenceSha256, cards, explanations };
}