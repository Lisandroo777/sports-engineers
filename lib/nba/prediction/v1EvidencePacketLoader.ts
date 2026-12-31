import { lstatSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import type { ForwardCaptureInput } from './v1Forward';
import type { NBAMatchupEvidence, NBAMatchupReceipt } from '../presentation/matchup';
import { readForwardJSON } from './v1ForwardStore';

export type V1EvidencePacket = { forward: ForwardCaptureInput; identityEvidence: NBAMatchupEvidence; profileReceipt: NBAMatchupReceipt };

export function loadV1EvidencePacket(root: string, predictionId: string): V1EvidencePacket | null {
  if (!isAbsolute(root) || !/^nba-v2-[a-f0-9]{64}$/.test(predictionId)) throw new Error('V1_EVIDENCE_LOCATION_INVALID');
  const absolute = resolve(root);
  let directory: string = sep;
  for (const component of absolute.split(sep).filter(Boolean)) {
    directory = join(directory, component);
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('V1_EVIDENCE_DIRECTORY_INVALID');
  }
  const privateDirectory = (path: string) => {
    const stat = lstatSync(path);
    if (!stat.isDirectory() || stat.isSymbolicLink() || typeof process.getuid !== 'function'
      || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0) throw new Error('V1_EVIDENCE_DIRECTORY_NOT_PRIVATE');
  };
  privateDirectory(absolute);
  const packetDirectory = join(absolute, 'forward-packets');
  privateDirectory(packetDirectory);
  const path = `forward-packets/${predictionId}.json`;
  let stat;
  try { stat = lstatSync(join(absolute, path)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid!()
    || (stat.mode & 0o077) !== 0 || stat.size > 16 * 1024 * 1024) throw new Error('V1_EVIDENCE_PACKET_NOT_PRIVATE');
  const packet = readForwardJSON(absolute, path);
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)
    || Object.keys(packet).sort().join('|') !== 'forward|identityEvidence|profileReceipt') throw new Error('V1_EVIDENCE_PACKET_INVALID');
  return packet as V1EvidencePacket;
}