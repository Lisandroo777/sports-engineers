export async function boundedMap(items, { concurrency, deadline, now = Date.now }, task) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1 || !Number.isFinite(deadline)) {
    throw new Error('NBA_PREPARATION_BOUNDS_INVALID');
  }
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      if (now() >= deadline) {
        results[index] = { status: 'skipped', reason: 'NBA_PREPARATION_DEADLINE' };
        continue;
      }
      try {
        results[index] = { status: 'fulfilled', value: await task(items[index], index) };
      } catch (error) {
        results[index] = { status: 'rejected', reason: error instanceof Error ? error.message : 'UNKNOWN' };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}