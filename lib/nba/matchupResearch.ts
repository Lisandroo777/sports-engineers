export type EvidenceState = 'VERIFIED' | 'STATISTICALLY_INFERRED' | 'PROJECTED' | 'UNKNOWN';
export interface MatchupResearchCategory {
  category: 'offensive_scheme' | 'defensive_scheme' | 'individual_assignment' | 'positional_advantage' | 'shot_location' | 'starting_lineup' | 'rotation_minutes' | 'teammate_absence' | 'travel_rest' | 'pace_environment';
  state: EvidenceState;
  detail: string;
  sourceIds: string[];
}

export function classifyMatchupResearch(input: {
  evidenceIds?: readonly string[];
  lineupLevel?: 'PROJECTED' | 'REPORTED' | 'OFFICIALLY_CONFIRMED' | 'UNKNOWN';
  assignmentVerified?: boolean;
  defenseSchemeVerified?: boolean;
  travelEvidenceVerified?: boolean;
  paceEvidenceVerified?: boolean;
}): MatchupResearchCategory[] {
  const evidenceIds = input.evidenceIds ?? [];
  return [
    { category:'offensive_scheme', state: evidenceIds.some(id=>id==='opponent.offense.points'||id==='opponent.offense.shotMix') ? 'STATISTICALLY_INFERRED' : 'UNKNOWN', detail:'Team-level shot-mix and offensive production only; no coaching scheme assertion.', sourceIds:evidenceIds.filter(id=>id.startsWith('opponent.offense')) },
    { category:'defensive_scheme', state:input.defenseSchemeVerified?'VERIFIED':'UNKNOWN', detail:input.defenseSchemeVerified?'Verified defensive-scheme evidence.':'Switch/drop/zone coverage and assigned defense are not verified.', sourceIds:evidenceIds.filter(id=>id.includes('defensiveScheme')) },
    { category:'individual_assignment', state:input.assignmentVerified?'VERIFIED':'UNKNOWN', detail:input.assignmentVerified?'Verified individual defensive assignment.':'No individual defender assignment is inferred from box scores.', sourceIds:evidenceIds.filter(id=>id.includes('positionMatchup')) },
    { category:'positional_advantage', state:'UNKNOWN', detail:'Box-score position labels do not establish positional matchup advantage.', sourceIds:evidenceIds.filter(id=>id.includes('positionMatchup')) },
    { category:'shot_location', state:'UNKNOWN', detail:'Paint totals do not establish rim attempts or shot-location compatibility.', sourceIds:evidenceIds.filter(id=>id==='opponent.allowed.paint') },
    { category:'starting_lineup', state:input.lineupLevel&&input.lineupLevel!=='UNKNOWN'? (input.lineupLevel==='OFFICIALLY_CONFIRMED'?'VERIFIED':'PROJECTED'):'UNKNOWN', detail:input.lineupLevel&&input.lineupLevel!=='UNKNOWN'?`Lineup classification: ${input.lineupLevel}.`:'Starting lineup is unknown.', sourceIds:evidenceIds.filter(id=>id.includes('lineup')) },
    { category:'rotation_minutes', state:'UNKNOWN', detail:'Minutes changes require verified role or restriction evidence.', sourceIds:evidenceIds.filter(id=>id.includes('rotation')||id.includes('restriction')) },
    { category:'teammate_absence', state:'STATISTICALLY_INFERRED', detail:'Teammate absence cohorts may change opportunity; causality and redistribution remain unproven.', sourceIds:evidenceIds.filter(id=>id.includes('injuryNetwork')) },
    { category:'travel_rest', state:input.travelEvidenceVerified?'VERIFIED':'UNKNOWN', detail:input.travelEvidenceVerified?'Verified travel/rest evidence.':'Travel itinerary and fatigue effects are unknown.', sourceIds:evidenceIds.filter(id=>id.includes('schedule')||id.includes('rest')) },
    { category:'pace_environment', state:input.paceEvidenceVerified?'STATISTICALLY_INFERRED':'UNKNOWN', detail:input.paceEvidenceVerified?'Team possessions are a low-reliability box-score pace proxy.':'Verified pace or game environment is unknown.', sourceIds:evidenceIds.filter(id=>id==='opponent.paceEstimate') },
  ];
}
