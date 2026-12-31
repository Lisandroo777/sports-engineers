import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const validKey = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,256}$/.test(value);

export function readLocalOddsApiKey(projectRoot, environment = process.env) {
  if (typeof environment.THE_ODDS_API_KEY === 'string' && environment.THE_ODDS_API_KEY.trim()) {
    if (!validKey(environment.THE_ODDS_API_KEY.trim())) throw new Error('NBA_ODDS_KEY_FORMAT_INVALID');
    return environment.THE_ODDS_API_KEY.trim();
  }
  const root = realpathSync(projectRoot);
  const file = path.join(root, '.env.local');
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch { throw new Error('NBA_ODDS_KEY_UNAVAILABLE'); }
  let contents;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 256_000) throw new Error('NBA_ODDS_ENV_FILE_INVALID');
    contents = readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
  const line = contents.split(/\r?\n/).find(value => /^\s*(?:export\s+)?THE_ODDS_API_KEY\s*=/.test(value));
  if (!line) throw new Error('NBA_ODDS_KEY_UNAVAILABLE');
  let value = line.replace(/^\s*(?:export\s+)?THE_ODDS_API_KEY\s*=\s*/, '').trim();
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
  else value = value.replace(/\s+#.*$/, '').trim();
  if (!validKey(value)) throw new Error('NBA_ODDS_KEY_FORMAT_INVALID');
  return value;
}