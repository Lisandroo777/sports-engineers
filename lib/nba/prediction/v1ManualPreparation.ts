import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { kvEval } from '../../storage/kv';
import { readNBAStrictPublicEvidence, restoreNBAStrictPublicEvidence, serializeNBAStrictPublicEvidence, type NBAPreparedPublicEvidence } from '../../finder/nbaPreparedPublicEvidence';
import { requirePreparedAcquisitionReadiness } from './v1PreparedAcquisitionReadiness';
import { readV1DiscoveryEvidence } from './v1DiscoveryEvidence';
import { nbaFullSlatePlanToken, planNBAResearch } from './researchPreflight';
import { nbaResearchMarketCoverage } from './researchReceipt';
import type { createV1SingleGamePreflight } from './v1SingleGamePreflight';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';

export type ManualPreparedPreflight = Awaited<ReturnType<ReturnType<typeof createV1SingleGamePreflight>>>;
type Scope = { date: string; gameId: string; markets: string[]; planToken: string };
type RecordPayload = { version: 1; preparationId: string; discoveryKey: string; sourceHash: string;
  observedAt: number; evaluatedAt: string; expiresAt: number; current: Omit<ManualPreparedPreflight, 'planBytes'> & { planBase64: string };
  summary: { players: number; eligible: Array<{ playerId: number; markets: string[] }>;
    excluded: Array<{ playerId: number; market: string; reason: string }>; limitations?: string[]; actionablePlayerCount?: number } };
const hash = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
function containsSensitiveText(text: string, secrets: string[]): boolean {
  return secrets.some(value => [value, encodeURIComponent(value), Buffer.from(value).toString('base64')]
    .some(pattern => text.includes(pattern)));
}
function containsSensitiveBytes(bytes: Uint8Array, secrets: string[]): boolean {
  const content = Buffer.from(bytes);
  return secrets.some(value => [value, encodeURIComponent(value), Buffer.from(value).toString('base64')]
    .some(pattern => content.includes(Buffer.from(pattern))));
}
function containsSensitiveSource(serialized: string, secrets: string[]): boolean {
  if (containsSensitiveText(serialized, secrets)) return true;
  for (const match of serialized.matchAll(/\{"preparedBytes":"([A-Za-z0-9+/]*={0,2})"\}/g)) {
    const encoded = match[1];
    const decoded = Buffer.from(encoded, 'base64');
    if (decoded.toString('base64') !== encoded || containsSensitiveBytes(decoded, secrets)) return true;
  }
  return false;
}
type PreparationDiagnosticCode =
  | 'V1_MANUAL_PREPARATION_INVALID_SERVER_CONFIG'
  | 'V1_MANUAL_PREPARATION_INVALID_ID'
  | 'V1_MANUAL_PREPARATION_INVALID_STORAGE_READ'
  | 'V1_MANUAL_PREPARATION_INVALID_ENVELOPE'
  | 'V1_MANUAL_PREPARATION_INVALID_SIGNATURE'
  | 'V1_MANUAL_PREPARATION_INVALID_PAYLOAD'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_PREFLIGHT'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_BINDING'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_TOO_LARGE'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_SECRET_DETECTED'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD_TOO_LARGE'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD_SECRET_DETECTED'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_RETAINED_RECEIPT'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_RETAINED_MARKET'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_EXPIRY'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_ARCHIVE'
  | 'V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_SCOPE'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_ARCHIVE'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_SCHEDULE'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_DISCOVERY'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_RECEIPT'
  | 'V1_MANUAL_PREPARATION_INVALID_RESOLVE_EXPIRY';
const reject = (diagnosticCode: PreparationDiagnosticCode): never => {
  const error = new Error('V1_MANUAL_PREPARATION_INVALID');
  Object.defineProperty(error, 'diagnosticCode', { value: diagnosticCode });
  throw error;
};
const key = (id: string) => `nba:prediction:v1:manual-preparation:${id}`;
const writeScript = `-- nba-manual-preparation-create
return redis.call('SET', KEYS[1], ARGV[1], 'NX', 'EX', 86400)`;
const readScript = `-- nba-manual-preparation-read
return redis.call('GET', KEYS[1])`;

export function createV1ManualPreparationStore(archive: V1ReceiptArchive, secret: string,
  execute: typeof kvEval = kvEval) {
  if (typeof window !== 'undefined' || typeof secret !== 'string' || secret.length < 32) {
    return reject('V1_MANUAL_PREPARATION_INVALID_SERVER_CONFIG');
  }
  const sign = (payload: string) => createHmac('sha256', secret).update(`nba-manual-preparation-v1:${payload}`).digest();
  async function read(id: string) {
    if (!idPattern.test(id)) return reject('V1_MANUAL_PREPARATION_INVALID_ID');
    const raw = await execute<unknown>(readScript, [key(id)], []);
    if (typeof raw !== 'string' || raw.length > 250000) return reject('V1_MANUAL_PREPARATION_INVALID_STORAGE_READ');
    const envelope = JSON.parse(raw);
    if (!envelope || typeof envelope !== 'object' || typeof envelope.payload !== 'string'
      || !/^[a-f0-9]{64}$/.test(envelope.signature)) return reject('V1_MANUAL_PREPARATION_INVALID_ENVELOPE');
    const supplied = Buffer.from(envelope.signature, 'hex');
    if (!timingSafeEqual(supplied, sign(envelope.payload))) return reject('V1_MANUAL_PREPARATION_INVALID_SIGNATURE');
    const value = JSON.parse(envelope.payload) as RecordPayload;
    if (value.version !== 1 || value.preparationId !== id || !/^[a-f0-9]{64}$/.test(value.sourceHash)
      || !Number.isFinite(value.expiresAt) || !Number.isFinite(value.observedAt)) {
      return reject('V1_MANUAL_PREPARATION_INVALID_PAYLOAD');
    }
    return value;
  }
  function summary(value: RecordPayload) {
    return { preparationId: value.preparationId, status: Date.now() < value.expiresAt ? 'PUBLIC_EVIDENCE_READY' : 'EXPIRED',
      date: value.current.preflight.date, gameId: value.current.preflight.games[0].gameId,
      markets: value.current.preflight.markets, planToken: value.current.planToken, sourceHash: value.sourceHash,
      evaluatedAt: value.evaluatedAt, observedAt: value.observedAt, expiresAt: value.expiresAt,
      readiness: value.summary, paidRequests: 0, approvalGranted: false };
  }
  return {
    async save(current: ManualPreparedPreflight, evidence: NBAPreparedPublicEvidence, discoveryKey: string, discoverySecret: string,
      readReceipt?: Parameters<typeof createV1SingleGamePreflight>[0]['readReceipt']) {
      if (!current || !current.preflight || !Array.isArray(current.preflight.games)
        || current.preflight.games.length !== 1 || !current.preflight.games[0] || current.preflight.games[0].eventId !== current.eventId
        || current.preflight.games[0].gameId !== current.schedule?.id) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_PREFLIGHT');
      const date = current.preflight.date;
      const readiness = requirePreparedAcquisitionReadiness(evidence, date, current.preflight.games[0].gameId, current.preflight.markets);
      const publicEvidence = readNBAStrictPublicEvidence(evidence, date);
      const schedules = publicEvidence.schedule.filter(game => game.id === current.preflight.games[0].gameId);
      if (schedules.length !== 1 || JSON.stringify(schedules[0]) !== JSON.stringify(current.schedule)
        || nbaFullSlatePlanToken(current.preflight) !== current.planToken) {
        return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_BINDING');
      }
      const discovery = await readV1DiscoveryEvidence(archive, discoveryKey, discoverySecret);
      const bytes = serializeNBAStrictPublicEvidence(evidence, date);
      if (bytes.length > MAX_SOURCE_BYTES) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_TOO_LARGE');
      const secrets = [secret, discoverySecret, process.env.THE_ODDS_API_KEY, process.env.ODDS_API_KEY,
        process.env.V1_DISCOVERY_OPERATOR_SECRET, process.env.OPENAI_API_KEY].filter((value): value is string => typeof value === 'string' && value.length >= 16);
      const serialized = Buffer.from(bytes).toString('utf8');
      if (containsSensitiveSource(serialized, secrets)) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_SECRET_DETECTED');
      const sourceHash = hash(bytes);
      const { planBytes, ...rest } = current;
      const plan = JSON.parse(Buffer.from(planBytes).toString('utf8'));
      const refreshMarkets = new Set<string>(current.preflight.games[0].refreshMarkets);
      const retainedMarkets = current.preflight.markets.filter(market => !refreshMarkets.has(market));
      let quoteDeadline = Infinity;
      if (retainedMarkets.length) {
        if (!readReceipt) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RETAINED_RECEIPT');
        const cached = await readReceipt(current.eventId);
        if (cached.status !== 'found') return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RETAINED_RECEIPT');
        const receipt = cached.receipt;
        const coverage = nbaResearchMarketCoverage(receipt, { id: current.eventId, tipoff: current.sourceEvent.commenceTime,
          homeTeam: current.sourceEvent.homeTeam, awayTeam: current.sourceEvent.awayTeam }, retainedMarkets);
        for (const market of coverage) {
          if (market.needsRefresh) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RETAINED_MARKET');
          const observed = Date.parse(receipt.marketObservedAt?.[market.id] ?? receipt.observedAt);
          const freshness = market.id.endsWith('_q1') ? 120000 : 300000;
          const updates = market.state === 'FRESH' ? (receipt.data.bookmakers ?? []).flatMap(book =>
            (book.markets ?? []).filter(row => row.key === market.id).map(row => Date.parse(row.last_update!) + freshness - 1)) : [];
          quoteDeadline = Math.min(quoteDeadline, observed + (market.state === 'NOT_POSTED' ? 60000 : freshness) - 1,
            Date.parse(receipt.observedAt) + 3600000 - 1, ...updates);
        }
      }
      const expiresAt = Math.min(publicEvidence.observedAt + 300000, Date.parse(discovery.completedAt) + 300000,
        Date.parse(plan.evaluatedAt) + 300000, Date.parse(current.conservativeCutoff), readiness.deadlineMs, quoteDeadline);
      if (!Number.isFinite(expiresAt) || Date.now() >= expiresAt) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_EXPIRY');
      const payload: RecordPayload = { version: 1, preparationId: randomUUID(), discoveryKey, sourceHash,
        observedAt: publicEvidence.observedAt, evaluatedAt: plan.evaluatedAt, expiresAt,
        current: { ...rest, planBase64: Buffer.from(planBytes).toString('base64') },
        summary: { players: readiness.players, eligible: readiness.eligible.map(player => ({ playerId: player.playerId, markets: player.markets })),
          excluded: readiness.excluded.map(row => ({ playerId: row.playerId, market: row.market, reason: row.reason })),
          limitations: readiness.limitations ?? [], actionablePlayerCount: readiness.actionablePlayerCount ?? 0 } };
      const encoded = JSON.stringify(payload);
      if (encoded.length > 200000) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD_TOO_LARGE');
      if (containsSensitiveText(encoded, secrets) || containsSensitiveBytes(planBytes, secrets)) {
        return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD_SECRET_DETECTED');
      }
      let archiveSaved: boolean;
      try { archiveSaved = await archive.save(sourceHash, bytes); }
      catch (error) {
        if (error instanceof Error && error.message === 'NBA_V1_BLOB_TOO_LARGE') {
          return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_SOURCE_TOO_LARGE');
        }
        throw error;
      }
      if (archiveSaved !== true) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_ARCHIVE');
      const stored = await archive.read(sourceHash);
      if (!(stored instanceof Uint8Array) || stored.length > MAX_SOURCE_BYTES || hash(stored) !== sourceHash) {
        return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_ARCHIVE');
      }
      if (await execute(writeScript, [key(payload.preparationId)],
        [JSON.stringify({ payload: encoded, signature: sign(encoded).toString('hex') })]) !== 'OK') {
        return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD');
      }
      const saved = await read(payload.preparationId);
      if (Date.now() >= saved.expiresAt) return reject('V1_MANUAL_PREPARATION_INVALID_SAVE_RECORD');
      return summary(saved);
    },
    async status(id: string) { return summary(await read(id)); },
    async resolve(id: string, scope: Scope, discoverySecret: string,
      readReceipt: Parameters<typeof createV1SingleGamePreflight>[0]['readReceipt']) {
      const value = await read(id);
      const { planBase64, ...rest } = value.current;
      const current = { ...rest, planBytes: Buffer.from(planBase64, 'base64') };
      if (Date.now() < value.observedAt || Date.now() >= value.expiresAt
        || current.preflight.date !== scope.date || current.preflight.games.length !== 1
        || current.preflight.games[0].gameId !== scope.gameId || current.planToken !== scope.planToken
        || nbaFullSlatePlanToken(current.preflight) !== scope.planToken
        || JSON.stringify([...current.preflight.markets].sort()) !== JSON.stringify([...scope.markets].sort())
        || Date.now() >= Date.parse(current.conservativeCutoff)) return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_SCOPE');
      const bytes = await archive.read(value.sourceHash);
      if (!(bytes instanceof Uint8Array) || bytes.length > MAX_SOURCE_BYTES || hash(bytes) !== value.sourceHash) {
        return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_ARCHIVE');
      }
      const evidence = await restoreNBAStrictPublicEvidence(bytes, scope.date);
      const prepared = readNBAStrictPublicEvidence(evidence, scope.date);
      const game = prepared.schedule.filter(row => row.id === scope.gameId);
      if (game.length !== 1 || JSON.stringify(game[0]) !== JSON.stringify(current.schedule)) {
        return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_SCHEDULE');
      }
      const discovery = await readV1DiscoveryEvidence(archive, value.discoveryKey, discoverySecret);
      const event = discovery.events.filter((row: unknown) => (row as { id?: string })?.id === current.eventId) as Array<Record<string, unknown>>;
      if (event.length !== 1 || event[0].sport_key !== 'basketball_nba' || event[0].home_team !== current.sourceEvent.homeTeam
        || event[0].away_team !== current.sourceEvent.awayTeam || event[0].commence_time !== current.sourceEvent.commenceTime) {
        return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_DISCOVERY');
      }
      const cached = await readReceipt(current.eventId);
      const replanned = planNBAResearch([current.sourceEvent], current.preflight.markets,
        new Map([[current.eventId, cached.status === 'found' ? cached.receipt : null]]), current.cost, Date.now(), true,
        current.minimumQuoteValidityMs ?? 0);
      if (JSON.stringify(replanned.games[0].refreshMarkets) !== JSON.stringify(current.preflight.games[0].refreshMarkets)) {
        return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_RECEIPT');
      }
      requirePreparedAcquisitionReadiness(evidence, scope.date, scope.gameId, scope.markets);
      if (Date.now() >= value.expiresAt) return reject('V1_MANUAL_PREPARATION_INVALID_RESOLVE_EXPIRY');
      return { current, evidence, sourceHash: value.sourceHash, discoveryKey: value.discoveryKey, expiresAt: value.expiresAt };
    },
  };
}