import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument, DomUtils } from 'htmlparser2';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';
import { TARGET, sha256 } from './isolated-nba-test-safety.mjs';

export const OFFICIAL_INDEX = 'https://official.nba.com/nba-injury-report-2026-27-season/';
let stage = 'INPUT_VALIDATION';
export function publishedReports(html) {
  const dom = parseDocument(html);
  return [...new Set(DomUtils.getElementsByTagName('a', dom.children, true).flatMap(node => {
    try {
      const url = new URL(node.attribs.href, OFFICIAL_INDEX);
      return url.origin === 'https://ak-static.cms.nba.com' && !url.search && !url.hash
        && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(AM|PM)\.pdf$/.test(url.pathname)
        ? [url.href] : [];
    } catch { return []; }
  }))];
}
export function reportTime(url) {
  const match = /Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2})_(\d{2})(AM|PM)\.pdf$/.exec(url);
  assert.ok(match, 'PUBLISHED_REPORT_FILENAME_REQUIRED');
  const hour = Number(match[2]) % 12 + (match[4] === 'PM' ? 12 : 0);
  const local = `${match[1]}T${String(hour).padStart(2, '0')}:${match[3]}:00`;
  const probe = new Date(`${local}Z`);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' })
    .formatToParts(probe).find(part => part.type === 'timeZoneName').value;
  const offset = Number(zone.replace('GMT', ''));
  assert.ok([-4, -5].includes(offset));
  return Date.parse(`${local}Z`) - offset * 3600000;
}
export function explicitStatusSummary(claims, eligiblePlayerIds, now = Date.now()) {
  const statuses = ['AVAILABLE', 'PROBABLE', 'QUESTIONABLE', 'DOUBTFUL', 'OUT'];
  const valid = claims.filter(row => row.gameId === TARGET.gameId && [8, 20].includes(row.teamId)
    && row.topic === 'INJURY' && row.qualifier === 'EXPLICIT' && statuses.includes(row.value)
    && row.playerIds?.length === 1 && eligiblePlayerIds.includes(row.playerIds[0])
    && Number.isFinite(Date.parse(row.reportedAt)) && Date.parse(row.reportedAt) <= now
    && now - Date.parse(row.reportedAt) <= 6 * 3600000
    && Date.parse(row.appliesFrom) <= Date.parse(TARGET.tipoff) && Date.parse(TARGET.tipoff) < Date.parse(row.appliesUntil));
  const explicit = [];
  for (const id of eligiblePlayerIds) {
    const rows = valid.filter(row => row.playerIds[0] === id).sort((a, b) => Date.parse(b.reportedAt) - Date.parse(a.reportedAt));
    if (!rows.length) continue;
    const latest = rows.filter(row => row.reportedAt === rows[0].reportedAt);
    explicit.push({ playerId: id, status: new Set(latest.map(row => row.value)).size === 1 ? latest[0].value : 'CONFLICTED',
      reportedAt: rows[0].reportedAt });
  }
  return { explicit, omittedPlayers: eligiblePlayerIds.filter(id => !explicit.some(row => row.playerId === id)),
    explicitAvailablePlayers: explicit.filter(row => row.status === 'AVAILABLE').length,
    omissionMeaning: 'NOT_REPORTED_OR_UNRESOLVED_NOT_AVAILABLE' };
}

export function reportFormattedIdentities(identities, rows) {
  return identities.map(identity => {
    const parts = identity.name.trim().split(/\s+/);
    const formatted = parts.length > 1 ? `${parts.at(-1)}, ${parts.slice(0, -1).join(' ')}` : null;
    const matching = rows.some(row => row.playerName === formatted
      && row.teamName === (identity.teamId === 8 ? TARGET.home : identity.teamId === 20 ? TARGET.away : ''));
    return { ...identity, aliases: matching ? [...identity.aliases, formatted] : [...identity.aliases] };
  });
}

async function main() {
  const replay = process.argv[2] === '--replay-local';
  assert.ok(replay || process.argv[2] === '--collect-free-local');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const revision = JSON.parse(readFileSync(resolve(root, 'reports/AGENT_3A_EVENT_BINDING_REVISION.json')));
  const checkpoint = JSON.parse(readFileSync(resolve(revision.checkpoint.localDirectory, 'pre-dispatch-inputs.json')));
  assert.equal(sha256(JSON.stringify(checkpoint.snapshot)), checkpoint.sha256);
  const inputs = checkpoint.snapshot.inputs;
  const eligible = inputs.players.filter(row => row.eligible);
  const historyRoot = resolve(root, '.cache/nba-official-availability');
  const output = replay ? readdirSync(historyRoot).map(name => resolve(historyRoot, name))
    .filter(path => existsSync(resolve(path, 'report.pdf'))).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]
    : resolve(historyRoot, new Date().toISOString().replaceAll(':', '-'));
  assert.ok(output, 'NO_RETAINED_OFFICIAL_REPORT');
  mkdirSync(output, { recursive: true, mode: 0o700 });
  const receipts = replay ? JSON.parse(readFileSync(resolve(output, 'receipts.json'))) : [];
  const get = async (url, kind) => {
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { accept: kind === 'PDF' ? 'application/pdf' : 'text/html' } });
    assert.ok(response.ok && !response.redirected, `SOURCE_UNAVAILABLE_${response.status}`);
    assert.ok(response.headers.get('content-type')?.includes(kind === 'PDF' ? 'application/pdf' : 'text/html'), 'SOURCE_TYPE_MISMATCH');
    assert.ok(Number(response.headers.get('content-length') ?? 0) <= 5000000, 'SOURCE_TOO_LARGE');
    const chunks = []; let length = 0;
    for await (const chunk of response.body) { length += chunk.length; assert.ok(length <= 5000000, 'SOURCE_TOO_LARGE'); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks);
    const receipt = { url, fetchedAt: new Date().toISOString(), sha256: sha256(bytes), byteLength: bytes.length };
    receipts.push(receipt);
    writeFileSync(resolve(output, kind === 'PDF' ? 'report.pdf' : 'index.html'), bytes, { mode: 0o600 });
    writeFileSync(resolve(output, 'receipts.json'), JSON.stringify(receipts, null, 2), { mode: 0o600 });
    return { bytes, receipt };
  };
  stage = 'OFFICIAL_INDEX';
  const index = replay ? { bytes: readFileSync(resolve(output, 'index.html')) } : await get(OFFICIAL_INDEX, 'HTML');
  if (replay) { globalThis.fetch = async () => { throw new Error('OFFLINE_NETWORK_DENIED'); };
    assert.equal(sha256(index.bytes), receipts[0].sha256); }
  const now = Date.now();
  const links = publishedReports(index.bytes.toString()).filter(url => reportTime(url) <= now)
    .sort((a, b) => reportTime(b) - reportTime(a));
  assert.ok(links.length, 'NO_PUBLISHED_PAST_REPORT_LINKS');
  stage = 'PUBLISHED_REPORT';
  const pdf = replay ? { bytes: readFileSync(resolve(output, 'report.pdf')), receipt: receipts[1] } : await get(links[0], 'PDF');
  assert.equal(sha256(pdf.bytes), pdf.receipt.sha256, 'REPORT_DIGEST_MISMATCH');
  assert.ok(publishedReports(index.bytes.toString()).includes(pdf.receipt.url), 'REPORT_NOT_PUBLISHED_ON_RETAINED_INDEX');
  const hook = installLocalTypeScriptLoader();
  try {
    stage = 'REPORT_EXTRACTION_AND_IDENTITY';
    const adapter = await import('../lib/nba/intelligence/adapters/officialInjuries.ts');
    const parsed = adapter.parseOfficialItems(await adapter.extractOfficialPdf(pdf.bytes));
    assert.ok(parsed.reportedAt && Date.parse(parsed.reportedAt) === reportTime(pdf.receipt.url)
      && Date.parse(parsed.reportedAt) <= Date.parse(pdf.receipt.fetchedAt), 'REPORT_TIMESTAMP_NOT_VERIFIED');
    const document = adapter.officialReportRevision(parsed, pdf.bytes, pdf.receipt.url, pdf.receipt.fetchedAt);
    const baseIdentities = inputs.players.map(row => ({ espnId: row.identity.id, nbaId: null, name: row.identity.name, aliases: [],
      teamId: row.identity.team.id, validFrom: checkpoint.snapshot.retainedAt, validTo: new Date(Date.parse(TARGET.tipoff) + 1).toISOString() }));
    const identities = reportFormattedIdentities(baseIdentities, parsed.rows);
    const target = { gameId: TARGET.gameId, homeTeamId: 8, awayTeamId: 20, startsAt: TARGET.tipoff,
      basketballDate: TARGET.date, matchupAliases: ['PHI@DET'] };
    const bound = adapter.officialReportClaims(parsed, document, target, [
      { teamId: 8, names: ['Detroit Pistons'] }, { teamId: 20, names: ['Philadelphia 76ers'] } ], identities);
    const summary = explicitStatusSummary(bound.claims, eligible.map(row => row.identity.id));
    const { buildNBAIntelligence } = await import('../lib/nba/intelligence/engine.ts');
    const intelligence = buildNBAIntelligence({ target, asOf: new Date().toISOString(), documents: [document],
      claims: bound.claims, identities, sources: undefined, researchContexts: [], missing: bound.missing });
    writeFileSync(resolve(output, 'intelligence-snapshot.json'), JSON.stringify(intelligence, null, 2), { mode: 0o600 });
    const { createFileIntelligenceStore } = await import('../lib/nba/intelligence/store.ts');
    const archivePath = resolve(output, 'intelligence-archive');
    const store = createFileIntelligenceStore(archivePath);
    const identityBytes = JSON.stringify(identities, null, 2);
    mkdirSync(archivePath, { recursive: true, mode: 0o700 });
    const identityPath = resolve(archivePath, 'identities.json');
    if (existsSync(identityPath)) assert.equal(readFileSync(identityPath, 'utf8'), identityBytes, 'LOCAL_IDENTITY_ARCHIVE_CHANGED');
    else writeFileSync(identityPath, identityBytes, { flag: 'wx', mode: 0o600 });
    await store.putDocument(document);
    await store.putClaims(bound.claims);
    await store.putSnapshot(intelligence);
    const result = { status: 'OFFICIAL_SOURCE_COLLECTED_LOCAL_ONLY', checkedAt: new Date().toISOString(),
      reportSource: pdf.receipt, reportPublishedAt: parsed.reportedAt, parseIssues: parsed.issues,
      targetReportRows: parsed.rows.filter(row => row.gameDate === TARGET.date && row.matchup === 'PHI@DET'),
      targetClaims: bound.claims, missing: bound.missing, summary,
      identityFormatting: identities.filter(row => row.aliases.length).map(row => ({ playerId: row.espnId, name: row.name,
        reportName: row.aliases[0], method: 'EXACT_VERIFIED_FULL_NAME_SURNAME_COMMA_GIVEN_ORDER' })),
      intelligenceClaims: intelligence.claims.map(row => ({ playerIds: row.claim.playerIds, value: row.claim.value,
        verification: row.verification, state: row.state, reasons: row.reasons })),
      localIntelligenceArchive: archivePath,
      archiveActivation: 'Collector writes local evidence only. The isolated runner separately requires manifest-pinned archive/report bytes, fresh roster identities and current exact-game claims before using loadNBAGameIntelligence. No Production activation.',
      newExplicitAvailableWithEightGameCoverage: summary.explicit.filter(row => row.status === 'AVAILABLE'
        && eligible.some(player => player.identity.id === row.playerId && player.coverage.sufficient)).length,
      descriptivePotentialAfterOfficialEvidence: eligible.filter(player => {
        const status = summary.explicit.find(row => row.playerId === player.identity.id)?.status
          ?? inputs.quoteIndependentModelInputs.find(row => row.playerId === player.identity.id)?.researchContext.sections.availability.status;
        return !['OUT', 'DOUBTFUL', 'CONFLICTED'].includes(status);
      }).length,
      modelRankingsProduced: 0, sportsbookRequests: 0, productionWrites: 0,
      evidenceLimitations: ['Prior checkpoint identity/history context is not renewed by this report',
        'Explicit status is not a guaranteed lineup or minutes; role, context, eight-game and price gates still apply',
        'Report omission and missing submission are never clearance', 'No new odds or model evaluation was requested'] };
    writeFileSync(resolve(output, replay ? 'availability-replayed.json' : 'availability.json'), JSON.stringify(result, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ ...result, targetClaims: undefined, targetReportRows: result.targetReportRows.map(row => ({
      playerName: row.playerName, teamName: row.teamName, status: row.status })), outputDirectory: output }, null, 2));
  } finally { hook.deregister(); }
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.log(JSON.stringify({ status: 'OFFICIAL_COLLECTION_STOPPED_NO_FALLBACK',
    stage, reason: /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'PARSE_OR_TRANSPORT_FAILED',
    transportCode: ['ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(error.cause?.code)
      ? error.cause.code : null, sportsbookRequests: 0, productionWrites: 0 })); process.exitCode = 1; }
}