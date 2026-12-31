export const NBA_PROSPECTIVE_LEDGER_SCHEMA_VERSION = 1 as const;
export const NBA_PROSPECTIVE_LEDGER_MODEL_VERSION = 'NBA_MODEL_V2_EARLY_SEASON' as const;
export const NBA_PROSPECTIVE_LEDGER_GRADING_VERSION = 'NBA_ESPN_BOXSCORE_V1' as const;
export const NBA_PROSPECTIVE_CUTOFF_MS = 60 * 60 * 1000;
export const NBA_PROSPECTIVE_FROZEN_FINGERPRINT = 'sha256:7ef116fc0238897c9637b811f43103d71bb28cb1b4c6b4c4cdc3397da7d701f7:0d82ab763958d3ce678b591023bcaa7cdcd44241cf4d7a2949a4fb8ab7a528b5:38b5a53753266d33d2aaab746f0cbc1770f87eac6925c4b01e96b1ba5dfe161a:6a988e05e2ae5b9c856cc4eab00d4296ef31b7f023ffb5f4be9cd741fb7801';

export type NBAProspectiveGrade = 'PENDING' | 'WIN' | 'LOSS' | 'PUSH' | 'VOID' | 'UNGRADABLE';
export type NBAProspectiveMarket = 'points' | 'rebounds' | 'assists';
export type NBAProspectiveDirection = 'over' | 'under';
export type NBAProspectiveProvenanceSource = 'THE_ODDS_API' | 'ESPN';

export interface NBAProspectiveInputReceipt {
  source: NBAProspectiveProvenanceSource;
  observedAt: string;
  sourceUpdatedAt: string;
  sourceId: string;
}

export interface NBAProspectiveSnapshotInput {
  modelRevision?: 'nba-v2-legacy-v1' | 'nba-v2-calibrated-v2-75pct';
  gameId: string;
  eventId: string;
  tipoff: string;
  homeTeam: string;
  awayTeam: string;
  playerId: number;
  player: string;
  team: string;
  opponent: string;
  market: NBAProspectiveMarket;
  direction: NBAProspectiveDirection;
  line: number;
  sportsbook: string;
  americanOdds: number;
  oppositeAmericanOdds: number;
  noVigProbability: number;
  probability: number;
  expectedStat: number;
  standardDeviation: number;
  priorSeasonGames: number;
  currentSeasonGames: number;
  inputs: {
    priorSeason: unknown;
    currentSeason: unknown;
    availability: unknown;
    role: unknown;
    matchup: unknown;
    quote: unknown;
    receipts: NBAProspectiveInputReceipt[];
  };
}

export interface NBAProspectivePredictionSnapshot {
  modelRevision: 'nba-v2-legacy-v1' | 'nba-v2-calibrated-v2-75pct';
  schemaVersion: typeof NBA_PROSPECTIVE_LEDGER_SCHEMA_VERSION;
  predictionId: string;
  lineageFromPredictionId: string | null;
  dedupeFingerprint: string;
  contentFingerprint: string;
  createdAt: string;
  cutoffAt: string;
  modelVersion: typeof NBA_PROSPECTIVE_LEDGER_MODEL_VERSION;
  frozenFingerprint: string;
  publishable: false;
  status: 'PREGAME_VALID';
  gameId: string;
  eventId: string;
  tipoff: string;
  homeTeam: string;
  awayTeam: string;
  playerId: number;
  player: string;
  team: string;
  opponent: string;
  market: NBAProspectiveMarket;
  direction: NBAProspectiveDirection;
  line: number;
  sportsbook: string;
  americanOdds: number;
  oppositeAmericanOdds: number;
  noVigProbability: number;
  probability: number;
  expectedStat: number;
  standardDeviation: number;
  priorSeasonGames: number;
  currentSeasonGames: number;
  inputs: NBAProspectiveSnapshotInput['inputs'];
}

export interface NBAProspectiveSettlementRevision {
  revisionId: string;
  predictionId: string;
  revisedAt: string;
  grade: Exclude<NBAProspectiveGrade, 'PENDING'>;
  actual: number | null;
  source: 'ESPN_BOXSCORE' | 'OPERATOR_ADJUDICATION';
  sourceGameId: string;
  gradingVersion: string;
  sourceSignature: string;
  reason: string | null;
  supersedesRevisionId: string | null;
}

export interface NBAProspectivePredictionRecord {
  snapshot: NBAProspectivePredictionSnapshot;
  currentGrade: NBAProspectiveGrade;
  currentActual: number | null;
  currentRevisionId: string | null;
}

export interface NBAProspectiveLedgerRepository {
  capture(snapshot: NBAProspectivePredictionSnapshot): Promise<{ created: boolean; record: NBAProspectivePredictionRecord }>;
  get(predictionId: string): Promise<NBAProspectivePredictionRecord | null>;
  list(options?: { offset?: number; limit?: number }): Promise<NBAProspectivePredictionRecord[]>;
  appendRevision(revision: NBAProspectiveSettlementRevision): Promise<{ created: boolean; record: NBAProspectivePredictionRecord }>;
  revisions(predictionId: string): Promise<NBAProspectiveSettlementRevision[]>;
}