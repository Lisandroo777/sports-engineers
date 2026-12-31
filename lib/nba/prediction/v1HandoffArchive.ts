import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { ForwardCaptureInput } from './v1Forward';
import type { NBAMatchupEvidence, NBAMatchupReceipt } from '../presentation/matchup';
import type { NBAProspectivePredictionSnapshot } from '../prospectiveLedger/types';

type HandoffPacket = { snapshot: NBAProspectivePredictionSnapshot; forward: ForwardCaptureInput;
  identityEvidence: NBAMatchupEvidence; profileReceipt: NBAMatchupReceipt };
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export class V1HandoffArchive {
  private readonly root: string;

  constructor(root: string) {
    if (!isAbsolute(root)) throw new Error('V1_HANDOFF_ARCHIVE_ABSOLUTE_PATH_REQUIRED');
    this.root = resolve(root);
    let path: string = sep;
    for (const component of this.root.split(sep).filter(Boolean)) {
      path = join(path, component);
      const stat = lstatSync(path);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('V1_HANDOFF_ARCHIVE_DIRECTORY_INVALID');
    }
    const stat = lstatSync(this.root);
    if (typeof process.getuid !== 'function' || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) {
      throw new Error('V1_HANDOFF_ARCHIVE_PRIVATE_DIRECTORY_REQUIRED');
    }
  }

  persist(packet: HandoffPacket): string {
    const bytes = Buffer.from(JSON.stringify(packet));
    if (bytes.length > 16 * 1024 * 1024) throw new Error('V1_HANDOFF_ARCHIVE_PACKET_TOO_LARGE');
    const hash = digest(bytes);
    const path = join(this.root, `${hash}.json`);
    if (existsSync(path)) throw new Error('V1_HANDOFF_ARCHIVE_ALREADY_EXISTS');
    const descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
    try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); } finally { closeSync(descriptor); }
    return hash;
  }

  read(hash: string): HandoffPacket {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('V1_HANDOFF_ARCHIVE_HASH_INVALID');
    const descriptor = openSync(join(this.root, `${hash}.json`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(descriptor);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024) throw new Error('V1_HANDOFF_ARCHIVE_INTEGRITY_FAILED');
      const bytes = readFileSync(descriptor);
      if (bytes.length > 16 * 1024 * 1024 || digest(bytes) !== hash) throw new Error('V1_HANDOFF_ARCHIVE_INTEGRITY_FAILED');
      return JSON.parse(bytes.toString('utf8')) as HandoffPacket;
    } finally { closeSync(descriptor); }
  }

  link(predictionHash: string, evidenceHash: string): void {
    if (!/^[a-f0-9]{64}$/.test(predictionHash) || !/^[a-f0-9]{64}$/.test(evidenceHash)) throw new Error('V1_HANDOFF_ARCHIVE_HASH_INVALID');
    this.read(evidenceHash);
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, predictionHash, evidenceHash }));
    const descriptor = openSync(join(this.root, `link-${predictionHash}.json`),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
    try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); } finally { closeSync(descriptor); }
  }
}