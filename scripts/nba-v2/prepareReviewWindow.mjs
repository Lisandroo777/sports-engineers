import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { installLocalTypeScriptLoader } from '../verify-nba-seasonal-research.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = async path => readFile(`${root}${path}`);
const freeze = JSON.parse(await read('reports/nba-v2/prospective-freeze-v1.json'));
const entries = [freeze.predictionLogic, freeze.diagnosticLogic, freeze.validationConstants, freeze.publicationCriteria];
for (const entry of entries) assert.equal(createHash('sha256').update(await read(entry.file)).digest('hex'), entry.sha256,
  'Frozen evidence changed: independent review required');
installLocalTypeScriptLoader();
const { prepareNBAReviewWindow } = await import('../../lib/nba/prospectiveLedger/reviewWindow.ts');
const now = new Date();
const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
const draft = prepareNBAReviewWindow({ startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 30 * 86400000).toISOString(),
  now: now.toISOString(), frozenFingerprint: `sha256:${entries.map(entry => entry.sha256).join(':')}`, remainingCredits: 58 });
const policyBytes = await read(freeze.publicationCriteria.file);
const criteria = JSON.parse(policyBytes);
const artifact = { ...draft, originalPolicy: { path: freeze.publicationCriteria.file, sha256: freeze.publicationCriteria.sha256,
  selectionRule: criteria.selectionRule, publicationCriteria: criteria.publicationCriteria },
  policyConflictRequiresReview: ['Original frozen policy names an already-accessed 2025-26 holdout; this new window needs independent registration, not a rewrite of the old policy.',
    'Existing offline evaluator uses 2,000 uncertainty resamples and diagnostic checks; original publication criteria require 10,000 plus every stability gate. Diagnostic pass alone is insufficient.',
    'Exact sportsbook void/participation rules need review: do not infer a void solely from fewer than five minutes.'] };
const directory = `${root}reports/nba-v2/model-review-2026-11-02`;
await mkdir(directory, { recursive: true });
await writeFile(`${directory}/prospective-window-draft.json`, JSON.stringify(artifact, null, 2), { flag: 'wx' });
console.log(JSON.stringify({ status: artifact.status, startsAt: artifact.startsAt, endsAt: artifact.endsAt,
  publishable: false, paidRequestsAuthorized: 0, productionWrites: 0, untouchedStatus: artifact.untouchedStatus }, null, 2));