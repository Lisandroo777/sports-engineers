import { constants, closeSync, fstatSync, fsyncSync, mkdirSync, openSync, realpathSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

const args = process.argv.slice(2);
const required = ['--approve-recurring-spend'];
const values = Object.fromEntries(args.filter(value => value.startsWith('--') && value.includes('='))
  .map(value => { const index = value.indexOf('='); return [value.slice(2, index), value.slice(index + 1)]; }));
if (!required.every(flag => args.includes(flag)) || args.some(value => value.startsWith('--') && value !== '--approve-recurring-spend'
  && !value.includes('=')) || process.env.VERCEL || process.env.NODE_ENV === 'production') {
  throw new Error('NBA_RECURRING_POLICY_SIGNING_REJECTED');
}
const outputDirectory = path.join(os.homedir(), '.deepside');
const outputPath = path.join(outputDirectory, 'nba-recurring-authorization.json');
const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
if (typeof secret !== 'string' || secret.length < 32 || /\s|\[(SENSITIVE|REDACTED)\]/i.test(secret)) {
  throw new Error('NBA_OPERATOR_AUTH_UNAVAILABLE');
}
const input = { policyId: values['policy-id'] ?? 'nba-daily-v1',
  perSlateCreditLimit: Number(values['per-slate-credits'] ?? 300),
  dailyCreditLimit: Number(values['daily-credits'] ?? 300),
  monthlyCreditLimit: Number(values['monthly-credits'] ?? 9300),
  minimumProviderRemaining: Number(values['provider-reserve'] ?? 2000),
  validFrom: values['valid-from'] ?? new Date().toISOString(),
  expiresAt: values['expires-at'], approvalPhrase: 'I_APPROVE_RECURRING_NBA_SPEND' };
if (!input.expiresAt || !Number.isFinite(Date.parse(input.expiresAt))) throw new Error('NBA_RECURRING_POLICY_EXPIRY_REQUIRED');

const hook = installLocalTypeScriptLoader();
let signed;
try {
  const { signRecurringNBAAuthorization } = await import('../lib/nba/prediction/localSlateRecurringAuthorization.ts');
  signed = signRecurringNBAAuthorization(input, secret, Date.now());
} finally { hook.deregister(); }

mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
if (realpathSync(outputDirectory) !== outputDirectory) throw new Error('NBA_RECURRING_POLICY_PATH_UNSAFE');
const directoryFd = openSync(outputDirectory, constants.O_RDONLY | constants.O_DIRECTORY);
try {
  const directoryStat = fstatSync(directoryFd);
  if (directoryStat.uid !== process.getuid() || (directoryStat.mode & 0o077) !== 0) throw new Error('NBA_RECURRING_POLICY_PERMISSIONS_INVALID');
} finally { closeSync(directoryFd); }
const bytes = Buffer.from(`${JSON.stringify(signed, null, 2)}\n`);
const fd = openSync(outputPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
try {
  let offset = 0;
  while (offset < bytes.length) {
    const written = writeSync(fd, bytes, offset, bytes.length - offset);
    if (written <= 0) throw new Error('NBA_RECURRING_POLICY_WRITE_FAILED');
    offset += written;
  }
  fsyncSync(fd);
} finally { closeSync(fd); }
console.log(JSON.stringify({ status: 'RECURRING_POLICY_SIGNED_DISABLED', policyId: signed.payload.policyId,
  perSlateCreditLimit: signed.payload.perSlateCreditLimit, dailyCreditLimit: signed.payload.dailyCreditLimit,
  monthlyCreditLimit: signed.payload.monthlyCreditLimit, validFrom: signed.payload.validFrom,
  expiresAt: signed.payload.expiresAt, outputPath, policySignaturePrinted: false, dispatchActivated: false }));