import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { processNBAV1Outcomes } from './nba-v1-outcome-processor.mjs';
import { readReconciliationEvidence, verifyNBAReconciliation } from './nba-reconciliation-verifier.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = {
  discover: fileURLToPath(new URL('./prepare-current-nba-zero-credit-scope.mjs', import.meta.url)),
  approve: fileURLToPath(new URL('./approve-local-nba-slate-scope.mjs', import.meta.url)),
  acquire: fileURLToPath(new URL('./run-local-approved-nba-acquisition.mjs', import.meta.url)),
};
const warning = 'CROSS_NAMESPACE_HISTORY_UNRESOLVED: absent claims do not establish that an event was never acquired in another namespace.';
class ManualNBAError extends Error {}
const fail = code => { throw new ManualNBAError(code); };

function parseOptions(args, values, flags) {
  const options = {};
  for (const arg of args) {
    const equals = arg.indexOf('=');
    const name = equals < 0 ? arg : arg.slice(0, equals);
    if (Object.hasOwn(options, name)) fail('DUPLICATE_ARGUMENT');
    if (flags.includes(name) && equals < 0) options[name] = true;
    else if (values.includes(name) && equals > 0 && arg.slice(equals + 1)) options[name] = arg.slice(equals + 1);
    else fail('INVALID_ARGUMENT');
  }
  return options;
}

function absolute(value) {
  if (!value || !path.isAbsolute(value) || path.normalize(value) !== value) fail('ABSOLUTE_PATH_REQUIRED');
  return value;
}

function approvalArgs(options, requireExisting) {
  const plan = absolute(options['--plan-dir']);
  const approval = absolute(options['--approval-file']);
  const scope = options['--scope-sha256'];
  if (approval !== path.join(plan, 'operator-approval.json') || !/^[a-f0-9]{64}$/.test(scope ?? '')) fail('APPROVAL_ARGUMENTS_INVALID');
  if (requireExisting) {
    try { if (!lstatSync(approval).isFile()) fail('APPROVAL_FILE_REQUIRED'); }
    catch { fail('APPROVAL_FILE_REQUIRED'); }
  }
  return [`--plan-dir=${plan}`, `--approval-file=${approval}`, `--approve-paid-scope-sha256=${scope}`];
}

export function buildManualDispatchArgs(options) {
  return [...approvalArgs(options, true), `--output-dir=${absolute(options['--output-dir'])}`,
    '--real-paid-dispatch', '--manual-paid-dispatch'];
}

function child(script, args, spawn) {
  const result = spawn(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024 });
  if (result.error || result.status !== 0) fail('UNDERLYING_COMMAND_FAILED_NO_RETRY');
  try { return JSON.parse(result.stdout); } catch { return fail('UNDERLYING_OUTPUT_INVALID'); }
}

export async function runManualNBA(args, dependencies = {}) {
  const spawn = dependencies.spawn ?? spawnSync;
  const grade = dependencies.grade ?? processNBAV1Outcomes;
  const [command, ...rest] = args;
  let result;
  if (command === 'discover') {
    const options = parseOptions(rest, ['--date'], ['--allow-network']);
    const date = options['--date'];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') || !Number.isFinite(Date.parse(`${date}T00:00:00Z`))
      || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) fail('DATE_INVALID');
    if (!options['--allow-network']) fail('NETWORK_OPT_IN_REQUIRED');
    const discovered = child(scripts.discover, [date, '--eligible-only'], spawn);
    if (!['READY_FOR_EXPLICIT_APPROVAL', 'FRESH_ZERO_CREDIT_SCOPE_MAPPED_RESEARCH_NOT_READY', 'NO_ELIGIBLE_PUBLIC_EVIDENCE'].includes(discovered.status)) fail('UNDERLYING_OUTPUT_INVALID');
    result = { status: discovered.status === 'NO_ELIGIBLE_PUBLIC_EVIDENCE' ? discovered.status : 'SCOPE_MAPPED_NOT_READY',
      ...(typeof discovered.outputDirectory === 'string' ? { outputDirectory: discovered.outputDirectory } : {}),
      ...(typeof discovered.scopeSha256 === 'string' && /^[a-f0-9]{64}$/.test(discovered.scopeSha256) ? { scopeSha256: discovered.scopeSha256 } : {}) };
  } else if (command === 'preflight' || command === 'execute') {
    const options = parseOptions(rest, ['--plan-dir', '--approval-file', '--scope-sha256', ...(command === 'execute' ? ['--output-dir'] : [])],
      command === 'preflight' ? ['--allow-network', '--sign-approval', '--acknowledge-billing-not-a-cap'] : ['--allow-network']);
    if (!options['--allow-network']) fail('NETWORK_OPT_IN_REQUIRED');
    if (command === 'preflight' && Boolean(options['--sign-approval']) !== Boolean(options['--acknowledge-billing-not-a-cap'])) fail('EXPLICIT_APPROVAL_ACKNOWLEDGMENT_REQUIRED');
    const common = approvalArgs(options, !options['--sign-approval']);
    if (command === 'preflight') {
      if (options['--sign-approval']) {
        const signed = child(scripts.approve, [common[0], common[2], '--acknowledge-billing-not-a-cap'], spawn);
        if (signed.status !== 'SIGNED_SCOPE_APPROVAL_READY') fail('UNDERLYING_OUTPUT_INVALID');
        approvalArgs(options, true);
      }
      const checked = child(scripts.acquire, [...common, '--preflight-only'], spawn);
      if (checked.status !== 'PREFLIGHT_VALID_NO_DISPATCH') fail('UNDERLYING_OUTPUT_INVALID');
      result = { status: 'PREFLIGHT_VALID_NO_DISPATCH_NOT_READY' };
    } else {
      buildManualDispatchArgs(options);
      fail('CROSS_NAMESPACE_HISTORY_UNRESOLVED_EXECUTION_BLOCKED');
    }
  } else if (command === 'reconcile') {
    const options = parseOptions(rest, ['--plan-file', '--inventory-file', '--evidence-dir'], []);
    const planBytes = readFileSync(absolute(options['--plan-file']));
    const inventoryBytes = readFileSync(absolute(options['--inventory-file']));
    const inventory = JSON.parse(inventoryBytes.toString('utf8'));
    result = verifyNBAReconciliation({ planBytes, inventoryBytes,
      evidence: readReconciliationEvidence(inventory, absolute(options['--evidence-dir'])) });
  } else if (command === 'grade') {
    const options = parseOptions(rest, ['--run-dir', '--outcome-dir'], ['--allow-network']);
    const runDirectory = absolute(options['--run-dir']);
    const outcomeDirectory = absolute(options['--outcome-dir']);
    if (!options['--allow-network']) fail('NETWORK_OPT_IN_REQUIRED');
    const graded = await grade({ runDirectory, outcomeDirectory });
    if (!['PENDING', 'CONFLICT', 'UNCHANGED', 'CREATED'].includes(graded.status)) fail('UNDERLYING_OUTPUT_INVALID');
    result = { status: graded.status, report: graded.report };
  } else fail('SUBCOMMAND_REQUIRED_DISCOVER_PREFLIGHT_RECONCILE_EXECUTE_GRADE');
  return { ...result, readyForFreshAcquisition: false, warning };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await runManualNBA(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.status === 'CONFLICT') process.exitCode = 1;
  } catch (error) {
    const code = error instanceof ManualNBAError ? error.message : 'MANUAL_NBA_RESEARCH_FAILED';
    process.stderr.write(`${JSON.stringify({ status: 'STOPPED', code, readyForFreshAcquisition: false, warning })}\n`);
    process.exitCode = 1;
  }
}