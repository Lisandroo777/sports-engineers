import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

const originArgument = process.argv[2];
if (process.argv.length !== 3 || !originArgument?.startsWith('--origin=')) throw new Error('EXPECTED_PREVIEW_ORIGIN');
const origin = new URL(originArgument.slice('--origin='.length));
if (origin.protocol !== 'https:' || origin.username || origin.password || origin.port || origin.pathname !== '/'
  || origin.search || origin.hash || !(origin.hostname === 'deepside-nba-web-20261227.vercel.app'
    || /^[a-z0-9-]+-deepside\.vercel\.app$/.test(origin.hostname))) {
  throw new Error('INVALID_PREVIEW_ORIGIN');
}
let code = '';
if (process.stdin.isTTY) {
  const prompt = createInterface({ input: process.stdin, terminal: true,
    output: new Writable({ write(_chunk, _encoding, done) { done(); } }) });
  console.error('Paste the enrollment code (hidden) and press Return:');
  try {
    code = await new Promise((resolve, reject) => {
      prompt.once('line', resolve);
      prompt.once('close', () => reject(new Error('ENROLLMENT_INPUT_CANCELLED')));
    });
  } finally {
    prompt.close();
  }
} else {
  for await (const chunk of process.stdin) {
    code += chunk;
    if (code.length > 128) throw new Error('INVALID_ENROLLMENT_CODE');
    if (code.includes('\n')) break;
  }
}
code = code.trim();
if (code.startsWith('\x1b[200~') && code.endsWith('\x1b[201~')) {
  code = code.slice(6, -6);
}
if (!/^[a-f0-9]{64}$/.test(code)) throw new Error('INVALID_ENROLLMENT_CODE');
const keychain = service => execFileSync('/usr/bin/security',
  ['find-generic-password', '-a', process.env.USER, '-s', service, '-w'],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim().replace(/^['"]|['"]$/g, '');
const envUrl = process.env.KV_REST_API_URL;
const envToken = process.env.KV_REST_API_TOKEN;
if (Boolean(envUrl) !== Boolean(envToken)) throw new Error('PREVIEW_REDIS_CONFIGURATION_INCOMPLETE');
if (!envUrl) console.error('Checking Preview Keychain access (a macOS prompt may appear)...');
const endpoint = new URL(envUrl || keychain('deepside-preview-ledger-url'));
if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.port
  || endpoint.pathname !== '/' || endpoint.search || endpoint.hash
  || createHash('sha256').update(endpoint.origin).digest('hex')
  !== '4619abafafd41d081990aa79f4f93e28d04aa55ca22ad3a12c06b4be935f054b') throw new Error('INVALID_PREVIEW_REDIS');
const token = envToken || keychain('deepside-preview-ledger-token');
if (!token || /[\s"']/.test(token) || token === '[SENSITIVE]' || /^Bearer\s/i.test(token)) {
  throw new Error('INVALID_PREVIEW_REDIS_TOKEN');
}
const hash = createHash('sha256').update(code).digest('hex');
const prefix = 'preview:deepside-nba-research-v1:nba:passkey:{nba-passkey}:';
const script = `local raw=redis.call('GET',KEYS[1]); if not raw then return 0 end
  local ok,record=pcall(cjson.decode,raw); if not ok or record.origin ~= ARGV[1]
    or redis.call('EXISTS',KEYS[3]) == 1 then return 0 end
  local ttl=redis.call('PTTL',KEYS[1]); if ttl <= 0 then return 0 end
  if not redis.call('SET',KEYS[2],ARGV[1],'NX','PX',ttl) then return 0 end return 1`;
const credentialHash = createHash('sha256').update(origin.origin).digest('hex');
console.error('Requesting one-time enrollment approval...');
const response = await fetch(endpoint.origin, { method: 'POST', headers: { authorization: `Bearer ${token}`,
  'content-type': 'application/json' }, body: JSON.stringify(['EVAL', script, 3, `${prefix}enroll:${hash}`,
  `${prefix}approval:${hash}`, `${prefix}credential:${credentialHash}`, origin.origin]), redirect: 'error',
  signal: AbortSignal.timeout(15000) });
if (!response.ok || (await response.json()).result !== 1) throw new Error('ENROLLMENT_APPROVAL_FAILED');
console.log('Passkey enrollment approved for the specified private Preview; no paid request was made.');
