import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

export function createV1ReceiptBlobAdapter(blob: {
  save(bytes: Uint8Array): Promise<{ sha256: string; size: number }>;
  load(sha256: string): Promise<Uint8Array>;
}): V1ReceiptArchive {
  return {
    async save(key, bytes) {
      const saved = await blob.save(bytes);
      return saved.sha256 === key && saved.size === bytes.byteLength;
    },
    async read(key) { return blob.load(key); },
  };
}