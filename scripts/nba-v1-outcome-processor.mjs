import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { link, lstat, mkdir, open, readFile, readdir, realpath, unlink } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { createGunzip } from 'node:zlib';
import path from 'node:path';
import { assessNBAV1Prospective } from '../lib/nba/prediction/v1ProspectiveEligibility.mjs';
import { fetchNBAV1FinalSummary, gradeNBAV1StatisticalOutcome } from '../lib/nba/prediction/v1StatisticalGrade.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const hashFile = async file => { const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex'); };
const syncDir = async dir => { const handle = await open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { await handle.sync(); } finally { await handle.close(); } };

export async function processNBAV1Outcomes({ runDirectory, outcomeDirectory, fetcher = fetch }) {
  if (!path.isAbsolute(runDirectory) || !path.isAbsolute(outcomeDirectory) || path.normalize(runDirectory) !== runDirectory
    || path.normalize(outcomeDirectory) !== outcomeDirectory || await realpath(runDirectory) !== runDirectory) throw new Error('NBA_V1_OUTCOME_PATH_INVALID');
  await mkdir(outcomeDirectory, { recursive: true, mode: 0o700 });
  const info = await lstat(outcomeDirectory);
  if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0
    || await realpath(outcomeDirectory) !== outcomeDirectory) throw new Error('NBA_V1_OUTCOME_PATH_UNSAFE');
  const manifest = JSON.parse(await readFile(path.join(runDirectory, 'manifest.json'), 'utf8'));
  if (manifest.schema !== 'deepside-nba-finder-run/1' || manifest.model !== 'NBA_MODEL_V1'
    || manifest.classification !== 'RESEARCH_ONLY_PROSPECTIVE_UNASSESSED' || !Number.isFinite(Date.parse(manifest.capturedAt ?? ''))
    || !Array.isArray(manifest.files) || manifest.files.some(file => !/^[a-zA-Z0-9.-]+$/.test(file.name)
      || !/^[a-f0-9]{64}$/.test(file.sha256))) throw new Error('NBA_V1_OUTCOME_MANIFEST_INVALID');
  const byName = new Map(manifest.files.map(file => [file.name, file.sha256]));
  if (byName.size !== manifest.files.length || byName.get('records.jsonl.gz') !== manifest.recordsSha256
    || byName.get('public-sources.json') !== manifest.sourcesSha256 || !byName.has('plan.json')) throw new Error('NBA_V1_OUTCOME_MANIFEST_INVALID');
  for (const file of manifest.files) if (await hashFile(path.join(runDirectory, file.name)) !== file.sha256) throw new Error('NBA_V1_OUTCOME_CAPTURE_TAMPERED');
  const plan = JSON.parse(await readFile(path.join(runDirectory, 'plan.json'), 'utf8'));
  const { planSha256, ...unsigned } = plan;
  if (planSha256 !== manifest.planSha256 || sha(JSON.stringify(unsigned)) !== planSha256 || !Array.isArray(plan.games)) throw new Error('NBA_V1_OUTCOME_PLAN_INVALID');
  const sources = JSON.parse(await readFile(path.join(runDirectory, 'public-sources.json'), 'utf8'));
  for (const item of sources.responses ?? []) if (typeof item.bodyBase64 !== 'string'
    || sha(Buffer.from(item.bodyBase64, 'base64')) !== item.sha256) throw new Error('NBA_V1_OUTCOME_SOURCE_INVALID');
  for (const item of sources.officialReports ?? []) if (typeof item.bodyBase64 !== 'string'
    || sha(Buffer.from(item.bodyBase64, 'base64')) !== item.source?.recordId) throw new Error('NBA_V1_OUTCOME_SOURCE_INVALID');
  const receipts = new Map();
  for (const game of plan.games) {
    if (!/^[a-f0-9]{32}$/.test(game.eventId) || !byName.has(`${game.eventId}.receipt.json`)) throw new Error('NBA_V1_OUTCOME_RECEIPT_INVALID');
    const receipt = JSON.parse(await readFile(path.join(runDirectory, `${game.eventId}.receipt.json`), 'utf8'));
    const body = Buffer.from(receipt.bodyBase64 ?? '', 'base64');
    if (receipt.eventId !== game.eventId || receipt.planSha256 !== planSha256 || sha(body) !== receipt.bodySha256) throw new Error('NBA_V1_OUTCOME_RECEIPT_INVALID');
    receipts.set(game.eventId, { ...receipt, data: JSON.parse(body.toString('utf8')) });
  }
  const existing = (await readdir(outcomeDirectory)).filter(name => /^\d{16}\.json$/.test(name)).sort();
  const history = [];
  for (const [index, name] of existing.entries()) {
    if (name !== `${String(index).padStart(16, '0')}.json`) throw new Error('NBA_V1_OUTCOME_HISTORY_INVALID');
    const bytes = await readFile(path.join(outcomeDirectory, name));
    const record = JSON.parse(bytes.toString('utf8'));
    if (record.previousSha256 !== (history.at(-1)?.hash ?? null)
      || record.runRecordsSha256 !== manifest.recordsSha256 || !Array.isArray(record.outcomes)
      || record.outcomes.some(outcome => typeof outcome.bodyBase64 !== 'string'
        || sha(Buffer.from(outcome.bodyBase64, 'base64')) !== outcome.sha256)) throw new Error('NBA_V1_OUTCOME_HISTORY_INVALID');
    history.push({ ...record, hash: sha(bytes) });
  }
  const outcomes = new Map((history.at(-1)?.outcomes ?? []).map(outcome => [outcome.gameId, {
    bytes: Buffer.from(outcome.bodyBase64, 'base64'), observedAt: outcome.observedAt, sourceUrl: outcome.sourceUrl }]));
  const unresolvedCorrections = [];
  for (const game of plan.games) {
    if (Date.now() <= Date.parse(game.scheduledStart)) continue;
    try {
      const current = await fetchNBAV1FinalSummary(game, fetcher);
      if (outcomes.has(game.gameId)) {
        const summary = JSON.parse(current.bytes.toString('utf8'));
        const competitions = summary.header?.competitions;
        if (summary.header?.id !== game.gameId || !Array.isArray(competitions) || competitions.length !== 1
          || competitions[0].id !== game.gameId || Date.parse(competitions[0].date ?? '') !== Date.parse(game.scheduledStart)
          || competitions[0].status?.type?.completed !== true || competitions[0].status.type.state !== 'post'
          || competitions[0].status.type.name !== 'STATUS_FINAL') { unresolvedCorrections.push(game.gameId); continue; }
      }
      outcomes.set(game.gameId, current);
    } catch { }
  }
  const lines = createInterface({ input: createReadStream(path.join(runDirectory, 'records.jsonl.gz')).pipe(createGunzip()), crlfDelay: Infinity });
  let header;
  const grades = [];
  const seen = new Set();
  const actualReviewIds = new Set();
  const report = { schema: 'deepside-nba-v1-performance/1', model: 'NBA_MODEL_V1', validation: 'UNVALIDATED',
    sportsbookSettlement: 'UNVERIFIED', considered: 0, prospective: 0, ineligible: 0, pending: 0, ungradable: 0,
    graded: 0, reviewEligible: 0, wins: 0, losses: 0, pushes: 0, byMarket: {}, byProbabilityBand: {},
    reviewCohort: { graded: 0, wins: 0, losses: 0, pushes: 0 }, unresolvedCorrections };
  for await (const line of lines) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (!header) { if (row.type !== 'header' || row.planSha256 !== planSha256 || row.sourcesSha256 !== manifest.sourcesSha256) throw new Error('NBA_V1_OUTCOME_RECORDS_INVALID'); header = row; continue; }
    if (row.type !== 'candidate') throw new Error('NBA_V1_OUTCOME_RECORDS_INVALID');
    const candidate = row.candidate;
    if (!candidate?.nbaPrediction) continue;
    if (typeof candidate.id !== 'string' || seen.has(candidate.id)) throw new Error('NBA_V1_OUTCOME_DUPLICATE_CANDIDATE');
    seen.add(candidate.id);
    if (candidate.nbaPrediction.eligibleForReview === true) actualReviewIds.add(candidate.id);
    report.considered++;
    const game = plan.games.find(item => item.gameId === candidate.gameId && item.eventId === candidate.eventId);
    const eligibility = assessNBAV1Prospective({ candidate, game, receipt: receipts.get(candidate.eventId), publicSources: sources, capturedAt: manifest.capturedAt });
    if (!eligibility.eligible) { report.ineligible++; continue; }
    report.prospective++;
    const outcome = outcomes.get(game.gameId);
    if (!outcome) { report.pending++; continue; }
    let grade;
    try { grade = gradeNBAV1StatisticalOutcome({ candidate, game, summaryBytes: outcome.bytes, observedAt: outcome.observedAt }); }
    catch { report.pending++; continue; }
    if (grade.status !== 'GRADED') { report.ungradable++; continue; }
    const probability = candidate.nbaPrediction.probabilities[candidate.side];
    const key = sha(JSON.stringify([manifest.recordsSha256, candidate.id]));
    const cohort = header.reviewEligibleCandidateIds?.includes(candidate.id) ? 'REVIEW_ELIGIBLE' : 'RESEARCH_UNIVERSE';
    grades.push({ key, candidateId: candidate.id, gameId: game.gameId, market: candidate.market, probability, cohort,
      grade: grade.grade, actual: grade.actual, sourceSha256: grade.sourceSha256 });
    report.graded++;
    if (cohort === 'REVIEW_ELIGIBLE') {
      report.reviewEligible++;
      report.reviewCohort.graded++;
      report.reviewCohort[grade.grade === 'WIN' ? 'wins' : grade.grade === 'LOSS' ? 'losses' : 'pushes']++;
    }
    report[grade.grade === 'WIN' ? 'wins' : grade.grade === 'LOSS' ? 'losses' : 'pushes']++;
    for (const [bucket, name] of [[report.byMarket, candidate.market], [report.byProbabilityBand, `${Math.floor(probability * 10) * 10}-${Math.floor(probability * 10) * 10 + 9}%`]]) {
      bucket[name] ??= { count: 0, wins: 0, losses: 0, pushes: 0 };
      bucket[name].count++;
      bucket[name][grade.grade === 'WIN' ? 'wins' : grade.grade === 'LOSS' ? 'losses' : 'pushes']++;
    }
  }
  if (!header) throw new Error('NBA_V1_OUTCOME_RECORDS_INVALID');
  if (!Array.isArray(header.reviewEligibleCandidateIds) || new Set(header.reviewEligibleCandidateIds).size !== header.reviewEligibleCandidateIds.length
    || header.reviewEligibleCandidateIds.length !== actualReviewIds.size
    || header.reviewEligibleCandidateIds.some(id => !actualReviewIds.has(id))) throw new Error('NBA_V1_OUTCOME_REVIEW_COHORT_INVALID');
  if (outcomes.size === 0) return { status: 'PENDING', report };
  if (unresolvedCorrections.length) return { status: 'CONFLICT', report };
  const savedOutcomes = [...outcomes.entries()].map(([gameId, outcome]) => ({ gameId, observedAt: outcome.observedAt,
    sourceUrl: outcome.sourceUrl, sha256: sha(outcome.bytes), bodyBase64: outcome.bytes.toString('base64') }));
  const digest = sha(JSON.stringify([grades, savedOutcomes.map(({ gameId, sha256 }) => ({ gameId, sha256 }))]));
  if (history.at(-1)?.gradesSha256 === digest) return { status: 'UNCHANGED', report };
  const record = { version: 1, kind: 'STATISTICAL_ONLY', sportsbookSettlement: 'UNVERIFIED', runRecordsSha256: manifest.recordsSha256,
    observedAt: new Date().toISOString(), previousSha256: history.at(-1)?.hash ?? null, gradesSha256: digest,
    outcomes: savedOutcomes, grades, report };
  const bytes = Buffer.from(JSON.stringify(record));
  const hash = sha(bytes);
  const temporary = path.join(outcomeDirectory, `.pending-${randomUUID()}`);
  const target = path.join(outcomeDirectory, `${String(history.length).padStart(16, '0')}.json`);
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  try { await link(temporary, target); await syncDir(outcomeDirectory); }
  catch (error) { if (error.code === 'EEXIST') throw new Error('NBA_V1_OUTCOME_CONCURRENT_UPDATE'); throw error; }
  finally { await unlink(temporary); }
  return { status: 'CREATED', report, revisionSha256: hash };
}