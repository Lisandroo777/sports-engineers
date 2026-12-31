import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

const require = createRequire(import.meta.url);
const { getDocumentProxy, extractTextItems } = require(
  '/private/tmp/deepside-private-preview-8FF2wv/source/node_modules-build/unpdf');
const sourceRoot = '/private/tmp/deepside-v1-workflow-performance-10-expiry-recovery-N1SqQZ';
const fixture = JSON.parse(readFileSync(join(sourceRoot, 'slate-start-browser-fixture.json'), 'utf8'));
const root = mkdtempSync('/private/tmp/deepside-v1-workflow-performance-10-expiry-recovery-');
const redis = join(root, 'redis');
const archive = join(root, 'archive');
const intelligence = join(root, 'intelligence');
mkdirSync(redis);
mkdirSync(archive);
cpSync(join(sourceRoot, 'intelligence'), intelligence, { recursive: true });

fixture.runId = randomUUID();
fixture.redisSocket = join(redis, 'redis.sock');
fixture.slateStart.archiveDirectory = archive;
fixture.slateStart.intelligenceArchiveDirectory = intelligence;

const oldReport = fixture.responses.find(([url]) => url.endsWith('.pdf'));
if (!oldReport) throw new Error('SYNTHETIC_REPORT_PDF_MISSING');
const pdfDocument = await getDocumentProxy(new Uint8Array(Buffer.from(oldReport[1], 'base64')),
  { isEvalSupported: false, maxImageSize: 1_000_000 });
const extracted = await extractTextItems(pdfDocument);
const pages = extracted.items.map(page => page.filter(item => item.str.trim()).map(item => {
  const text = item.str.replace('Injury Report: 12/11/26 03:45 PM', 'Injury Report: 12/11/26 11:45 PM')
    .replaceAll('12/11/2026', '12/12/2026');
  if (/[^\x20-\x7e]/.test(text)) throw new Error('SYNTHETIC_REPORT_UNSUPPORTED_TEXT');
  const escaped = text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
  return `BT /F1 8 Tf 1 0 0 1 ${item.x.toFixed(3)} ${item.y.toFixed(3)} Tm (${escaped}) Tj ET`;
}).join('\n'));

const objects = [];
objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
const pageIds = pages.map((_, index) => 4 + index * 2);
objects[2] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
for (let index = 0; index < pages.length; index += 1) {
  const pageId = pageIds[index];
  const contentId = pageId + 1;
  const content = Buffer.from(pages[index], 'ascii');
  objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>`;
  objects[contentId] = Buffer.concat([
    Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'),
    content,
    Buffer.from('\nendstream', 'ascii'),
  ]);
}

let pdf = Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'binary');
const offsets = [0];
for (let index = 1; index < objects.length; index += 1) {
  offsets[index] = pdf.length;
  const body = typeof objects[index] === 'string' ? Buffer.from(objects[index], 'ascii') : objects[index];
  pdf = Buffer.concat([pdf, Buffer.from(`${index} 0 obj\n`, 'ascii'), body, Buffer.from('\nendobj\n', 'ascii')]);
}
const xref = pdf.length;
let table = `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
for (let index = 1; index < objects.length; index += 1) {
  table += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
}
table += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
pdf = Buffer.concat([pdf, Buffer.from(table, 'ascii')]);

const reportUrl = 'https://ak-static.cms.nba.com/referee/injury/Injury-Report_2026-12-11_11_45PM.pdf';
fixture.responses = fixture.responses.map(([url, encoded]) => {
  if (url.endsWith('.pdf')) return [reportUrl, pdf.toString('base64')];
  const body = Buffer.from(encoded, 'base64').toString('utf8');
  const updatedUrl = url.replace('dates=20261211', 'dates=20261212');
  const updatedBody = body.replaceAll('2026-12-12T03:00:00.000Z', '2026-12-13T03:00:00.000Z')
    .replace('Injury-Report_2026-12-11_03_45PM.pdf', 'Injury-Report_2026-12-11_11_45PM.pdf');
  return [updatedUrl, Buffer.from(updatedBody).toString('base64')];
});
fixture.date = '2026-12-12';
fixture.slateStart.tipoff = '2026-12-13T03:00:00.000Z';
fixture.slateStart.staleInitialQuoteEvents = fixture.slateStart.games.map(game => game.eventId);
fixture.slateStart.initialQuoteAgeMs = 280000;
fixture.slateStart.interrupt = false;
fixture.slateStart.creditCeiling = 900;

const verification = await getDocumentProxy(new Uint8Array(pdf), { isEvalSupported: false, maxImageSize: 1_000_000 });
const parsed = await extractTextItems(verification);
const text = parsed.items.flat().map(item => item.str).join(' ');
if (!text.includes('Injury Report: 12/11/26 11:45 PM') || !text.includes('12/12/2026')) {
  throw new Error('SYNTHETIC_REPORT_REWRITE_INVALID');
}
writeFileSync(join(root, 'slate-start-browser-fixture.json'), JSON.stringify(fixture));
console.log(JSON.stringify({ root, fixture: join(root, 'slate-start-browser-fixture.json'),
  redisSocket: fixture.redisSocket, date: fixture.date, tipoff: fixture.slateStart.tipoff, reportUrl,
  pages: parsed.items.length, slateDateRows: (text.match(/12\/12\/2026/g) ?? []).length,
  staleQuotes: fixture.slateStart.staleInitialQuoteEvents.length, creditCeiling: fixture.slateStart.creditCeiling }));
