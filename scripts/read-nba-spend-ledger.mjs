const dates = ['2026-11-06', '2026-11-07'];
const prefix = 'deepside:odds:auto:v2:';

async function main() {
  const storageUrl = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const storageToken = process.env.KV_REST_API_READ_ONLY_TOKEN || process.env.KV_REST_API_TOKEN
    || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!storageUrl || !storageToken || /\[(SENSITIVE|REDACTED)\]/i.test(storageToken)) {
    throw new Error('STORAGE_CREDENTIAL_UNAVAILABLE');
  }
  const url = new URL('/pipeline', storageUrl);
  if (url.protocol !== 'https:') throw new Error('STORAGE_URL_INVALID');
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${storageToken}`, 'content-type': 'application/json' },
    body: JSON.stringify([
      ...dates.map(date => ['HMGET', `${prefix}day:${date}`, 'spent', 'actual', 'unknown']),
      ['HMGET', `${prefix}account`, 'remaining', 'pending', 'observed'],
    ]),
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('STORAGE_READ_FAILED');
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== 3 || rows.some(row => row.error
    || !Array.isArray(row.result) || row.result.length !== 3
    || row.result.some(value => value !== null && !/^\d+$/.test(String(value))))) {
    throw new Error('STORAGE_READ_INVALID');
  }
  const days = dates.map((date, index) => ({ date,
    chargedCredits: Number(rows[index].result[0] ?? 0),
    knownActualCredits: Number(rows[index].result[1] ?? 0),
    unknownOutcomeCredits: Number(rows[index].result[2] ?? 0),
  }));
  console.log(JSON.stringify({ status: 'READ_ONLY_LEDGER_NO_PROVIDER_CALLS', days,
    providerRemaining: rows[2].result[0] == null ? null : Number(rows[2].result[0]),
    pendingCredits: Number(rows[2].result[1] ?? 0),
    balanceObservedAt: rows[2].result[2] == null ? null : Number(rows[2].result[2]) * 1000,
  }));
}

main().catch(() => {
  console.error('READ_ONLY_LEDGER_UNAVAILABLE_NO_SPEND');
  process.exitCode = 1;
});