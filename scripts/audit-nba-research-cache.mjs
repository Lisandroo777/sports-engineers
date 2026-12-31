import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import { syncBuiltinESMExports } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = 'reports/nba-v2/real-cache-audit-2026-10-30';
const forbidden = /^(?:node_modules|\.git|\.vercel|\.env.*|.*(?:credential|secret|token).*|vercel.*)$/i;
const synthetic = /fixture|synthetic|test[ _-]*(?:qb|player|book|game|event)|mock|example\.com/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const safePath = value => value.split(path.sep).map(part => part === '' || /^[\w. -]+$/.test(part) ? part : `redacted-${digest(part).slice(0, 12)}`).join('/');
const iso = value => {
  const timestamp = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(timestamp) && Math.abs(timestamp) <= 8.64e15 ? new Date(timestamp).toISOString() : null;
};

export function blockNetwork() {
  let attempts = 0;
  const originals = [];
  const deny = () => { attempts++; throw new Error('Offline cache audit: network forbidden'); };
  for (const [object, field] of [[globalThis, 'fetch'], [http, 'request'], [http, 'get'], [https, 'request'],
    [https, 'get'], [net, 'connect'], [net, 'createConnection'], [net.Socket.prototype, 'connect'],
    [tls, 'connect'], [dgram, 'createSocket']]) {
    originals.push([object, field, object[field]]);
    object[field] = deny;
  }
  syncBuiltinESMExports();
  return { attempts: () => attempts, restore() {
    for (const [object, field, original] of originals) object[field] = original;
    syncBuiltinESMExports();
  } };
}

export function discoverRoots(root, temporaryDirectory = '/private/tmp') {
  const roots = new Set([path.join(root, '.cache'), path.join(root, 'reports/nba-v2')]);
  const errors = [];
  function discover(directory, depth) {
    if (depth > 8) { errors.push({ path: safePath(directory), reason: 'Discovery depth limit' }); return; }
    let entries;
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); }
    catch { errors.push({ path: safePath(directory), reason: 'Directory unavailable' }); return; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || forbidden.test(entry.name)) continue;
      const location = path.join(directory, entry.name);
      if (entry.name === '.cache' || location.endsWith('/reports/nba-v2') || /^\.next[^/]*$/.test(entry.name)) {
        roots.add(entry.name.startsWith('.next') ? path.join(location, 'cache') : location);
      } else if (entry.name !== 'public' && entry.name !== 'data') discover(location, depth + 1);
    }
  }
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory() && /^\.next/.test(entry.name)) roots.add(path.join(root, entry.name, 'cache'));
  }
  try {
    for (const entry of fs.readdirSync(temporaryDirectory, { withFileTypes: true })) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && entry.name.startsWith('deepside')) discover(path.join(temporaryDirectory, entry.name), 0);
    }
  } catch { errors.push({ path: safePath(temporaryDirectory), reason: 'Temporary directory unavailable' }); }
  return { roots: [...roots].sort(), errors };
}

function inspect(value) {
  let fixture = false;
  let nba = false;
  let provider = false;
  const candidates = [];
  const arrays = [];
  let nodes = 0;
  function visit(item, field, depth) {
    if (++nodes > 500000 || depth > 40) throw new Error('JSON traversal limit');
    if (typeof item === 'string') {
      if (synthetic.test(item)) fixture = true;
      if (/^(nba|basketball_nba)$/.test(item) || /basketball_nba|nba:research/.test(item)) nba = true;
      if (['source', 'provider'].includes(field) && /^(?:the[- ]odds[- ]api|espn|nba\.com)$/i.test(item)) provider = true;
      if (field === 'body') { try { visit(JSON.parse(item), 'decodedBody', depth + 1); } catch { /* Non-JSON fetch bodies are not research. */ } }
      return;
    }
    if (!item || typeof item !== 'object') return;
    if (Array.isArray(item)) {
      if (/^(?:candidates|gameCandidates|picks|recommendations)$/.test(field)) {
        arrays.push({ kind: field, count: item.length });
        for (const candidate of item) if (candidate && typeof candidate === 'object') candidates.push(candidate);
      }
      for (const child of item) visit(child, field, depth + 1);
    } else for (const [name, child] of Object.entries(item)) visit(child, name, depth + 1);
  }
  visit(value, '', 0);
  return { fixture, nba, provider, candidates, arrays };
}

export async function auditCache({ root = ROOT, roots, discoveryErrors = [] } = {}) {
  const guard = blockNetwork();
  const nowMs = Date.now();
  const records = [];
  const errors = [...discoveryErrors];
  const rootStatuses = [];
  const seen = new Set();
  const realCandidates = 0;
  let syntheticCandidates = 0;
  let unverifiedCandidates = 0;
  const analyzerCalls = 0;
  const rankings = [];
  try {
    async function walk(directory) {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((first, second) => first.name.localeCompare(second.name))) {
        if (entry.isSymbolicLink() || forbidden.test(entry.name)) continue;
        const location = path.join(directory, entry.name);
        if (entry.isDirectory()) { await walk(location); continue; }
        if (!entry.isFile() || (!entry.name.endsWith('.json') && !location.includes('/fetch-cache/')) || location.startsWith(path.join(root, REPORT))) continue;
        const canonical = fs.realpathSync(location);
        if (seen.has(canonical)) continue;
        seen.add(canonical);
        const metadata = { path: safePath(location), bytes: fs.statSync(location).size };
        if (metadata.bytes > 32 * 1024 * 1024) { errors.push({ ...metadata, reason: 'File size limit' }); continue; }
        let value;
        try { value = JSON.parse(fs.readFileSync(location, 'utf8')); }
        catch { errors.push({ ...metadata, reason: 'Invalid JSON' }); continue; }
        try {
          if (value?.sessionEncoding === 'deflate-base64-v1' && typeof value.compressedSession === 'string') {
            value = { ...value, session: JSON.parse(inflateSync(Buffer.from(value.compressedSession, 'base64'), { maxOutputLength: 32 * 1024 * 1024 }).toString('utf8')), compressedSession: undefined };
          }
          const inspected = inspect(value);
          const timestamps = Object.fromEntries(['cachedAt', 'savedAt', 'expiresAt'].filter(field => value?.[field] != null).map(field => [field, { epochMs: typeof value[field] === 'number' ? value[field] : null, iso: iso(value[field]) }]));
          const expires = timestamps.expiresAt?.iso ? Date.parse(timestamps.expiresAt.iso) : NaN;
          const saved = timestamps.savedAt?.iso ?? timestamps.cachedAt?.iso;
          const freshness = !saved || !Number.isFinite(expires) ? 'UNKNOWN' : Date.parse(saved) > nowMs ? 'FUTURE_INVALID' : expires <= nowMs ? 'EXPIRED' : 'WITHIN_STORED_TTL';
          const manifest = /(?:artifact-files|freeze|backtest).*\.json$/.test(entry.name) && inspected.candidates.length === 0;
          const classification = manifest ? 'ARCHIVE_METADATA_NOT_RESEARCH' : inspected.fixture ? 'SYNTHETIC' : !inspected.nba ? 'NON_NBA_OR_METADATA' : inspected.candidates.length === 0 ? 'NBA_EMPTY_OR_NON_CANDIDATE' : inspected.provider ? 'NBA_PROVIDER_ATTRIBUTED_UNVERIFIED' : 'NBA_UNVERIFIED';
          const count = inspected.candidates.length;
          if (inspected.fixture) syntheticCandidates += count;
          else unverifiedCandidates += count;
          records.push({ ...metadata, sha256: digest(fs.readFileSync(location)), classification, syntheticMarkers: inspected.fixture, nbaEvidence: inspected.nba, freshness, timestamps, candidateArrays: inspected.arrays, candidateOccurrences: count });
        } catch { errors.push({ ...metadata, reason: 'Unsupported or malformed JSON payload' }); }
      }
    }
    for (const directory of roots ?? discoverRoots(root).roots) {
      const exists = fs.existsSync(directory);
      rootStatuses.push({ path: safePath(directory), exists });
      if (exists) { try { await walk(directory); } catch { errors.push({ path: safePath(directory), reason: 'Directory read failed' }); } }
    }
    return {
      schemaVersion: 1, auditedAt: new Date(nowMs).toISOString(), nowMs,
      policy: { offline: true, readsEnvironment: false, writesCaches: false, timeTravel: false, outputContainsRawPayloads: false, authenticity: 'Names and provider labels alone do not verify provenance. No source is promoted to real without a verified retained provider receipt and matching research input.' },
      roots: rootStatuses, counts: { jsonFiles: records.length, errors: errors.length,
        syntheticFiles: records.filter(record => record.classification === 'SYNTHETIC').length,
        metadataFilesWithSyntheticReferences: records.filter(record => record.classification === 'ARCHIVE_METADATA_NOT_RESEARCH' && record.syntheticMarkers).length,
        nbaFiles: records.filter(record => record.nbaEvidence && record.classification !== 'SYNTHETIC').length,
        expiredFiles: records.filter(record => record.freshness === 'EXPIRED').length,
        candidateOccurrences: records.reduce((sum, record) => sum + record.candidateOccurrences, 0),
        syntheticCandidateOccurrences: syntheticCandidates, unverifiedCandidateOccurrences: unverifiedCandidates,
        verifiedRealCandidateOccurrences: realCandidates, currentEligible: rankings.length, historicalRankings: 0, analyzerCalls, networkAttempts: guard.attempts() },
      analyzer: { status: analyzerCalls ? 'EXECUTED' : 'NOT_RUN_NO_VERIFIED_REAL_INPUT', normalizer: 'lib/nba/presentation/adapter.ts#buildPickPresentation', ranker: 'lib/nba/researchRankings.ts#rankNBAResearchCandidates' },
      rankings, records, errors,
      limitations: ['File and candidate occurrence counts are not unique player counts; copied worktrees and nested arrays may duplicate records.',
        'Expired or unknown-freshness artifacts are historical evidence only, not active research.',
        'Synthetic payloads and unverified archives are never ranked as real. No statistics or scores are invented.',
        'No network, Redis, environment files, deployment credentials, or live provider verification was used.',
        'This audit does not authenticate nonempty archives from names or provider labels. Any such candidates require receipt-to-input provenance review before analyzer execution; see unverifiedCandidateOccurrences.',
        'Shared normalizer and ranking behavior is covered only by an explicitly synthetic regression test, not represented as a real cache ranking.'],
    };
  } finally { guard.restore(); }
}

export function markdownReport(report) {
  return `# Real NBA Cache Audit\n\nAudited at: ${report.auditedAt} (Date.now(): ${report.nowMs}).\n\n## Result\n\nVerified real candidate occurrences: ${report.counts.verifiedRealCandidateOccurrences}. Current eligible: ${report.counts.currentEligible}. Historical rankings: ${report.counts.historicalRankings}.\n\nNo actual player rankings are available from verified real retained research inputs. Fixture data is not real research.\n\n## Counts\n\n\`\`\`json\n${JSON.stringify(report.counts, null, 2)}\n\`\`\`\n\n## Evidence\n\n${report.records.filter(record => record.nbaEvidence || record.classification === 'SYNTHETIC').map(record => `- ${record.path}: ${record.classification}; ${record.freshness}; candidate occurrences ${record.candidateOccurrences}; saved/cached ${record.timestamps.savedAt?.iso ?? record.timestamps.cachedAt?.iso ?? 'unknown'}; expires ${record.timestamps.expiresAt?.iso ?? 'unknown'}.`).join('\n')}\n\n## Analyzer\n\n${report.analyzer.status}. Shared normalizer: ${report.analyzer.normalizer}. Shared ranker: ${report.analyzer.ranker}. No clock overrides or freshness relabeling.\n\n## Limitations\n\n${report.limitations.map(item => `- ${item}`).join('\n')}\n- Scan errors: ${report.errors.length}; details and inspected roots are in the JSON report.\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const discovered = discoverRoots(ROOT);
  const report = await auditCache({ roots: discovered.roots, discoveryErrors: discovered.errors });
  fs.writeFileSync(path.join(ROOT, REPORT + '.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(ROOT, REPORT + '.md'), markdownReport(report));
  console.log(JSON.stringify({ auditedAt: report.auditedAt, counts: report.counts }));
}