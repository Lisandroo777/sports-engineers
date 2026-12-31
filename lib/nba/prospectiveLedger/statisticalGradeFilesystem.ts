import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { gradeNBAActual, validateNBAProspectiveSnapshot } from './core';
import { validateNBAStatisticalEvidence, type NBAStatisticalGradeRepository, type NBAStatisticalGradeRevision } from './statisticalGrading';
import type { NBAProspectivePredictionSnapshot } from './types';

const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const sequenceName = (index: number) => `${String(index).padStart(16, '0')}.json`;

async function checkPath(value: string) {
  let current = '/';
  for (const part of value.slice(1).split('/')) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Symlinks are not permitted.');
  }
}

async function readFileNoFollow(file: string, maxSize: number, allowPendingLink = false): Promise<Buffer> {
  await checkPath(file);
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink > (allowPendingLink ? 2 : 1) || info.size > maxSize) throw new Error('Invalid repository file.');
    if (info.nlink === 2) {
      const directory = path.dirname(file);
      const names = await readdir(directory);
      let found = false;
      for (const name of names.filter(entry => /^\.pending-[a-f0-9-]{36}$/.test(entry))) {
        const pending = await lstat(path.join(directory, name)).catch(error => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        });
        if (pending?.isFile() && pending.ino === info.ino && pending.dev === info.dev) found = true;
      }
      if (!found && (await handle.stat()).nlink !== 1) throw new Error('Unexpected hard link.');
    }
    const bytes = await handle.readFile();
    if (bytes.length > maxSize) throw new Error('Repository file too large.');
    return bytes;
  } finally { await handle.close(); }
}

export class NBAStatisticalGradeFilesystemRepository implements NBAStatisticalGradeRepository {
  constructor(readonly directory: string, readonly snapshotPath: string, readonly snapshotSha256: string) {
    for (const value of [directory, snapshotPath]) {
      if (!path.isAbsolute(value) || path.normalize(value) !== value || !value.startsWith('/private/tmp/')) {
        throw new Error('Paths must be explicit normalized paths beneath /private/tmp.');
      }
    }
    if (!/^[a-f0-9]{64}$/.test(snapshotSha256)) throw new Error('A trusted snapshot SHA-256 is required.');
  }

  private async checkDirectory() {
    await checkPath(this.directory);
    const info = await lstat(this.directory);
    if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
      throw new Error('Repository directory must be private and owned by the current user.');
    }
  }

  private async syncDirectory() {
    await this.checkDirectory();
    const handle = await open(this.directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await handle.sync(); } finally { await handle.close(); }
  }

  async getSnapshot(predictionId: string): Promise<NBAProspectivePredictionSnapshot | null> {
    const bytes = await readFileNoFollow(this.snapshotPath, 2_000_000);
    if (digest(bytes) !== this.snapshotSha256) throw new Error('Snapshot file hash mismatch.');
    const snapshot = JSON.parse(bytes.toString('utf8')) as NBAProspectivePredictionSnapshot;
    validateNBAProspectiveSnapshot(snapshot);
    if (!Number.isFinite(Date.parse(snapshot.createdAt)) || !/^\d+$/.test(snapshot.gameId)) throw new Error('Invalid snapshot chronology or game.');
    return snapshot.predictionId === predictionId ? snapshot : null;
  }

  private validateRecord(snapshot: NBAProspectivePredictionSnapshot, revision: NBAStatisticalGradeRevision,
    evidence: Buffer, previous: NBAStatisticalGradeRevision | undefined) {
    const signature = digest(evidence);
    const revisionId = digest(JSON.stringify([snapshot.predictionId, snapshot.contentFingerprint, signature, previous?.revisionId ?? null]));
    const actual = validateNBAStatisticalEvidence(snapshot, evidence);
    if (revision.revisionId !== revisionId || revision.predictionId !== snapshot.predictionId
      || revision.snapshotFingerprint !== snapshot.contentFingerprint || revision.kind !== 'STATISTICAL_ONLY'
      || revision.sportsbookSettlement !== 'UNVERIFIED' || revision.source !== 'ESPN_PUBLIC_SUMMARY'
      || revision.sourceUrl !== `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${snapshot.gameId}`
      || revision.sourceSignature !== signature || revision.actual !== actual
      || revision.grade !== gradeNBAActual(actual, snapshot.line, snapshot.direction)
      || revision.supersedesRevisionId !== (previous?.revisionId ?? null)
      || !Number.isFinite(Date.parse(revision.observedAt)) || Date.parse(revision.observedAt) <= Date.parse(snapshot.tipoff)
      || (previous && Date.parse(revision.observedAt) <= Date.parse(previous.observedAt))) {
      throw new Error('Invalid statistical revision or evidence.');
    }
  }

  async revisions(predictionId: string): Promise<NBAStatisticalGradeRevision[]> {
    await this.checkDirectory();
    const snapshot = await this.getSnapshot(predictionId);
    if (!snapshot) throw new Error('Prediction not found.');
    const names = await readdir(this.directory);
    const records = names.filter(name => /^\d{16}\.json$/.test(name)).sort();
    if (names.some(name => !/^\d{16}\.json$/.test(name) && !/^\.pending-[a-f0-9-]{36}$/.test(name))) {
      throw new Error('Unexpected repository entry.');
    }
    for (const name of names.filter(entry => entry.startsWith('.pending-'))) {
      const info = await lstat(path.join(this.directory, name)).catch(error => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (info && !info.isFile()) throw new Error('Invalid pending repository entry.');
    }
    const history: NBAStatisticalGradeRevision[] = [];
    for (const [index, name] of records.entries()) {
      if (name !== sequenceName(index)) throw new Error('Invalid revision sequence.');
      const bytes = await readFileNoFollow(path.join(this.directory, name), 3_000_000, true);
      const record = JSON.parse(bytes.toString('utf8')) as { revision: NBAStatisticalGradeRevision; evidence: string; hash: string };
      if (typeof record.evidence !== 'string' || typeof record.hash !== 'string'
        || digest(JSON.stringify([record.revision, record.evidence])) !== record.hash) throw new Error('Invalid record hash.');
      const evidence = Buffer.from(record.evidence, 'base64');
      if (evidence.toString('base64') !== record.evidence) throw new Error('Invalid evidence encoding.');
      this.validateRecord(snapshot, record.revision, evidence, history.at(-1));
      if (history.some(item => item.sourceSignature === record.revision.sourceSignature)) throw new Error('Repeated evidence.');
      history.push(record.revision);
    }
    await this.syncDirectory();
    return history;
  }

  async appendIfCurrent(revision: NBAStatisticalGradeRevision, evidence: Uint8Array): Promise<'CREATED' | 'UNCHANGED' | 'CONFLICT'> {
    const snapshot = await this.getSnapshot(revision.predictionId);
    if (!snapshot) throw new Error('Prediction not found.');
    const history = await this.revisions(revision.predictionId);
    const current = history.at(-1);
    if (current?.sourceSignature === revision.sourceSignature) {
      if (digest(evidence) !== revision.sourceSignature) throw new Error('Evidence hash mismatch.');
      return 'UNCHANGED';
    }
    if ((current?.revisionId ?? null) !== revision.supersedesRevisionId
      || history.some(item => item.sourceSignature === revision.sourceSignature)) return 'CONFLICT';
    this.validateRecord(snapshot, revision, Buffer.from(evidence), current);
    const encoded = Buffer.from(evidence).toString('base64');
    const record = JSON.stringify({ revision, evidence: encoded, hash: digest(JSON.stringify([revision, encoded])) });
    const temporary = path.join(this.directory, `.pending-${randomUUID()}`);
    const target = path.join(this.directory, sequenceName(history.length));
    await this.checkDirectory();
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    let published = false;
    try {
      await handle.writeFile(record);
      await handle.sync();
      await handle.close();
      await this.checkDirectory();
      try {
        await link(temporary, target);
        published = true;
        await this.syncDirectory();
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    } finally {
      await handle.close().catch(() => undefined);
      await unlink(temporary);
    }
    if (published) { await this.syncDirectory(); return 'CREATED'; }
    const updated = await this.revisions(revision.predictionId);
    return updated.at(-1)?.sourceSignature === revision.sourceSignature ? 'UNCHANGED' : 'CONFLICT';
  }
}