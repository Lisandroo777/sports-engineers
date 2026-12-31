import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? process.cwd());
const require = createRequire(join(root, 'package.json'));
const server = join(root, '.next/server');
const runtime = require(join(server, 'webpack-runtime.js'));
require(join(server, 'app/api/nba/research/manual-run/route.js'));
let adapterId;
for (const name of readdirSync(join(server, 'chunks'))) {
  if (!/^\d+\.js$/.test(name)) continue;
  const chunk = require(join(server, 'chunks', name));
  runtime.C(chunk);
  for (const [id, factory] of Object.entries(chunk.modules ?? {})) {
    if (String(factory).includes('Bounded valid PDF required.')) {
      assert.equal(adapterId, undefined, 'Multiple PDF adapter modules found.');
      adapterId = id;
    }
  }
}
assert(adapterId, 'Bundled official PDF adapter missing.');
const adapter = runtime(adapterId);
const extract = Object.values(adapter).find(value => typeof value === 'function'
  && String(value).includes('Bounded valid PDF required.'));
assert(extract, 'Bundled PDF extraction export missing.');
const stream = 'BT /F1 12 Tf 30 750 Td (Bundled NBA PDF fixture) Tj ET';
const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];
let pdf = '%PDF-1.4\n';
const offsets = [];
for (const [index, object] of objects.entries()) {
  offsets.push(pdf.length);
  pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
}
const xref = pdf.length;
pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
const pages = await extract(new TextEncoder().encode(pdf));
assert(pages.flat().map(item => item.str).join(' ').includes('Bundled NBA PDF fixture'));
const trace = JSON.parse(readFileSync(join(server, 'app/api/nba/research/manual-run/route.js.nft.json'), 'utf8'));
assert(trace.files.some(file => file.endsWith('/unpdf/dist/index.cjs')), 'Worker entry absent from route trace.');
assert(trace.files.some(file => file.endsWith('/unpdf/dist/pdfjs.mjs')), 'Worker PDF engine absent from route trace.');
console.log(JSON.stringify({ bundledPDFExtraction: 'PASS', workerPackageTraced: true, source: 'SYNTHETIC_PDF', paidRequests: 0 }));