import { parseDocument, DomUtils } from 'htmlparser2';
import { createHash } from 'node:crypto';
import { createIntelligenceRefresher, type AccessGrant } from '../lib/nba/intelligence/refresh';
import { MemoryIntelligenceStore } from '../lib/nba/intelligence/store';
import { extractOfficialPdf, parseOfficialItems, officialReportRevision, officialReportClaims, type ParsedOfficialReport } from '../lib/nba/intelligence/adapters/officialInjuries';
import { verifyClaims } from '../lib/nba/intelligence/verification';
import { INTELLIGENCE_SOURCES, sourceAllowsUrl } from '../lib/nba/intelligence/sources';
import type { TargetEvent, IdentityEntry } from '../lib/nba/intelligence/types';

export const sha256 = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const source = INTELLIGENCE_SOURCES.find(entry => entry.id === 'nba-official-injuries')!;
export interface LocalInput {
  targets: TargetEvent[];
  identities: IdentityEntry[];
  teams: Array<{ teamId: number; names: string[] }>;
  grants: AccessGrant[];
  indexUrls: string[];
  pdfUrls: string[];
}
export interface LocalArtifact {
  url: string; fetchedAt: string; sha256: string; bytes: Uint8Array;
  contentType: string; publishedAt: string | null; lastModified: string | null;
}

export function discoverOfficialReports(html: string, indexUrl: string): string[] {
  return [...new Set(DomUtils.getElementsByTagName('a', parseDocument(html).children, true).flatMap(node => {
    try {
      const url = new URL(node.attribs.href, indexUrl);
      return url.origin === 'https://ak-static.cms.nba.com' && !url.search && !url.hash && !url.username && !url.password
        && /^\/referee\/injury\/Injury-Report_\d{4}-\d{2}-\d{2}_\d{2}_\d{2}(AM|PM)\.pdf$/.test(url.pathname) ? [url.href] : [];
    } catch { return []; }
  }))];
}

export function verifyLocalReport(parsed: ParsedOfficialReport, artifact: LocalArtifact, input: LocalInput, asOf: string) {
  const document = officialReportRevision(parsed, artifact.bytes, artifact.url, artifact.fetchedAt);
  return input.targets.map(target => {
    const extracted = officialReportClaims(parsed, document, target, input.teams, input.identities);
    const cutoff = new Date(Math.min(Date.parse(asOf), Date.parse(target.startsAt))).toISOString();
    const claims = verifyClaims({ target, asOf, documents: [document], claims: extracted.claims, identities: input.identities, sources: [...INTELLIGENCE_SOURCES] }, cutoff);
    const unresolved = [...extracted.missing, ...claims.flatMap(record => record.state !== 'CURRENT' || record.verification !== 'OFFICIAL' ? record.reasons : [])];
    for (const teamId of [target.awayTeamId, target.homeTeamId]) {
      if (!claims.some(record => record.claim.teamId === teamId && record.claim.topic === 'INJURY' && record.state === 'CURRENT' && record.verification === 'OFFICIAL')) unresolved.push(`Team ${teamId}: no current verified injury rows; no clearance.`);
    }
    return { target, reportUrl: artifact.url, publishedAt: parsed.reportedAt, fetchedAt: artifact.fetchedAt, claims, unresolved: [...new Set(unresolved)], clearance: false as const };
  });
}

export async function collectLocal(input: LocalInput, options: { fetcher?: typeof fetch; now?: () => Date } = {}) {
  if (input.targets.length !== 2 || new Set(input.targets.map(target => target.gameId)).size !== 2
    || input.targets.some(target => target.basketballDate !== '2026-11-02' || !Number.isFinite(Date.parse(target.startsAt))
      || new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(target.startsAt)) !== target.basketballDate
      || target.homeTeamId === target.awayTeamId || !target.matchupAliases.length)) throw new Error('Exactly two distinct November 2, 2026 Eastern games with saved identity evidence required.');
  if (input.indexUrls.length > 2 || input.pdfUrls.length > 2) throw new Error('At most two explicit index URLs and two selected PDF URLs.');
  for (const url of [...input.indexUrls, ...input.pdfUrls]) {
    const parsed = new URL(url);
    if (!sourceAllowsUrl(source, url) || parsed.href !== url || parsed.search || parsed.hash) throw new Error('Exact official HTTPS URL required.');
  }
  if (input.indexUrls.some(url => new URL(url).hostname !== 'official.nba.com') || input.pdfUrls.some(url => !discoverOfficialReports(`<a href="${url}"></a>`, 'https://official.nba.com').includes(url))) throw new Error('Index/PDF source mismatch.');
  const now = options.now ?? (() => new Date());
  const artifacts: LocalArtifact[] = [];
  const issues: string[] = [];
  const store = new MemoryIntelligenceStore();
  const allowlist = new Set([...input.indexUrls, ...input.pdfUrls]);
  const fetcher: typeof fetch = async (request, init) => {
    if (typeof request !== 'string' || !allowlist.has(request) || init?.method !== 'GET' || init.redirect !== 'error') throw new Error('Outside explicit read-only allowlist.');
    const response = await (options.fetcher ?? fetch)(request, init);
    if (response.ok && response.body) {
      const limit = input.pdfUrls.includes(request) ? 5_000_000 : 2_000_000;
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.byteLength;
          if (size > limit) throw new Error('Local response size limit exceeded.');
          chunks.push(part.value);
        }
      } finally { await reader.cancel().catch(() => undefined); }
      const bytes = Buffer.concat(chunks);
      artifacts.push({ url: request, fetchedAt: now().toISOString(), sha256: sha256(bytes), bytes, contentType: response.headers.get('content-type') ?? '', publishedAt: null, lastModified: response.headers.get('last-modified') });
      return new Response(bytes, { status: response.status, headers: response.headers });
    }
    return response;
  };
  const refresh = createIntelligenceRefresher({ store, fetcher, now, maxRequests: 4 });
  const base = { grants: input.grants, target: input.targets[0], identities: input.identities, teams: input.teams };
  const discovery = await refresh.refresh({ ...base, requests: input.indexUrls.map(url => ({ sourceId: source.id, url, adapter: 'INJURY_INDEX' as const })) });
  const discovered = new Set(artifacts.filter(artifact => input.indexUrls.includes(artifact.url) && artifact.contentType.includes('text/html')).flatMap(artifact => discoverOfficialReports(Buffer.from(artifact.bytes).toString('utf8'), artifact.url)));
  const selected = input.pdfUrls.filter(url => discovered.has(url));
  for (const url of input.pdfUrls) if (!discovered.has(url)) issues.push(`${url}: not discovered in this run's official index; request not made.`);
  const collection = await refresh.refresh({ ...base, requests: selected.map(url => ({ sourceId: source.id, url, adapter: 'OFFICIAL_INJURY_PDF' as const })) });
  const verification: ReturnType<typeof verifyLocalReport> = [];
  for (const artifact of artifacts.filter(artifact => selected.includes(artifact.url) && artifact.contentType.includes('application/pdf'))) {
    try {
      const parsed = parseOfficialItems(await extractOfficialPdf(artifact.bytes));
      artifact.publishedAt = parsed.reportedAt;
      verification.push(...verifyLocalReport(parsed, artifact, input, now().toISOString()));
    } catch (error) { issues.push(`${artifact.url}: ${error instanceof Error ? error.message : 'PDF verification failed'}`); }
  }
  for (const target of input.targets) if (!verification.some(entry => entry.target.gameId === target.gameId)) issues.push(`Game ${target.gameId}: no collected official PDF verified; all player statuses unresolved; no clearance.`);
  return { schemaVersion: 1, mode: 'LOCAL_ONLY', observedAt: now().toISOString(), storageWrites: 0, productionWrites: 0, paidRequests: 0, clearance: false,
    targets: input.targets, artifacts, discovery, collection, discovered: [...discovered], verification, unresolved: [...discovery.missing, ...collection.missing, ...issues] };
}