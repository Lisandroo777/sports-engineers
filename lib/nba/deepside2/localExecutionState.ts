import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  Deepside2ExecutionStateStore,
  deepside2ExecutionScripts as scripts,
  validateDeepside2ExecutionRecord,
  type Deepside2ExecutionRecord,
  type Deepside2Redis,
} from './executionStateCore.ts';

// This module is deliberately separate from the production constructors. It requires
// Node's built-in SQLite (Node >= 22.13 without a flag), a local filesystem, and explicit initialization.
const DATABASE = 'deepside2-execution.sqlite';
const HASH = /^[a-f0-9]{64}$/;
const MAX_STATE_BYTES = 64 * 1024 * 1024;
type Entry = { raw: string; owner: string; epoch: number; expires: number; score: number | null };
type State = { version: 1; jobs: Record<string, Entry> };

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function exact(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
}

function localRoot(rootDir: string): string {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '') || process.env.VERCEL) {
    throw new Error('DEEPSIDE2_LOCAL_DEVELOPMENT_ONLY');
  }
  const configured = process.env.DEEPSIDE2_LOCAL_DATA_DIR;
  if (!configured || !isAbsolute(configured) || !isAbsolute(rootDir)) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_REQUIRED');
  }
  const configuredStat = lstatSync(configured);
  const suppliedStat = lstatSync(rootDir);
  if (!configuredStat.isDirectory() || configuredStat.isSymbolicLink()
    || !suppliedStat.isDirectory() || suppliedStat.isSymbolicLink()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }
  const root = realpathSync(rootDir);
  const rootStat = statSync(root);
  if (root !== realpathSync(configured) || !rootStat.isDirectory()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }
  // Resolve the repository from the module, not the caller's working directory.
  let directory = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(directory, '.git'))) {
    const parent = dirname(directory);
    if (parent === directory) throw new Error('DEEPSIDE2_LOCAL_REPOSITORY_NOT_FOUND');
    directory = parent;
  }
  const repository = realpathSync(directory);
  const fromRepository = relative(repository, root);
  if (!fromRepository || (!fromRepository.startsWith(`..${sep}`)
    && fromRepository !== '..' && !isAbsolute(fromRepository))) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INSIDE_REPOSITORY');
  }
  if ((rootStat.mode & 0o077) !== 0
    || typeof process.getuid === 'function' && rootStat.uid !== process.getuid()) {
    throw new Error('DEEPSIDE2_LOCAL_DATA_DIR_INVALID');
  }
  return root;
}

function databasePath(rootDir: string): string {
  return join(localRoot(rootDir), DATABASE);
}

function openExisting(rootDir: string): DatabaseSync {
  const path = databasePath(rootDir);
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('DEEPSIDE2_LOCAL_INITIALIZATION_REQUIRED');
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) {
    throw new Error('DEEPSIDE2_LOCAL_DATABASE_INVALID');
  }
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout = 10000; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;');
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

function validateState(raw: unknown, checksum: unknown): State {
  if (typeof raw !== 'string' || Buffer.byteLength(raw) > MAX_STATE_BYTES
    || typeof checksum !== 'string' || digest(raw) !== checksum) throw new Error('CORRUPT_STATE');
  let state: unknown;
  try { state = JSON.parse(raw); } catch { throw new Error('CORRUPT_STATE'); }
  if (!exact(state, ['version', 'jobs']) || state.version !== 1
    || !state.jobs || typeof state.jobs !== 'object' || Array.isArray(state.jobs)) throw new Error('CORRUPT_STATE');
  for (const [id, value] of Object.entries(state.jobs)) {
    if (!HASH.test(id) || !exact(value, ['raw', 'owner', 'epoch', 'expires', 'score'])
      || typeof value.raw !== 'string' || typeof value.owner !== 'string'
      || !/^(?:|[a-f0-9]{64})$/.test(value.owner)
      || !Number.isSafeInteger(value.epoch) || (value.epoch as number) < 0
      || !Number.isSafeInteger(value.expires) || (value.expires as number) < 0
      || value.score !== null && (!Number.isSafeInteger(value.score) || (value.score as number) < 0)) {
      throw new Error('CORRUPT_STATE');
    }
    let record: Deepside2ExecutionRecord;
    try { record = validateDeepside2ExecutionRecord(JSON.parse(value.raw), id); } catch { throw new Error('CORRUPT_STATE'); }
    if (record.leaseEpoch !== value.epoch
      || (value.owner !== '' && record.leaseOwner !== value.owner)
      || (value.owner === '' && value.expires !== 0)
      || (record.status === 'QUEUED' && (value.owner !== '' || value.score === null
        || (record.events.at(-1)?.type !== 'RECOVERED' && value.epoch !== 0)
        || (record.events.at(-1)?.type === 'RECOVERED' && record.leaseEpoch !== value.epoch)))
      || (record.status === 'RUNNING' && (value.owner === '' || value.score !== value.expires))
      || (['COMPLETED', 'FAILED'].includes(record.status)
        && (value.owner === '' || value.score !== null || value.expires !== 0))) {
      throw new Error('CORRUPT_STATE');
    }
  }
  return state as State;
}

function load(db: DatabaseSync): State {
  const rows = db.prepare('SELECT id, data, checksum FROM state').all();
  if (rows.length !== 1 || rows[0].id !== 1) throw new Error('CORRUPT_STATE');
  return validateState(rows[0].data, rows[0].checksum);
}

function save(db: DatabaseSync, state: State): void {
  const raw = JSON.stringify(state);
  validateState(raw, digest(raw));
  const result = db.prepare('UPDATE state SET data = ?, checksum = ? WHERE id = 1').run(raw, digest(raw));
  if (result.changes !== 1) throw new Error('CORRUPT_STATE');
}

/**
 * Explicit, one-time bootstrap. Never replaces an existing database; an
 * interrupted bootstrap fails closed and requires deliberate operator repair.
 */
export function initializeDeepside2LocalExecutionStateStore({ rootDir }: { rootDir: string }): void {
  const path = databasePath(rootDir);
  const fd = openSync(path, 'wx', 0o600);
  closeSync(fd);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON; BEGIN IMMEDIATE;');
    db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, checksum TEXT NOT NULL)');
    const raw = JSON.stringify({ version: 1, jobs: {} });
    db.prepare('INSERT INTO state (id, data, checksum) VALUES (1, ?, ?)').run(raw, digest(raw));
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const directoryFd = openSync(dirname(path), 'r');
  try { fsyncSync(directoryFd); } finally { closeSync(directoryFd); }
}

function result(kind: string, entry: Entry, now: number): unknown[] {
  return [kind, entry.raw, entry.owner, String(entry.epoch), String(entry.expires), String(now)];
}

function parsed(entry: Entry): Deepside2ExecutionRecord {
  return JSON.parse(entry.raw) as Deepside2ExecutionRecord;
}

function candidate(raw: string | number, jobId: string): Deepside2ExecutionRecord {
  if (typeof raw !== 'string') throw new Error('INVALID_STATE');
  return validateDeepside2ExecutionRecord(JSON.parse(raw), jobId);
}

/**
 * Implements the existing store's atomic script boundary using one SQLite
 * transaction. All records and queue/lease metadata are checked before every
 * operation; candidates come from the unchanged execution state machine.
 */
function localRedis(rootDir: string): Deepside2Redis {
  return {
    async execute(script, _keys, args) {
      const db = openExisting(rootDir);
      try {
        db.exec('BEGIN IMMEDIATE');
        const state = load(db);
        const now = Date.now();
        let output: unknown;
        let changed = false;
        if (script === scripts.discover) {
          const ids = Object.entries(state.jobs)
            .filter(([, entry]) => entry.score !== null && entry.score <= now)
            .sort(([a, x], [b, y]) => x.score! - y.score! || a.localeCompare(b))
            .slice(0, Number(args[0])).map(([id]) => id);
          output = [String(now), ids];
        } else {
          const jobId = String(script === scripts.create ? args[2]
            : script === scripts.claim ? args[5]
              : script === scripts.exhaust ? args[2]
                : script === scripts.recover ? args[2]
                : script === scripts.transition ? args[7]
                  : script === scripts.read ? args[0] : _keys[0]?.split(':').at(-1));
          if (!HASH.test(jobId)) throw new Error('INVALID_JOB_ID');
          const entry = Object.hasOwn(state.jobs, jobId) ? state.jobs[jobId] : undefined;
          if (script === scripts.read) {
            output = entry ? result('FOUND', entry, now) : 'NOT_FOUND';
          } else if (script === scripts.create) {
            const proposed = candidate(args[0], jobId);
            if (entry) {
              output = parsed(entry).requestHash === args[1] ? result('EXISTS', entry, now) : 'IDEMPOTENCY_CONFLICT';
            } else if (now < proposed.historicalCutoffMs) {
              output = 'HISTORICAL_CUTOFF_NOT_PASSED';
            } else {
              state.jobs[jobId] = { raw: String(args[0]), owner: '', epoch: 0, expires: 0, score: now };
              output = result('CREATED', state.jobs[jobId], now);
              changed = true;
            }
          } else if (!entry) {
            output = 'NOT_FOUND';
          } else if (script === scripts.recover) {
            const old = parsed(entry);
            const proposed = candidate(args[1], jobId);
            if (entry.raw !== args[0]) output = 'STATE_CONFLICT';
            else if (old.status !== 'FAILED' || old.mode !== 'LIVE_RESEARCH'
              || old.failureCode !== 'ATTEMPT_LIMIT' || old.phase !== 'INPUTS_VERIFIED'
              || !old.phaseOutputs.inputsVerified || old.phaseOutputs.computed !== null
              || old.phaseOutputs.reconciled !== null || old.events.some(event => event.type === 'RECOVERED')
              || proposed.status !== 'QUEUED' || proposed.phase !== old.phase
              || proposed.attempt !== old.attempt || proposed.leaseEpoch !== old.leaseEpoch
              || proposed.leaseOwner !== null || proposed.failureCode !== null
              || proposed.phaseOutputs.inputsVerified !== old.phaseOutputs.inputsVerified
              || proposed.phaseOutputs.computed !== null || proposed.phaseOutputs.reconciled !== null) {
              output = 'JOB_NOT_RECOVERABLE';
            } else if (entry.owner !== old.leaseOwner || entry.epoch !== old.leaseEpoch
              || entry.expires !== 0 || entry.score !== null) {
              output = 'CORRUPT_QUEUE';
            } else {
              entry.raw = String(args[1]);
              entry.owner = '';
              entry.expires = 0;
              entry.score = now;
              output = result('UPDATED', entry, now);
              changed = true;
            }
          } else if (script === scripts.claim) {
            const old = parsed(entry);
            const proposed = candidate(args[1], jobId);
            const attemptLimit = Number(args[4]) * (old.events.some(event => event.type === 'RECOVERED') ? 2 : 1);
            if (entry.raw !== args[0]) output = 'STATE_CONFLICT';
            else if (old.status === 'COMPLETED' || old.status === 'FAILED') output = 'JOB_TERMINAL';
            else if (entry.expires > now) output = 'JOB_BUSY';
            else if (old.attempt >= attemptLimit) output = 'ATTEMPT_LIMIT';
            else {
              entry.raw = String(args[1]);
              entry.owner = String(args[2]);
              entry.epoch = proposed.leaseEpoch;
              entry.expires = now + Number(args[3]);
              entry.score = entry.expires;
              output = result(old.status === 'RUNNING' ? 'RESUMED' : 'CLAIMED', entry, now);
              changed = true;
            }
          } else if (script === scripts.renew) {
            if (entry.raw !== args[0] || entry.owner !== args[1] || entry.epoch !== Number(args[2])) output = 'STALE_OWNER';
            else if (entry.expires <= now) output = 'LEASE_EXPIRED';
            else {
              entry.expires = now + Number(args[3]);
              entry.score = entry.expires;
              output = [String(entry.expires), String(now)];
              changed = true;
            }
          } else if (script === scripts.transition || script === scripts.exhaust) {
            const proposed = candidate(args[1], jobId);
            const old = parsed(entry);
            const attemptLimit = Number(args[3]) * (old.events.some(event => event.type === 'RECOVERED') ? 2 : 1);
            if (entry.raw !== args[0]) output = 'STATE_CONFLICT';
            else if (script === scripts.exhaust && entry.expires > now) output = 'JOB_BUSY';
            else if (script === scripts.exhaust && (old.status !== 'RUNNING' || old.attempt < attemptLimit)) output = 'CORRUPT_STATE';
            else if (script === scripts.transition && (entry.owner !== args[2] || entry.epoch !== Number(args[3]))) output = 'STALE_OWNER';
            else if (script === scripts.transition && entry.expires <= now) output = 'LEASE_EXPIRED';
            else {
              entry.raw = String(args[1]);
              if (script === scripts.exhaust || proposed.status === 'COMPLETED' || proposed.status === 'FAILED') {
                entry.expires = 0;
                entry.score = null;
              } else if (args[4] === 'INTERRUPT') {
                entry.expires = now;
                entry.score = now;
              }
              output = result('UPDATED', entry, now);
              changed = true;
            }
          } else {
            throw new Error('DEEPSIDE2_LOCAL_UNKNOWN_OPERATION');
          }
        }
        if (changed) save(db, state);
        db.exec('COMMIT');
        return output;
      } catch (error) {
        try { db.exec('ROLLBACK'); } catch { /* No transaction or already rolled back. */ }
        throw error;
      } finally {
        db.close();
      }
    },
  };
}

/** Explicit local-only construction; it never consults production storage. */
export function createDeepside2LocalExecutionStateStore({ rootDir }: { rootDir: string }): Deepside2ExecutionStateStore {
  // Verify configuration and initialized state now, rather than on the first job.
  const db = openExisting(rootDir);
  try { load(db); } finally { db.close(); }
  return new Deepside2ExecutionStateStore(localRedis(rootDir));
}
