import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { verifyNBAOperatorGrant, verifyNBASlateBatchGrant } from '../operatorGrant';
import type { NBAGame } from '../types';
import type { OddsEvent } from '../../odds/types';
import { sameLocalSlateTeam } from './localSlateTeamIdentity';
import { nbaFullSlatePlanToken } from './researchPreflight';
import { nbaResearchSlateDate, NBA_VERIFIED_RESEARCH_MARKETS } from './researchReceipt';
import type { V1ReceiptArchive } from './v1HostedReceiptCapture';
import type { V1SingleGamePlan } from './v1SingleGameReceipt';
import { claimV1AcquisitionDispatch, type V1DispatchClaimRedis } from './v1AcquisitionDispatchClaim';

export const V1_CANONICAL_PLAN_LIMITATIONS = 'Server-only: the signer and caller must obtain the current preflight, schedule and provider event from authenticated, authoritative sources. Every hosted paid V1 plan requires a passkey-issued one-off test authorization with cumulative credit and request caps; legacy grants without it fail closed. The bundle preserves supplied identities but does not authenticate upstream sources. The archive contains short-lived bearer material and requires immutable, access-controlled storage. This linkage does not authorize recurring operation or live custody.';

type Preflight = Parameters<typeof nbaFullSlatePlanToken>[0];
type Schedule = Pick<NBAGame, 'id' | 'gameTime' | 'homeTeam' | 'awayTeam' | 'completed'>;
type Payload = { version: 1; signedAt: number; grantToken: string; preflight: Preflight; planBase64: string;
  schedule: Schedule; sourceEvent: OddsEvent; eventId: string; requestPath: string; cost: number };
type Current = { preflight: Preflight; schedule: Schedule; sourceEvent: OddsEvent; eventId: string;
  planBytes: Uint8Array; requestPath: string; cost: number };
const hash = (value: Uint8Array | string) => createHash('sha256').update(value).digest('hex');
const signature = (payload: string, secret: string) => createHmac('sha256', secret)
  .update(`deepside-v1-canonical-plan-bundle-v1:${payload}`).digest();
const reject = (): never => { throw new Error('V1_CANONICAL_PLAN_REJECTED'); };

function verifyPayload(payload: Payload, secret: string, now: number, current?: Current) {
  if (!payload || payload.version !== 1 || !Number.isSafeInteger(payload.signedAt) || payload.signedAt > now
    || typeof payload.grantToken !== 'string' || typeof payload.planBase64 !== 'string'
    || payload.planBase64.length > 1_400_000 || !payload.preflight || !payload.schedule || !payload.sourceEvent) return reject();
  const planBytes = Buffer.from(payload.planBase64, 'base64');
  if (!planBytes.length || planBytes.length > 1_000_000 || planBytes.toString('base64') !== payload.planBase64) return reject();
  let plan: V1SingleGamePlan;
  try { plan = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(planBytes)); } catch { return reject(); }
  const { planSha256, ...unsigned } = plan ?? {};
  if (!plan || !/^[a-f0-9]{64}$/.test(planSha256) || hash(JSON.stringify(unsigned)) !== planSha256
    || !Array.isArray(plan.games) || plan.games.length !== 1 || !Array.isArray(plan.markets)) return reject();
  const preflight = payload.preflight;
  if (!Array.isArray(preflight.games) || !preflight.games.length || !Array.isArray(preflight.markets)) return reject();
  const planToken = nbaFullSlatePlanToken(preflight);
  const selected = preflight.games.find(game => game.eventId === payload.eventId);
  if (selected?.custodyDigest !== undefined) {
    const custody = plan.custody;
    if (!/^[a-f0-9]{64}$/.test(selected.custodyDigest) || !custody || typeof custody !== 'object'
      || Array.isArray(custody) || hash(JSON.stringify(custody)) !== selected.custodyDigest) return reject();
    const evidence = custody as { previous?: { runId?: unknown } | null; retainedReceipts?: unknown };
    if (JSON.stringify(evidence.retainedReceipts) !== JSON.stringify(plan.retainedReceipts ?? [])
      || (evidence.previous?.runId ?? undefined) !== plan.previousAcquisition) return reject();
  } else if (plan.custody !== undefined || plan.previousAcquisition !== undefined) return reject();
  const verifyGrant = (scope: Parameters<typeof verifyNBAOperatorGrant>[2]) =>
    verifyNBAOperatorGrant(payload.grantToken, secret, scope, payload.signedAt)
      ?? verifyNBASlateBatchGrant(payload.grantToken, secret, scope, payload.signedAt);
  const grant = verifyGrant({ date: preflight.date, planToken });
  if (!grant || !grant.testAuthorization || payload.signedAt < grant.issuedAt || !selected || !selected.refreshMarkets.length) return reject();
  const expected = { date: preflight.date, planToken, markets: preflight.markets, regions: ['us', 'us2'],
    maxCredits: preflight.estimatedCredits, maxRequests: preflight.games.filter(game => game.refreshMarkets.length).length };
  const scope = grant.games != null ? { ...expected, gameId: '', eventId: '', refreshMarkets: [], games: preflight.games }
    : preflight.games.length === 1 ? { ...expected, gameId: selected.gameId, eventId: selected.eventId, refreshMarkets: selected.refreshMarkets } : null;
  if (!scope || !verifyGrant(scope)) return reject();
  const markets = NBA_VERIFIED_RESEARCH_MARKETS.filter(market => selected.refreshMarkets.includes(market));
  const path = `/v4/sports/basketball_nba/events/${payload.eventId}/odds?${new URLSearchParams({ regions: 'us,us2', markets: markets.join(','), oddsFormat: 'american' })}`;
  const game = plan.games[0];
  const schedule = payload.schedule;
  const event = payload.sourceEvent;
  const scheduled = Date.parse(schedule.gameTime);
  const start = Date.parse(event.commenceTime);
  const evaluated = Date.parse(plan.evaluatedAt);
  if (markets.length !== selected.refreshMarkets.length || JSON.stringify(plan.markets) !== JSON.stringify(markets)
    || payload.requestPath !== path || payload.cost !== markets.length * 2 || plan.slateDate !== preflight.date
    || game.gameId !== selected.gameId || game.eventId !== selected.eventId || schedule.id !== game.gameId
    || event.id !== game.eventId || schedule.completed !== false || !Number.isFinite(scheduled) || !Number.isFinite(start)
    || !Number.isFinite(evaluated) || evaluated > payload.signedAt || Math.min(scheduled, start) <= payload.signedAt
    || Math.abs(scheduled - start) > 900000 || Date.parse(game.scheduledStart) !== scheduled || Date.parse(game.providerStart) !== start
    || nbaResearchSlateDate(schedule.gameTime) !== preflight.date || nbaResearchSlateDate(event.commenceTime) !== preflight.date
    || !sameLocalSlateTeam(game.home, schedule.homeTeam?.displayName) || !sameLocalSlateTeam(game.away, schedule.awayTeam?.displayName)
    || !sameLocalSlateTeam(game.home, event.homeTeam) || !sameLocalSlateTeam(game.away, event.awayTeam)
    || sameLocalSlateTeam(game.home, game.away)) return reject();
  if (current && (now >= grant.expiresAt || now >= Math.min(scheduled, start)
    || current.eventId !== payload.eventId || current.requestPath !== path || current.cost !== payload.cost
    || !(current.planBytes instanceof Uint8Array) || !Buffer.from(current.planBytes).equals(planBytes)
    || JSON.stringify(current.preflight) !== JSON.stringify(preflight)
    || JSON.stringify(current.schedule) !== JSON.stringify(schedule) || JSON.stringify(current.sourceEvent) !== JSON.stringify(event))) return reject();
  return { plan, planBytes, planKey: hash(planBytes), planHash: planSha256, planToken, eventId: payload.eventId,
    requestPath: path, cost: payload.cost, expiresAt: grant.expiresAt,
    authorization: { maxCredits: grant.maxCredits, maxRequests: grant.maxRequests,
      ...(grant.testAuthorization ? { testAuthorization: grant.testAuthorization } : {}) } };
}

export function signV1CanonicalPlanBundle(input: Current & { grantToken: string; secret: string }): Uint8Array {
  if (typeof window !== 'undefined') return reject();
  const snapshot = structuredClone(input);
  const selected = snapshot.preflight.games.find(game => game.eventId === snapshot.eventId);
  if (!selected) return reject();
  const payload: Payload = { version: 1, signedAt: Date.now(), grantToken: snapshot.grantToken, preflight: snapshot.preflight,
    planBase64: Buffer.from(snapshot.planBytes).toString('base64'), schedule: snapshot.schedule, sourceEvent: snapshot.sourceEvent,
    eventId: snapshot.eventId, requestPath: snapshot.requestPath, cost: snapshot.cost };
  verifyPayload(payload, snapshot.secret, payload.signedAt, snapshot);
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return Buffer.from(`${encoded}.${signature(encoded, snapshot.secret).toString('base64url')}`);
}

export function verifyV1CanonicalPlanBundle(bundle: Uint8Array, secret: string, current?: Current) {
  if (typeof window !== 'undefined' || !(bundle instanceof Uint8Array) || bundle.length > 2_000_000) return reject();
  const parts = Buffer.from(bundle).toString('ascii').split('.');
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1]) || typeof secret !== 'string') return reject();
  const supplied = Buffer.from(parts[1], 'base64url');
  const expected = signature(parts[0], secret);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected) || supplied.toString('base64url') !== parts[1]) return reject();
  let payload: Payload;
  try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return reject(); }
  return verifyPayload(payload, secret, Date.now(), current && structuredClone(current));
}

export async function archiveV1CanonicalPlanBundle(archive: V1ReceiptArchive, bundle: Uint8Array, secret: string, current: Current) {
  const bundleBytes = Uint8Array.from(bundle);
  const snapshot = structuredClone(current);
  const verified = verifyV1CanonicalPlanBundle(bundleBytes, secret, snapshot);
  const bundleKey = hash(bundleBytes);
  for (const [key, bytes] of [[verified.planKey, verified.planBytes], [bundleKey, bundleBytes]] as const) {
    verifyV1CanonicalPlanBundle(bundleBytes, secret, snapshot);
    if (await archive.save(key, Uint8Array.from(bytes)) !== true) throw new Error('V1_PLAN_ARCHIVE_UNCERTAIN');
    const stored = await archive.read(key);
    if (!(stored instanceof Uint8Array) || !Buffer.from(stored).equals(bytes)) throw new Error('V1_PLAN_ARCHIVE_UNCERTAIN');
  }
  return { ...verified, bundleKey };
}

export async function readV1CanonicalPlanBundle(archive: V1ReceiptArchive, bundleKey: string, secret: string, current?: Current) {
  if (!/^[a-f0-9]{64}$/.test(bundleKey)) return reject();
  const snapshot = current && structuredClone(current);
  const stored = await archive.read(bundleKey);
  if (!(stored instanceof Uint8Array)) return reject();
  const bytes = Uint8Array.from(stored);
  if (hash(bytes) !== bundleKey) return reject();
  const verified = verifyV1CanonicalPlanBundle(bytes, secret, snapshot);
  const original = await archive.read(verified.planKey);
  if (!(original instanceof Uint8Array) || !Buffer.from(original).equals(verified.planBytes)) return reject();
  return verifyV1CanonicalPlanBundle(bytes, secret, snapshot);
}

export async function claimV1CanonicalPlanDispatch(input: { archive: V1ReceiptArchive; redis: V1DispatchClaimRedis;
  bundleKey: string; secret: string; current: Current }) {
  const current = structuredClone(input.current);
  const verified = await readV1CanonicalPlanBundle(input.archive, input.bundleKey, input.secret, current);
  await claimV1AcquisitionDispatch(input.redis, { planHash: verified.planToken, eventId: verified.eventId,
    requestPath: verified.requestPath, expiresAtMs: verified.expiresAt });
  return { planKey: verified.planKey, planHash: verified.planHash, eventId: verified.eventId,
    requestPath: verified.requestPath, cost: verified.cost };
}