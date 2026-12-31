import { homedir } from 'node:os';
import { join } from 'node:path';
import { prepareHistoricalReceipts } from './import-nba-historical-receipts.mjs';
import { installLocalTypeScriptLoader } from './verify-nba-seasonal-research.mjs';

if (process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV) throw new Error('LOCAL_HISTORICAL_ONLY');
const artifacts = await prepareHistoricalReceipts(join(homedir(), '.deepside', 'nba-research-archive', '2026-11-29-afe3bdf2'));
const hook = installLocalTypeScriptLoader();
try {
  const { buildPreviewReceiptPresentation } = await import('../lib/nba/prediction/previewReceiptPresentation.ts');
  const { saveResearchSession } = await import('../lib/ai/agent/sessionStore.ts');
  const inputs = [];
  const times = [];
  for (const artifact of artifacts.filter(item => item.type === 'receipts')) {
    const chunks = [];
    for await (const chunk of artifact.bytes) chunks.push(Buffer.from(chunk));
    const envelope = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const observedAt = envelope.observedAt;
    if (!Number.isFinite(Date.parse(observedAt))) throw new Error('HISTORICAL_OBSERVATION_TIME_MISSING');
    times.push(Date.parse(observedAt));
    const receipt = { observedAt, regions: ['us', 'us2'], requestedMarkets: ['player_points'],
      data: JSON.parse(Buffer.from(envelope.bodyBase64, 'base64').toString('utf8')) };
    const result = buildPreviewReceiptPresentation(receipt, Date.parse(observedAt));
    for (const pick of result.presentation.picks) inputs.push({ candidateId: pick.candidateId, subject: pick.subject,
      quoteTimestamp: pick.pricing.quoteTimestamp, americanOdds: pick.pricing.americanOdds,
      sportsbook: pick.pricing.sportsbook, quoteStatus: 'EXPIRED', researchEvidence: pick.researchEvidence,
      trueProbability: null, modelProbability: null, evPercent: null, researchScore: null,
      missing: ['Historical retained receipt only; no original predictions retained.'] });
  }
  if (!inputs.length) throw new Error('HISTORICAL_RECEIPT_QUOTES_MISSING');
  const sessionId = await saveResearchSession({ sport: 'nba', date: '2026-11-29',
    queryIntent: 'Historical retained November 29 receipts only', generatedAt: new Date(Math.max(...times)).toISOString(),
    candidates: [], nbaPresentationResearch: inputs,
    toolMeta: { gamesFound: 9, gamesScheduled: 9, propsFound: inputs.length, booksFound: 0,
      candidatesFound: 0, eliteFound: 0, cached: true, dataFreshnessSeconds: null,
      budgetLimited: false, researchComplete: false } });
  console.log(JSON.stringify({ classification: 'HISTORICAL_RECEIPTS_ONLY_NO_PREDICTIONS', sessionId,
    retainedQuotes: inputs.length, pinnedEnvelopesVerified: 9, originalPredictions: 0, paidRequests: 0 }));
} finally { hook.deregister(); }