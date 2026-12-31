import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const HASH = /^[a-f0-9]{64}$/;
const INITIAL = 'reports/nba-v2/next-live-execution-2026-11-01.json';
const DIRECTORIES = ['reports/.controlled-nba-executions', '.controlled-nba-executions'];
const MAX_CLOCK_SKEW_MS = 1000;
const credit = value => Number.isSafeInteger(value) && value >= 0;
const ledgerNumber = value => typeof value === 'string' && /^\d+$/.test(value) && credit(Number(value))
  ? Number(value) : credit(value) ? value : null;

export function readTrustedJSON(root, local) {
  root = resolve(root);
  const path = resolve(root, local);
  if (!path.startsWith(`${root}/`)) throw new Error('LOCAL_EVIDENCE_UNTRUSTED');
  const parents = [];
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const stat = lstatSync(parent);
    if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(parent) !== parent) throw new Error('LOCAL_EVIDENCE_UNTRUSTED');
    parents.push([parent, stat]);
    if (parent === root) break;
  }
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(descriptor);
    const verify = () => {
      const current = lstatSync(path);
      if (!stat.isFile() || current.isSymbolicLink() || current.dev !== stat.dev || current.ino !== stat.ino
        || current.size !== stat.size || current.mtimeMs !== stat.mtimeMs || realpathSync(path) !== path) throw new Error('LOCAL_EVIDENCE_UNTRUSTED');
      for (const [parent, identity] of parents) {
        const currentParent = lstatSync(parent);
        if (!currentParent.isDirectory() || currentParent.isSymbolicLink() || realpathSync(parent) !== parent
          || currentParent.dev !== identity.dev || currentParent.ino !== identity.ino) throw new Error('LOCAL_EVIDENCE_UNTRUSTED');
      }
    };
    verify();
    const receipt = JSON.parse(readFileSync(descriptor, 'utf8'));
    verify();
    return { receipt, identity: `${stat.dev}:${stat.ino}` };
  } finally { closeSync(descriptor); }
}

export function loadLocalExecutions(root) {
  const records = [];
  const blockers = [];
  try { records.push(readTrustedJSON(root, INITIAL)); }
  catch { blockers.push('INITIAL_EXECUTION_MISSING_OR_UNTRUSTED'); }
  for (const local of DIRECTORIES) {
    let found = false;
    try {
      const path = resolve(root, local);
      const stat = lstatSync(path);
      found = true;
      if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(path) !== path) throw new Error();
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        if (!HASH.test(entry.name) || !entry.isDirectory() || entry.isSymbolicLink()) {
          blockers.push('EXECUTION_DIRECTORY_ENTRY_UNTRUSTED');
          continue;
        }
        try {
          records.push({ ...readTrustedJSON(root, `${local}/${entry.name}/execution.json`), expectedHash: entry.name });
        } catch { blockers.push('EXECUTION_MISSING_OR_UNTRUSTED'); }
      }
      const current = lstatSync(path);
      if (current.dev !== stat.dev || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs) throw new Error();
    } catch (error) {
      if (found || error.code !== 'ENOENT') blockers.push('EXECUTION_DIRECTORY_UNTRUSTED');
    }
  }
  return { records, blockers };
}

export function summarizeBudget({ records, blockers: inputBlockers = [], ledger, now }) {
  const blockers = [...inputBlockers];
  const plans = new Map();
  const identities = new Map();
  let duplicateReceipts = 0;
  let localCompletedCredits = 0;
  let localDayCredits = 0;
  let latestCompletion = 0;
  const day = Number.isFinite(now) ? new Date(now).toISOString().slice(0, 10) : null;
  if (!records?.length) blockers.push('LOCAL_EXECUTION_EVIDENCE_MISSING');
  for (const { receipt, identity, expectedHash } of records ?? []) {
    const hash = receipt?.planSHA256;
    if (!HASH.test(hash ?? '') || !identity || (expectedHash && hash !== expectedHash)) {
      blockers.push('EXECUTION_IDENTITY_INVALID');
      continue;
    }
    if (identities.has(identity) && identities.get(identity) !== hash) {
      blockers.push('EXECUTION_PATH_IDENTITY_CONFLICT');
      continue;
    }
    identities.set(identity, hash);
    if (plans.has(hash)) {
      if (!isDeepStrictEqual(plans.get(hash), receipt)) blockers.push('DUPLICATE_PLAN_CONFLICT');
      else duplicateReceipts++;
      continue;
    }
    plans.set(hash, receipt);
    const completedAt = Date.parse(receipt.completedAt);
    const requests = receipt.paidRequests;
    if (receipt.status !== 'COMPLETED_ACTUAL_ROUTE' || !Number.isFinite(completedAt) || completedAt > now
      || !credit(receipt.creditsSpent) || !credit(receipt.reservedMaximum) || !Array.isArray(requests) || !requests.length
      || requests.some(request => !['RESPONSE_RECEIVED', 'RESPONSE_RECEIVED_NO_RETRY'].includes(request.status)
        || !credit(request.credits) || !credit(request.maximumCredits) || request.credits > request.maximumCredits)
      || requests.reduce((sum, request) => sum + request.credits, 0) !== receipt.creditsSpent
      || requests.reduce((sum, request) => sum + request.maximumCredits, 0) !== receipt.reservedMaximum) {
      blockers.push('EXECUTION_COST_OR_RESERVATION_UNRESOLVED');
      continue;
    }
    localCompletedCredits += receipt.creditsSpent;
    latestCompletion = Math.max(latestCompletion, completedAt);
    if (new Date(completedAt).toISOString().slice(0, 10) === day) localDayCredits += receipt.creditsSpent;
  }
  const account = ledger?.account;
  const daily = ledger?.day;
  const pending = ledgerNumber(account?.pending);
  const dailySpent = ledgerNumber(daily?.spent);
  const dailyActual = ledgerNumber(daily?.actual);
  const observed = ledgerNumber(account?.observed);
  const remaining = ledgerNumber(account?.remaining);
  const seconds = ledgerNumber(ledger?.serverTime?.[0]);
  const micros = ledgerNumber(ledger?.serverTime?.[1]);
  const ledgerAt = seconds === null || micros === null || micros > 999999 ? NaN : seconds * 1000 + micros / 1000;
  if (ledger?.readOnly !== true || ledger?.allowanceEvalInvoked !== false || !day
    || ledger?.dayKey !== `deepside:odds:auto:v2:day:${day}`
    || [pending, dailySpent, dailyActual, observed, remaining].includes(null)) blockers.push('LEDGER_EVIDENCE_MISSING_OR_INVALID');
  if (!Number.isFinite(ledgerAt) || ledgerAt - now > MAX_CLOCK_SKEW_MS || now - ledgerAt > 300000
    || observed === null || observed * 1000 > ledgerAt || ledgerAt - observed * 1000 > 300000
    || ledgerAt < latestCompletion) blockers.push('LEDGER_STALE_OR_PREDATES_EXECUTION');
  if (pending !== 0 || ['pending', 'unknown'].some(key =>
    (daily?.[key] !== undefined && ledgerNumber(daily[key]) !== 0)
    || (account?.[key] !== undefined && ledgerNumber(account[key]) !== 0))) blockers.push('LEDGER_PENDING_OR_UNKNOWN');
  if (dailySpent !== null && dailyActual !== null
    && (dailySpent < localDayCredits || dailyActual < localDayCredits || dailySpent !== dailyActual)) blockers.push('LEDGER_DAILY_COST_MISMATCH');
  if (!credit(localCompletedCredits) || localCompletedCredits > 70) blockers.push('USER_CEILING_EXCEEDED');
  const uniqueBlockers = [...new Set(blockers)];
  return { status: uniqueBlockers.length ? 'BLOCKED_UNRESOLVED_BUDGET' : 'RECONCILED_READ_ONLY_NO_AUTHORIZATION',
    overallUserCeiling: 70, localCompletedCredits, previouslySpent: uniqueBlockers.length ? null : localCompletedCredits,
    userRemaining: uniqueBlockers.length ? null : 70 - localCompletedCredits,
    localDayCredits, ledgerDay: day, ledgerDailySpent: dailySpent, ledgerPending: pending,
    uniquePlans: plans.size, duplicateReceipts, blockers: uniqueBlockers, approval: false, execution: false,
    attribution: 'Only unique local completed execution receipts count toward user usage across days. Shared calendar-day ledger and provider counters are consistency evidence, not user attribution or authorization.' };
}