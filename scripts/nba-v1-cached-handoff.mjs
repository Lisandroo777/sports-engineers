import { register } from 'node:module';
import { isAbsolute } from 'node:path';

register('./nba-v1-forward-loader.mjs', import.meta.url);
register(`data:text/javascript,${encodeURIComponent(`
  export function load(url, context, nextLoad) {
    return nextLoad(url, url.endsWith('.json')
      ? { ...context, importAttributes: { ...context.importAttributes, type: 'json' } } : context);
  }
`)}`, import.meta.url);
const options = new Map();
for (const argument of process.argv.slice(2)) {
  const match = /^(--input|--store|--receipts-root|--archive-root)=(.+)$/.exec(argument);
  if (!match || options.has(match[1])) throw new Error('V1_HANDOFF_ARGUMENTS_INVALID');
  options.set(match[1], match[2]);
}
if (options.size !== 4 || !['--store', '--receipts-root', '--archive-root'].every(key => isAbsolute(options.get(key) ?? ''))) {
  throw new Error('V1_HANDOFF_ARGUMENTS_INVALID');
}
globalThis.fetch = async () => { throw new Error('V1_HANDOFF_NETWORK_DENIED'); };
try {
  const { V1ForwardStore, readForwardJSON } = await import('../lib/nba/prediction/v1ForwardStore.ts');
  const { V1HandoffArchive } = await import('../lib/nba/prediction/v1HandoffArchive.ts');
  const { captureV1FromV2Research } = await import('../lib/nba/prediction/v1ResearchHandoff.ts');
  const packet = readForwardJSON(options.get('--receipts-root'), options.get('--input'));
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)
    || Object.keys(packet).sort().join('|') !== 'forward|identityEvidence|profileReceipt|snapshot') {
    throw new Error('V1_HANDOFF_PACKET_INVALID');
  }
  const store = new V1ForwardStore(options.get('--store'), options.get('--receipts-root'));
  const archive = new V1HandoffArchive(options.get('--archive-root'));
  const result = captureV1FromV2Research({ ...packet, store, archive });
  console.log(JSON.stringify({ status: 'CAPTURED_RESEARCH_ONLY_NOT_ADMITTED', predictionHash: result.predictionHash,
    evidenceHash: result.evidenceHash, capturedAt: result.prediction.predictedAt, publishable: false, paidRequests: 0 }));
} catch (error) {
  const message = error instanceof Error ? error.message : '';
  const known = message.match(/^V1_HANDOFF_[A-Z_]+$/)?.[0]
    ?? (/source closure drift|runtime drift|manifest/i.test(message) ? 'V1_HANDOFF_FROZEN_REGISTRATION_REJECTED'
      : /receipt|identity|history|contract/i.test(message) ? 'V1_HANDOFF_EVIDENCE_REJECTED'
        : /module|import|specifier/i.test(message) ? 'V1_HANDOFF_LOCAL_MODULE_UNAVAILABLE' : 'V1_HANDOFF_OTHER');
  console.error(`V1_HANDOFF_FAILED_OR_UNCERTAIN_REVIEW_BEFORE_RETRY: ${known}`);
  process.exitCode = 1;
}