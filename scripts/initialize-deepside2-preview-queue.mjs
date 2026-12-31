import { register } from 'node:module';

register('./deepside2-ts-loader.mjs', import.meta.url);

function safeCode(error) {
  return error instanceof Error && /^[A-Z][A-Z0-9_]{0,80}$/.test(error.message)
    ? error.message : 'DEEPSIDE2_QUEUE_INITIALIZATION_FAILED';
}

async function main() {
  if (process.env.VERCEL_ENV !== 'preview' || process.env.DEEPSIDE2_LIVE_RESEARCH_ENABLED !== 'true'
    || !/^[a-z][a-z0-9-]{7,63}$/.test(process.env.DEEPSIDE_PREVIEW_STORAGE_NAMESPACE ?? '')
    || !process.env.DEEPSIDE2_QUEUE_INITIALIZATION_TOKEN) {
    throw new Error('DEEPSIDE2_PREVIEW_QUEUE_INITIALIZATION_UNAVAILABLE');
  }
  const { hasDurableKV } = await import('../lib/storage/kv.ts');
  if (!hasDurableKV()) throw new Error('DEEPSIDE2_PREVIEW_QUEUE_INITIALIZATION_UNAVAILABLE');
  const { initializeFreshDeepside2Queue } = await import('../lib/nba/deepside2/queueInitializer.ts');
  await initializeFreshDeepside2Queue(process.env.DEEPSIDE2_QUEUE_INITIALIZATION_TOKEN);
  console.log('DeepSide 2 Preview queue initialized in its isolated, verified-empty namespace.');
}

main().catch(error => {
  console.error('[deepside2-preview-queue-init]', safeCode(error));
  process.exitCode = 1;
});
