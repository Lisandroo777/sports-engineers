import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SEED, sha, prepare, update, transport, writeState, readState, output, easternDate, correctionReview } from './nba-v1-watchlist-history.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_OUT = 'reports/nba-v2/nba-v1-watchlist';

export async function main(args = process.argv.slice(2)) {
  const [command, ...flags] = args;
  assert.ok(['prepare', 'update', 'replay', 'inspect', 'records', 'review-correction'].includes(command), 'Use prepare|replay|update|inspect|records|review-correction');
  const options = {};
  for (const flag of flags) {
    const match = flag.match(/^--(state|out|date|receipts|summary)=(.+)$/);
    if (flag === '--allow-free-new-games') { options.live = true; continue; }
    assert.ok(match && !Object.hasOwn(options, match[1]), 'Unknown or duplicate argument');
    options[match[1]] = match[2];
  }
  const allowed = { prepare: ['out'], inspect: ['state'], records: ['state'], replay: ['state', 'date', 'receipts', 'out'],
    update: ['state', 'date', 'out', 'live'], 'review-correction': ['state', 'summary', 'out'] }[command];
  assert.ok(Object.keys(options).every(key => allowed.includes(key)), 'Argument not allowed for command');
  const directory = resolve(ROOT, options.out ?? DEFAULT_OUT);
  if (command === 'prepare') {
    const reportText = await readFile(resolve(ROOT, SEED, 'report.json'), 'utf8');
    const sourceText = await readFile(resolve(ROOT, SEED, 'transport.source.json'), 'utf8');
    const state = await prepare(JSON.parse(reportText), JSON.parse(sourceText), {
      inputHashes: { report: sha(reportText), transport: sha(sourceText), seedDirectory: SEED },
    });
    const saved = await writeState(directory, state);
    console.log(JSON.stringify({ state: saved.path, sha256: saved.sha256, networkRequests: 0, ...output(state) }, null, 2));
    return saved;
  }
  assert.ok(options.state, '--state is required');
  const previous = await readState(resolve(ROOT, options.state));
  if (command === 'records') {
    const records = { stateSha256: previous.sha256, contract: previous.payload.contract, records: previous.payload.observations };
    console.log(JSON.stringify(records, null, 2));
    return records;
  }
  if (command === 'inspect') {
    console.log(JSON.stringify({ state: previous.path, sha256: previous.sha256, ...output(previous.payload) }, null, 2));
    return previous;
  }
  if (command === 'review-correction') {
    assert.ok(options.summary, '--summary receipt JSON required');
    const source = JSON.parse(await readFile(resolve(ROOT, options.summary), 'utf8'));
    const review = { ...correctionReview(previous.payload, source), previousStateSha256: previous.sha256 };
    await mkdir(directory, { recursive: true });
    const path = resolve(directory, `correction-review-${sha(JSON.stringify(review))}.json`);
    await writeFile(path, JSON.stringify(review, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ review: path, stateUnchanged: previous.path }));
    return review;
  }
  assert.equal(resolve(dirname(previous.path)), directory, 'Updates must append beside parent; set --out to parent directory');
  if (command === 'update') assert.ok(options.live, 'Live requires --allow-free-new-games');
  if (command === 'replay') assert.ok(options.receipts && options.date, 'Offline replay requires --receipts and --date');
  const saved = command === 'replay' ? JSON.parse(await readFile(resolve(ROOT, options.receipts), 'utf8')) : null;
  const boundary = transport({ saved });
  const state = await update(previous.payload, { date: options.date ?? easternDate(new Date().toISOString()), fetchSource: boundary.fetchSource });
  const changed = JSON.stringify(state) !== JSON.stringify(previous.payload);
  const result = changed ? await writeState(directory, state, previous) : previous;
  console.log(JSON.stringify({ state: result.path, sha256: result.sha256, changed,
    networkRequests: saved ? 0 : boundary.requests.length, requestedURLs: boundary.requests, ...output(state) }, null, 2));
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}