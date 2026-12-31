import { getNBAPlayerGameLogs } from '../stats';
import { getNBASchedule } from '../schedule';
import { nbaResearchSlateDate } from '../prediction/researchReceipt';
import { validateNBAProspectiveSnapshot } from './core';
import { selectNBAProspectiveCandidates } from './coordinatedCapture';
import { redisNBAProspectiveLedgerRepository } from './redisStore';
import type { NBAProspectivePredictionRecord } from './types';

const MINIMUM_BETS = 1000;

function integrityVerified(record: NBAProspectivePredictionRecord) {
  try { validateNBAProspectiveSnapshot(record.snapshot); return true; }
  catch { return false; }
}

function profitUnits(odds: number, grade: string) {
  if (grade === 'PUSH' || grade === 'VOID') return 0;
  if (grade !== 'WIN') return -1;
  return odds > 0 ? odds / 100 : 100 / -odds;
}

function brier(records: NBAProspectivePredictionRecord[]) {
  const rows = records.filter(record => ['WIN', 'LOSS'].includes(record.currentGrade) && record.currentActual != null);
  return rows.length ? rows.reduce((sum, record) => sum + (record.snapshot.probability - (record.currentGrade === 'WIN' ? 1 : 0)) ** 2, 0) / rows.length : null;
}

function noVigBrier(records: NBAProspectivePredictionRecord[]) {
  const rows = records.filter(record => ['WIN', 'LOSS'].includes(record.currentGrade) && record.currentActual != null);
  return rows.length ? rows.reduce((sum, record) => sum + (record.snapshot.noVigProbability - (record.currentGrade === 'WIN' ? 1 : 0)) ** 2, 0) / rows.length : null;
}

function logLoss(records: NBAProspectivePredictionRecord[], field: 'probability' | 'noVigProbability') {
  const rows = records.filter(record => ['WIN', 'LOSS'].includes(record.currentGrade) && record.currentActual != null);
  return rows.length ? rows.reduce((sum, record) => sum - (record.currentGrade === 'WIN'
    ? Math.log(record.snapshot[field]) : Math.log1p(-record.snapshot[field])), 0) / rows.length : null;
}

function calibrationError(records: NBAProspectivePredictionRecord[]) {
  const rows = records.filter(record => ['WIN', 'LOSS'].includes(record.currentGrade));
  if (!rows.length) return null;
  const bins = Array.from({ length: 10 }, (_, bin) => rows.filter(record => Math.min(9, Math.floor(record.snapshot.probability * 10)) === bin));
  return bins.reduce((total, bin) => bin.length ? total + bin.length / rows.length
    * Math.abs(bin.reduce((sum, record) => sum + record.snapshot.probability, 0) / bin.length
      - bin.filter(record => record.currentGrade === 'WIN').length / bin.length) : total, 0);
}

function roiConfidenceInterval(records: NBAProspectivePredictionRecord[], iterations = 10000) {
  const settled = records.filter(record => ['WIN', 'LOSS'].includes(record.currentGrade));
  const games = new Map<string, NBAProspectivePredictionRecord[]>();
  for (const record of settled) games.set(record.snapshot.gameId, [...(games.get(record.snapshot.gameId) ?? []), record]);
  const clusters = [...games.values()];
  if (!clusters.length) return null;
  let seed = 0x4e424156;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000;
  const samples: number[] = [];
  for (let index = 0; index < iterations; index += 1) {
    const sample = Array.from({ length: clusters.length }, () => clusters[Math.floor(random() * clusters.length)]).flat();
    samples.push(sample.reduce((sum, record) => sum + profitUnits(record.snapshot.americanOdds, record.currentGrade), 0) / sample.length);
  }
  samples.sort((a, b) => a - b);
  return [samples[Math.floor(iterations * 0.025)], samples[Math.floor(iterations * 0.975)]] as [number, number];
}

export async function settleNBAProspectivePredictions(now = new Date()) {
  const records = await listAllNBAProspectiveRecords();
  return settleNBAProspectiveRecords(records, now);
}

export async function settleNBAProspectiveRecords(records: NBAProspectivePredictionRecord[], now = new Date(), dependencies: {
  schedule?: typeof getNBASchedule;
  playerLogs?: typeof getNBAPlayerGameLogs;
  appendRevision?: typeof redisNBAProspectiveLedgerRepository.appendRevision;
} = {}) {
  const scheduleLoader = dependencies.schedule ?? getNBASchedule;
  const scheduleCache = new Map<string, Awaited<ReturnType<typeof getNBASchedule>>>();
  let unchanged = 0;
  let pending = 0;
  let awaitingBookSettlement = 0;
  let integrityUnverified = 0;
  for (const record of records) {
    if (!integrityVerified(record)) { integrityUnverified += 1; continue; }
    if (record.currentGrade !== 'PENDING') { unchanged += 1; continue; }
    const snapshot = record.snapshot;
    if (Date.parse(snapshot.tipoff) > now.getTime()) { pending += 1; continue; }
    const date = nbaResearchSlateDate(snapshot.tipoff);
    if (!scheduleCache.has(date)) scheduleCache.set(date, await scheduleLoader(date).catch(() => []));
    const game = scheduleCache.get(date)?.find(row => row.id === snapshot.gameId);
    if (!game?.completed) { pending += 1; continue; }
    pending += 1;
    awaitingBookSettlement += 1;
  }
  return { scanned: records.length, settled: 0, unchanged, pending, awaitingBookSettlement, ungradable: 0, integrityUnverified };
}

export async function getNBAProspectiveValidationReport(sourceRecords?: NBAProspectivePredictionRecord[]) {
  const allRecords = sourceRecords ?? await listAllNBAProspectiveRecords();
  const records = allRecords.filter(integrityVerified);
  const integrityUnverified = allRecords.length - records.length;
  const settledRecords = records.filter(record => ['WIN', 'LOSS', 'PUSH'].includes(record.currentGrade));
  const betRecords = selectNBAProspectiveCandidates(records).filter(record => ['WIN', 'LOSS'].includes(record.currentGrade));
  const units = betRecords.reduce((sum, record) => sum + profitUnits(record.snapshot.americanOdds, record.currentGrade), 0);
  const roi = betRecords.length ? units / betRecords.length : null;
  const marketResults = Object.fromEntries((['points', 'rebounds', 'assists'] as const).map(market => {
    const group = betRecords.filter(record => record.snapshot.market === market);
    const groupUnits = group.reduce((sum, record) => sum + profitUnits(record.snapshot.americanOdds, record.currentGrade), 0);
    return [market, { bets: group.length, roi: group.length ? groupUnits / group.length : null }];
  }));
  const chronological = [...betRecords].sort((a, b) => Date.parse(a.snapshot.tipoff) - Date.parse(b.snapshot.tipoff));
  const midpoint = Math.floor(chronological.length / 2);
  const marketCriteria = Object.values(marketResults).every(group => group.bets < 200 || (group.roi ?? -Infinity) > 0);
  const roi95 = roiConfidenceInterval(betRecords);
  const calibration = calibrationError(records);
  const modelBrier = brier(records);
  const marketBrier = noVigBrier(records);
  const byPlayer = new Map<number, number>();
  const playerProfit = new Map<number, number>();
  for (const row of betRecords) {
    byPlayer.set(row.snapshot.playerId, (byPlayer.get(row.snapshot.playerId) ?? 0) + 1);
    playerProfit.set(row.snapshot.playerId, (playerProfit.get(row.snapshot.playerId) ?? 0) + profitUnits(row.snapshot.americanOdds, row.currentGrade));
  }
  const maxPlayerShare = betRecords.length ? Math.max(...byPlayer.values()) / betRecords.length : null;
  const topTenPlayers = new Set([...playerProfit].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([playerId]) => playerId));
  const withoutTopTen = betRecords.filter(record => !topTenPlayers.has(record.snapshot.playerId));
  const withoutTopTenRoi = withoutTopTen.length
    ? withoutTopTen.reduce((sum, record) => sum + profitUnits(record.snapshot.americanOdds, record.currentGrade), 0) / withoutTopTen.length : null;
  const diagnosticCriteria = {
    minimumBets: betRecords.length >= MINIMUM_BETS,
    roiLower95AboveZero: roi95 != null && roi95[0] > 0,
    calibrationEceAtMost03: calibration != null && calibration <= 0.03,
    brierWithin0005OfNoVig: modelBrier != null && marketBrier != null && modelBrier <= marketBrier + 0.005,
    perMarketStability: marketCriteria,
    positiveChronologicalHalves: chronological.length >= 2 && [chronological.slice(0, midpoint), chronological.slice(midpoint)]
      .every(half => half.length > 0 && half.reduce((sum, row) => sum + profitUnits(row.snapshot.americanOdds, row.currentGrade), 0) / half.length > 0),
    playerConcentrationAtMost5Percent: maxPlayerShare != null && maxPlayerShare <= 0.05,
    positiveWithoutTopTenPlayers: withoutTopTenRoi != null && withoutTopTenRoi > 0,
    snapshotChronologyConsistent: records.length ? records.every(record => record.snapshot.status === 'PREGAME_VALID'
      && Date.parse(record.snapshot.createdAt) <= Date.parse(record.snapshot.cutoffAt)) : null,
  };
  return {
    modelVersion: 'NBA_MODEL_V2_EARLY_SEASON', frozenFingerprint: records[0]?.snapshot.frozenFingerprint ?? null,
    publishable: false, outcome: 'PROSPECTIVE_RESEARCH_ONLY',
    validationEligible: false, diagnosticOnly: true, legacyGradesVerified: false,
    limitations: ['Legacy grades are unverified against sportsbook settlement.',
      'Selections are reconstructed, not a durable pregame selection cohort; diagnostics do not establish eligibility or zero leakage.'],
    counts: { capturedPredictions: allRecords.length, integrityVerified: records.length, integrityUnverified,
      legacyGradesUnverified: allRecords.filter(record => record.currentGrade !== 'PENDING').length,
      settled: settledRecords.length, bets: betRecords.length,
      pending: records.filter(record => record.currentGrade === 'PENDING').length,
      wins: records.filter(record => record.currentGrade === 'WIN').length,
      losses: records.filter(record => record.currentGrade === 'LOSS').length,
      pushes: records.filter(record => record.currentGrade === 'PUSH').length,
      void: records.filter(record => record.currentGrade === 'VOID').length,
      ungradable: records.filter(record => record.currentGrade === 'UNGRADABLE').length },
    roi, roi95, expectedCalibrationError: calibration, brier: modelBrier, noVigMarketBrier: marketBrier,
    logLoss: logLoss(records, 'probability'), noVigMarketLogLoss: logLoss(records, 'noVigProbability'),
    roiWithoutTopTenPlayers: withoutTopTenRoi, maxPlayerShare,
    byMarket: marketResults, frozenMinimumBets: MINIMUM_BETS,
    criteria: { minimumBets: null, roiLower95AboveZero: null, calibrationEceAtMost03: null,
      brierWithin0005OfNoVig: null, perMarketStability: null, positiveChronologicalHalves: null,
      playerConcentrationAtMost5Percent: null, positiveWithoutTopTenPlayers: null, zeroLeakage: null },
    diagnosticCriteria, progressPercentMeaning: 'DIAGNOSTIC_LEGACY_BETS_NOT_VALIDATION_PROGRESS',
    progressPercent: Math.min(100, betRecords.length / MINIMUM_BETS * 100),
    status: integrityUnverified > 0
      ? 'UNVALIDATED DIAGNOSTICS; legacy grades are unverified; integrity-unverified records are quarantined; no durable pregame selection cohort establishes validation eligibility.'
      : 'UNVALIDATED DIAGNOSTICS; legacy grades are unverified and no durable pregame selection cohort establishes validation eligibility.',
  };
}

export async function listAllNBAProspectiveRecords() {
  const records = [];
  for (let offset = 0; ; offset += 250) {
    const batch = await redisNBAProspectiveLedgerRepository.list({ offset, limit: 250 });
    records.push(...batch);
    if (batch.length < 250) return records;
  }
}