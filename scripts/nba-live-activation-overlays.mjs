import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const ts = require('typescript');

function functionBody(text, name) {
  const ast = ts.createSourceFile('release.ts', text, ts.ScriptTarget.Latest, true);
  const matches = ast.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.equal(matches.length, 1, `Missing/ambiguous release guard: ${name}`);
  const body = matches[0].body;
  assert(body);
  return { start: body.getStart(ast), end: body.end, text: body.getText(ast) };
}
function replaceBody(text, name, replacement) {
  const body = functionBody(text, name);
  return text.slice(0, body.start) + replacement + text.slice(body.end);
}

export function liveNBAOddsClient(sealed, canonical) {
  let restored = sealed;
  for (const name of ['isPaidRefreshAllowed', 'reservePaidRequest']) {
    restored = replaceBody(restored, name, functionBody(canonical, name).text);
  }
  assert.equal(restored, canonical, 'Odds client contains changes beyond the two reviewed guard bodies.');
  const allowed = functionBody(restored, 'isPaidRefreshAllowed').text;
  restored = replaceBody(restored, 'isPaidRefreshAllowed', allowed.replace('{',
    "{\n  if (sport !== 'nba' || process.env.NBA_FULL_SLATE_PAID_RESEARCH !== 'true') return false;"));
  const reserve = functionBody(restored, 'reservePaidRequest').text;
  return replaceBody(restored, 'reservePaidRequest', reserve.replace('{',
    "{\n  if (!/^\\/sports\\/basketball_nba(?:\\/|$)/.test(path)) throw new OddsRefreshNotAuthorizedError('This release permits bounded NBA acquisition only.');"));
}

export function operatorOnlyPaidAuthorization(sealed) {
  return replaceBody(sealed, 'isPaidResearchRequestAuthorized', `{
  if (typeof window !== 'undefined') return false;
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\\S+)$/)?.[1] ?? null;
  return matchesSecret(bearer, process.env.PAID_RESEARCH_OPERATOR_SECRET);
}`);
}