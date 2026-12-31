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
let approved = false;
for (const argument of process.argv.slice(2)) {
  if (argument === '--run-cache-only' && !approved) { approved = true; continue; }
  const match = /^(--date|--store|--receipts-root|--archive-root|--manifest-hash)=(.+)$/.exec(argument);
  if (!match || options.has(match[1])) throw new Error('CACHE_ONLY_SCHEDULER_ARGUMENTS_INVALID');
  options.set(match[1], match[2]);
}
if (!approved || process.env.NBA_CACHE_ONLY_COLLECTION_ENABLED !== 'true' || options.size !== 5
  || !['--store', '--receipts-root', '--archive-root'].every(key => isAbsolute(options.get(key) ?? ''))) {
  console.log(JSON.stringify({ status: 'DISABLED_OR_CONFIGURATION_INCOMPLETE', paidRequests: 0, publishable: false }));
  process.exitCode = 1;
} else {
  const transport = globalThis.fetch;
  const configured = process.env.KV_REST_API_URL?.trim() || process.env.UPSTASH_REDIS_REST_URL?.trim();
  let kvOrigin;
  try { kvOrigin = new URL(configured).origin; } catch { kvOrigin = null; }
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.protocol !== 'https:' || url.hostname === 'api.the-odds-api.com' || !kvOrigin || !(url.origin === kvOrigin
      || ['site.api.espn.com', 'site.web.api.espn.com'].includes(url.hostname))) {
      throw new Error('CACHE_ONLY_SCHEDULER_NETWORK_DENIED');
    }
    return transport(input, { ...init, redirect: 'error' });
  };
  try {
    if (!kvOrigin) throw new Error('CACHE_ONLY_STORAGE_UNAVAILABLE');
    const { V1ForwardStore } = await import('../lib/nba/prediction/v1ForwardStore.ts');
    const { loadV1EvidencePacket } = await import('../lib/nba/prediction/v1EvidencePacketLoader.ts');
    const { requireV1SchedulerRegistration } = await import('../lib/nba/prediction/v1SchedulerRegistration.ts');
    const { exactV1SchedulerEvent } = await import('../lib/nba/prediction/v1SchedulerEventGate.ts');
    const { loadNBAResearchEvents } = await import('../lib/nba/prediction/researchReceipt.ts');
    const { V1HandoffArchive } = await import('../lib/nba/prediction/v1HandoffArchive.ts');
    const { handoffV2RecordsToV1 } = await import('../lib/nba/prediction/v1ResearchHandoff.ts');
    const { captureCachedNBAProspectiveGame } = await import('../lib/nba/prospectiveLedger/capture.ts');
    const { cacheOnlySchedulerStore } = await import('../lib/nba/prospectiveLedger/cacheOnlySchedulerStore.ts');
    const { runCacheOnlyNBASchedulerTick } = await import('../lib/nba/prospectiveLedger/cacheOnlyScheduler.ts');
    const { getNBASchedule } = await import('../lib/nba/schedule.ts');
    const root = options.get('--receipts-root');
    const store = new V1ForwardStore(options.get('--store'), root);
    const manifestHash = options.get('--manifest-hash');
    requireV1SchedulerRegistration(store, manifestHash, new Date());
    const archive = new V1HandoffArchive(options.get('--archive-root'));
    const verifiedSchedule = async date => {
      const games = await getNBASchedule(date);
      const events = await loadNBAResearchEvents(date);
      return games.map(game => exactV1SchedulerEvent(game, events) ? game : { ...game, phase: 'UNKNOWN' });
    };
    const result = await runCacheOnlyNBASchedulerTick(options.get('--date'), {
      enabled: true, now: () => new Date(), schedule: verifiedSchedule, store: cacheOnlySchedulerStore,
      captureCachedNBAProspectiveGame: (input, overrides) => captureCachedNBAProspectiveGame(input, {
        ...overrides, schedule: requestedDate => requestedDate === input.date ? overrides.schedule(requestedDate) : Promise.resolve([]),
      }),
      forwardHandoff: records => handoffV2RecordsToV1({ records, store, archive, loadEvidence: async snapshot => {
        const packet = loadV1EvidencePacket(root, snapshot.predictionId);
        if (packet && packet.forward?.manifestHash !== manifestHash) throw new Error('CACHE_ONLY_PACKET_REGISTRATION_MISMATCH');
        return packet;
      } }),
    });
    console.log(JSON.stringify({ ...result, paidRequests: 0, publishable: false }));
    if (['STORE_ERROR', 'SCHEDULE_ERROR', 'OUTCOME_UNCONFIRMED', 'CAPTURE_FAILED', 'FORWARD_REVIEW_REQUIRED'].includes(result.status)) process.exitCode = 1;
  } catch {
    console.error('CACHE_ONLY_SCHEDULER_FAILED_OR_UNCERTAIN_REVIEW_BEFORE_RETRY');
    process.exitCode = 1;
  } finally { globalThis.fetch = transport; }
}