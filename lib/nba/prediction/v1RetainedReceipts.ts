import { createHash } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { readV1EventClaim, verifyV1LedgerSettlement, type V1SettledLedgerBinding } from '../../odds/autoRefreshLedger';
import { listPermanentPurchasedResearchByDate, readPermanentPurchasedResearch } from './purchasedResearchIndexStore';
import { mergeNBAResearchReceipts, nbaResearchMarketCoverage, nbaResearchReceiptToProps,
  normalizeNBAResearchReceipt, type NBAResearchReceipt } from './researchReceipt';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import { resolveV1RunReceipt } from './v1RunReceiptReference';
import { readV1HistoricalSingleGameReceipt, readV1PartialPublicationReceipt, readV1SingleGameReceipt,
  type V1SingleGamePlan } from './v1SingleGameReceipt';
import { ISOLATED_ACQUISITION_NAMESPACE, LEGACY_ACQUISITION_NAMESPACE } from '../../storage/acquisitionNamespace';

export type V1RetainedReceiptSource = Readonly<{
  runId: string;
  planKey: string;
  receiptKey: string;
  markets: string[];
}>;

export async function readV1MixedGameReceipt(input: {
  archive: V1ReceiptArchive;
  receiptKey: string;
  plan: V1SingleGamePlan;
  execute?: typeof kvEval;
  historical?: boolean;
  partialPublication?: boolean;
}) {
  const readReceipt = input.historical ? readV1HistoricalSingleGameReceipt : readV1SingleGameReceipt;
  if (input.historical && input.partialPublication) throw new Error('V1_RECEIPT_INVALID');
  const current = await (input.partialPublication ? readV1PartialPublicationReceipt : readReceipt)(
    input.archive, input.receiptKey, input.plan);
  const rawSources = input.plan.retainedReceipts;
  if (rawSources === undefined) return current;
  if (!Array.isArray(rawSources) || !rawSources.length || rawSources.length > 100
    || input.plan.games.length !== 1) throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
  const game = input.plan.games[0];
  const execute = input.execute ?? kvEval;
  const redis = { execute: (script: string, keys: string[], args: string[]) => execute(script, keys, args) };
  const runs = new Set<string>();
  const retainedMarkets = new Set<string>();
  let retained: NBAResearchReceipt | null = null;
  for (const raw of rawSources) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).sort().join(',') !== 'markets,planKey,receiptKey,runId') {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    const source = raw as V1RetainedReceiptSource;
    if (typeof source.runId !== 'string'
      || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(source.runId)
      || runs.has(source.runId) || !/^[a-f0-9]{64}$/.test(source.planKey)
      || !/^[a-f0-9]{64}$/.test(source.receiptKey) || !Array.isArray(source.markets)
      || !source.markets.length || new Set(source.markets).size !== source.markets.length
      || source.markets.some(market => typeof market !== 'string' || input.plan.markets.includes(market))) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    runs.add(source.runId);
    const index = await readPermanentPurchasedResearch(source.runId, execute);
    if (!index || index.acquisitionDate !== input.plan.slateDate || index.gameId !== game.gameId
      || index.eventId !== game.eventId || index.planKey !== source.planKey || index.receiptKey !== source.receiptKey) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    const reference = await resolveV1RunReceipt(redis, input.archive, source.runId);
    if (!reference || reference.status !== 'SETTLED' || reference.planKey !== index.planKey
      || reference.receiptKey !== index.receiptKey || reference.cost !== index.cost) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    const bytes = await input.archive.read(source.planKey);
    if (!(bytes instanceof Uint8Array) || bytes.length > 1_000_000
      || createHash('sha256').update(bytes).digest('hex') !== source.planKey) {
      throw new Error('V1_RETAINED_PLAN_INVALID');
    }
    const priorPlan: V1SingleGamePlan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (priorPlan.slateDate !== input.plan.slateDate || !Array.isArray(priorPlan.games) || priorPlan.games.length !== 1
      || priorPlan.games[0].gameId !== game.gameId || priorPlan.games[0].eventId !== game.eventId
      || !Array.isArray(priorPlan.markets)
      || source.markets.some(market => !priorPlan.markets.includes(market))) {
      throw new Error('V1_RETAINED_PLAN_INVALID');
    }
    const prior = await readReceipt(input.archive, source.receiptKey, priorPlan);
    const asOf = input.historical ? Date.parse(current.receipt.observedAt) : Date.now();
    if (prior.receipt.observedAt !== index.capturedAt || JSON.stringify(prior.expected) !== JSON.stringify(current.expected)
      || Date.parse(prior.receipt.observedAt) > Date.parse(input.plan.evaluatedAt)
      || nbaResearchMarketCoverage(prior.receipt, current.expected, source.markets,
        Date.parse(input.plan.evaluatedAt)).some(market => market.needsRefresh)
      || nbaResearchMarketCoverage(prior.receipt, current.expected, source.markets, asOf).some(market => market.needsRefresh)) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    const selected = { ...prior.receipt, requestedMarkets: [...source.markets],
      data: { ...prior.receipt.data, bookmakers: prior.receipt.data.bookmakers?.map(book => ({
        ...book, markets: book.markets?.filter(market => source.markets.includes(market.key)),
      })) } };
    retained = mergeNBAResearchReceipts(retained, selected);
    for (const market of source.markets) retainedMarkets.add(market);
  }
  const receipt = mergeNBAResearchReceipts(retained, current.receipt);
  const now = input.historical ? Date.parse(current.receipt.observedAt) : Date.now();
  if (nbaResearchMarketCoverage(receipt, current.expected, [...retainedMarkets], now).some(market => market.needsRefresh)) {
    throw new Error('V1_RETAINED_RECEIPT_EXPIRED');
  }
  return { ...current, receipt, props: nbaResearchReceiptToProps(receipt, current.expected, now),
    gameQuotes: normalizeNBAResearchReceipt(receipt, current.expected, undefined, now).filter(quote => !quote.player) };
}

export async function readV1RetainedReceipts(input: {
  date: string;
  gameId: string;
  eventId: string;
  markets: readonly string[];
  archive: V1ReceiptArchive;
  execute?: typeof kvEval;
}) {
  const execute = input.execute ?? kvEval;
  const indexes = (await listPermanentPurchasedResearchByDate(input.date, execute))
    .filter(index => index.gameId === input.gameId && index.eventId === input.eventId
      && Date.now() <= Date.parse(index.capturedAt) + 299_999)
    .sort((a, b) => Date.parse(a.capturedAt) - Date.parse(b.capturedAt) || a.runId.localeCompare(b.runId));
  const redis = { execute: (script: string, keys: string[], args: string[]) => execute(script, keys, args) };
  let merged: NBAResearchReceipt | null = null;
  let expected: { id: string; tipoff: string; homeTeam: string; awayTeam: string } | null = null;
  const sources: V1RetainedReceiptSource[] = [];
  for (const index of indexes) {
    const reference = await resolveV1RunReceipt(redis, input.archive, index.runId);
    if (!reference || reference.status !== 'SETTLED' || reference.planKey !== index.planKey
      || reference.receiptKey !== index.receiptKey || reference.cost !== index.cost) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    const bytes = await input.archive.read(index.planKey);
    if (!(bytes instanceof Uint8Array) || bytes.length > 1_000_000
      || createHash('sha256').update(bytes).digest('hex') !== index.planKey) {
      throw new Error('V1_RETAINED_PLAN_INVALID');
    }
    const plan: V1SingleGamePlan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (plan.slateDate !== input.date || !Array.isArray(plan.games) || plan.games.length !== 1
      || plan.games[0]?.gameId !== input.gameId || plan.games[0]?.eventId !== input.eventId) throw new Error('V1_RETAINED_PLAN_INVALID');
    const source = await readV1HistoricalSingleGameReceipt(input.archive, index.receiptKey, plan);
    if (source.receipt.observedAt !== index.capturedAt
      || expected && JSON.stringify(expected) !== JSON.stringify(source.expected)) {
      throw new Error('V1_RETAINED_RECEIPT_REFERENCE_INVALID');
    }
    expected = source.expected;
    const markets = nbaResearchMarketCoverage(source.receipt, source.expected, [...input.markets])
      .filter(market => !market.needsRefresh).map(market => market.id);
    if (!markets.length) continue;
    const selected = { ...source.receipt, requestedMarkets: markets,
      data: { ...source.receipt.data, bookmakers: source.receipt.data.bookmakers?.map(book => ({
        ...book, markets: book.markets?.filter(market => markets.includes(market.key)),
      })) } };
    merged = mergeNBAResearchReceipts(merged, selected);
    sources.push({ runId: index.runId, planKey: index.planKey, receiptKey: index.receiptKey, markets });
  }
  return { receipt: merged, sources };
}

export async function readV1AcquisitionHistory(input: {
  date: string; gameId: string; eventId: string; archive: V1ReceiptArchive;
}) {
  const execute = kvEval;
  const [isolatedClaim, legacyClaim] = await Promise.all([
    readV1EventClaim(input.eventId, ISOLATED_ACQUISITION_NAMESPACE),
    readV1EventClaim(input.eventId, LEGACY_ACQUISITION_NAMESPACE),
  ]);
  if (isolatedClaim && legacyClaim) throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
  const claim = isolatedClaim ?? legacyClaim;
  const namespace = legacyClaim ? LEGACY_ACQUISITION_NAMESPACE : ISOLATED_ACQUISITION_NAMESPACE;
  if (claim === null) return { previous: null, purchasedMarkets: [] as string[], runIds: [] as string[] };
  const redis = { execute: (script: string, keys: string[], args: string[]) => execute(script, keys, args) };
  const visited = new Set<string>();
  const purchasedMarkets = new Set<string>();
  let runId: string | null = claim;
  let previous: V1SettledLedgerBinding | null = null;
  while (runId !== null) {
    if (visited.has(runId) || visited.size >= 100) throw new Error('V1_ACQUISITION_HISTORY_INVALID');
    visited.add(runId);
    const index = await readPermanentPurchasedResearch(runId, execute);
    if (!index || index.acquisitionDate !== input.date || index.gameId !== input.gameId
      || index.eventId !== input.eventId) throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
    const reference = await resolveV1RunReceipt(redis, input.archive, runId);
    if (!reference || reference.status !== 'SETTLED' || reference.planKey !== index.planKey
      || reference.receiptKey !== index.receiptKey || reference.cost !== index.cost) {
      throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
    }
    const bytes = await input.archive.read(index.planKey);
    if (!(bytes instanceof Uint8Array) || bytes.length > 1_000_000
      || createHash('sha256').update(bytes).digest('hex') !== index.planKey) throw new Error('V1_ACQUISITION_HISTORY_INVALID');
    const plan: V1SingleGamePlan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (plan.slateDate !== input.date || !Array.isArray(plan.games) || plan.games.length !== 1
      || plan.games[0]?.gameId !== input.gameId || plan.games[0]?.eventId !== input.eventId) {
      throw new Error('V1_ACQUISITION_HISTORY_INVALID');
    }
    const receipt = await readV1HistoricalSingleGameReceipt(input.archive, index.receiptKey, plan);
    const envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(receipt.bytes));
    const binding: V1SettledLedgerBinding = { runId, reservationId: runId, planHash: plan.planSha256,
      eventId: input.eventId, pathHash: createHash('sha256').update(envelope.requestPath).digest('hex'),
      receiptKey: index.receiptKey, cost: index.cost };
    if (receipt.receipt.observedAt !== index.capturedAt || !await verifyV1LedgerSettlement(binding, namespace)) {
      throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
    }
    if (previous === null) previous = binding;
    for (const market of plan.markets) purchasedMarkets.add(market);
    const predecessor = plan.previousAcquisition;
    if (predecessor === undefined) {
      if (plan.retainedReceipts !== undefined) throw new Error('V1_ACQUISITION_HISTORY_UNCERTAIN');
      runId = null;
    } else {
      if (typeof predecessor !== 'string'
        || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(predecessor)) {
        throw new Error('V1_ACQUISITION_HISTORY_INVALID');
      }
      runId = predecessor;
    }
  }
  return { previous, purchasedMarkets: [...purchasedMarkets].sort(), runIds: [...visited] };
}
