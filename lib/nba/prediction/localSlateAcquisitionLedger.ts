import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, openSync, readFileSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import type { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';
import { sameLocalSlateTeam } from './localSlateTeamIdentity.ts';
import { NBA_FULL_SLATE_BATCH_CREDIT_CAP, NBA_FULL_SLATE_MARKETS } from '../fullSlateScope';

type Plan = ReturnType<typeof prepareLocalSlateAcquisitionPlan>;
type Action =
  | { type: 'init'; plan: Plan; budget: number }
  | { type: 'reserve' | 'claim'; eventId: string; atMs: number }
  | { type: 'receipt'; eventId: string; actualCredits: number | null; bodyBase64: string; bodySha256: string;
      observedAt: string; httpStatus: number; requestPath: string }
  | { type: 'stop'; reason: string };
type RecordEntry = { previousHash: string; action: Action; hash: string };
type State = { plan: Plan; budget: number; events: Map<string, 'reserved' | 'claimed' | 'finished'>; actual: bigint; charged: bigint; stopped: boolean };

export const LOCAL_SLATE_LEDGER_LIMITATIONS = 'Local and tamperable; caller approval is not authorization or a provider-enforced spending cap. No dispatch or credentials are provided. Caller-supplied times and receipts are not independently verified.';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fail = (reason: string): never => { throw new Error(`NBA_LOCAL_LEDGER_${reason}`); };
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const pendingCredits = (state: State) => [...state.events.entries()].reduce((total, [eventId, status]) =>
  status === 'reserved' || status === 'claimed'
    ? total + BigInt(state.plan.games.find(game => game.eventId === eventId)!.expectedCredits) : total, BigInt(0));

function validatePlan(plan: Plan) {
  if (!plan || typeof plan !== 'object') return fail('PLAN_INVALID');
  const { planSha256, ...unsigned } = plan;
  if (!/^[a-f0-9]{64}$/.test(planSha256) || digest(JSON.stringify(unsigned)) !== planSha256) return fail('PLAN_HASH_INVALID');
  if (plan.version !== 1 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.paidAuthorization !== 'NOT_GRANTED'
    || plan.oddsFormat !== 'american' || plan.retries !== 0
    || !Array.isArray(plan.markets) || plan.markets.length < 1 || new Set(plan.markets).size !== plan.markets.length
    || plan.markets.some(market => !(NBA_FULL_SLATE_MARKETS as readonly string[]).includes(market))
    || JSON.stringify(plan.regions) !== JSON.stringify(['us', 'us2']) || !Array.isArray(plan.games)
    || plan.maximumRequests !== plan.games.length
    || plan.expectedCredits !== plan.games.length * plan.markets.length * plan.regions.length
    || plan.expectedCredits > NBA_FULL_SLATE_BATCH_CREDIT_CAP) return fail('PLAN_SCOPE_INVALID');
  const events = new Set<string>();
  const games = new Set<string>();
  for (const game of plan.games) {
    const scheduled = Date.parse(game.scheduledStart);
    const provider = Date.parse(game.providerStart);
    const cutoff = Date.parse(game.conservativeCutoff);
    if (typeof game.gameId !== 'string' || typeof game.eventId !== 'string'
      || !/^\d+$/.test(game.gameId) || !/^[a-f0-9]{32}$/.test(game.eventId)
      || events.has(game.eventId) || games.has(game.gameId)
      || game.expectedCredits !== plan.markets.length * plan.regions.length
      || game.path !== `/v4/sports/basketball_nba/events/${game.eventId}/odds`
      || !Number.isFinite(scheduled) || !Number.isFinite(provider) || cutoff !== Math.min(scheduled, provider)) return fail('PLAN_GAME_INVALID');
    events.add(game.eventId);
    games.add(game.gameId);
  }
}

function apply(state: State, action: Exclude<Action, { type: 'init' }>) {
  if (state.stopped) return fail('STOPPED');
  if (action.type === 'stop') {
    if (typeof action.reason !== 'string' || !action.reason.trim()) return fail('STOP_REASON_INVALID');
    state.stopped = true;
    return;
  }
  const game = state.plan.games.find(item => item.eventId === action.eventId);
  if (!game) return fail('EVENT_INVALID');
  const status = state.events.get(action.eventId);
  if (action.type === 'receipt') {
    if (status !== 'claimed' || (action.actualCredits !== null && !integer(action.actualCredits))) return fail('RECEIPT_INVALID');
    if (typeof action.bodyBase64 !== 'string' || typeof action.bodySha256 !== 'string' || !/^[a-f0-9]{64}$/.test(action.bodySha256)
      || action.requestPath !== game.path || !Number.isFinite(Date.parse(action.observedAt))
      || !Number.isInteger(action.httpStatus) || action.httpStatus < 100 || action.httpStatus > 599) return fail('RECEIPT_INVALID');
    const body = Buffer.from(action.bodyBase64, 'base64');
    if (!body.length || body.length > 1_500_000 || body.toString('base64') !== action.bodyBase64
      || createHash('sha256').update(body).digest('hex') !== action.bodySha256) return fail('RECEIPT_INVALID');
    if (action.httpStatus === 200) {
      let payload: { id?: unknown; sport_key?: unknown; home_team?: unknown; away_team?: unknown; commence_time?: unknown };
      try { payload = JSON.parse(body.toString('utf8')); } catch { return fail('RECEIPT_INVALID'); }
      if (!payload || payload.id !== game.eventId || payload.sport_key !== 'basketball_nba'
        || !sameLocalSlateTeam(payload.home_team, game.home) || !sameLocalSlateTeam(payload.away_team, game.away)
        || typeof payload.commence_time !== 'string' || Date.parse(payload.commence_time) !== Date.parse(game.providerStart)) return fail('RECEIPT_IDENTITY_MISMATCH');
    }
    state.events.set(action.eventId, 'finished');
    if (action.actualCredits === null || action.httpStatus !== 200) state.stopped = true;
    else {
      state.actual += BigInt(action.actualCredits);
      state.charged += BigInt(Math.max(game.expectedCredits, action.actualCredits));
      if (action.actualCredits > game.expectedCredits
        || state.charged + pendingCredits(state) > BigInt(state.budget)) state.stopped = true;
    }
    return;
  }
  if ([...state.events.values()].includes('claimed')) return fail('RECEIPT_PENDING');
  if (!integer(action.atMs) || action.atMs >= Date.parse(game.conservativeCutoff)) return fail('CUTOFF_REACHED');
  if (action.type === 'reserve') {
    if (status) return fail('DUPLICATE_EVENT');
    if (state.charged + pendingCredits(state) + BigInt(game.expectedCredits) > BigInt(state.budget)) return fail('BUDGET_EXCEEDED');
    state.events.set(action.eventId, 'reserved');
  } else if (action.type === 'claim') {
    if (status !== 'reserved') return fail('CLAIM_INVALID');
    state.events.set(action.eventId, 'claimed');
  } else return fail('ACTION_INVALID');
}

function directory(path: string) {
  if (typeof path !== 'string' || !path.startsWith('/private/tmp/') || realpathSync(path) !== path) return fail('DIRECTORY_INVALID');
  return path;
}

function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function locked<T>(path: string, operation: (markUncertain: () => void) => T): T {
  const dir = directory(path);
  const lock = join(dir, '.nba-acquisition.lock');
  const fd = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let uncertain = true;
  try {
    fsyncSync(fd);
    syncDirectory(dir);
    uncertain = false;
    const result = operation(() => { uncertain = true; });
    uncertain = false;
    return result;
  } finally {
    closeSync(fd);
    if (!uncertain) { unlinkSync(lock); syncDirectory(dir); }
  }
}

function append(path: string, previousHash: string, action: Action, markUncertain: () => void, create = false) {
  const unsigned = { previousHash, action };
  const entry = { ...unsigned, hash: digest(JSON.stringify(unsigned)) };
  if (!create) markUncertain();
  const fd = openSync(join(path, 'nba-acquisition-ledger.jsonl'), constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | (create ? constants.O_CREAT | constants.O_EXCL : 0), 0o600);
  try {
    markUncertain();
    const bytes = Buffer.from(`${JSON.stringify(entry)}\n`);
    if (writeSync(fd, bytes) !== bytes.length) return fail('SHORT_WRITE');
    fsyncSync(fd);
  } finally { closeSync(fd); }
  syncDirectory(path);
}

function load(path: string, plan: Plan) {
  const fd = openSync(join(path, 'nba-acquisition-ledger.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW);
  let text: string;
  try {
    if (!fstatSync(fd).isFile()) return fail('CORRUPT');
    text = readFileSync(fd, 'utf8');
  } finally { closeSync(fd); }
  if (!text.endsWith('\n')) return fail('CORRUPT');
  let previousHash = '0'.repeat(64);
  let state: State | undefined;
  for (const line of text.slice(0, -1).split('\n')) {
    let entry: RecordEntry;
    try { entry = JSON.parse(line); } catch { return fail('CORRUPT'); }
    if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'action,hash,previousHash'
      || entry.previousHash !== previousHash || entry.hash !== digest(JSON.stringify({ previousHash: entry.previousHash, action: entry.action }))) return fail('CORRUPT');
    if (!state) {
      if (entry.action?.type !== 'init' || !integer(entry.action.budget)) return fail('CORRUPT');
      validatePlan(entry.action.plan);
      if (JSON.stringify(entry.action.plan) !== JSON.stringify(plan)) return fail('SCOPE_MISMATCH');
      state = { plan, budget: entry.action.budget, events: new Map(), actual: BigInt(0), charged: BigInt(0), stopped: false };
    } else {
      if (!entry.action || entry.action.type === 'init') return fail('CORRUPT');
      try { apply(state, entry.action); } catch { return fail('CORRUPT'); }
    }
    previousHash = entry.hash;
  }
  if (!state) return fail('CORRUPT');
  return { state, previousHash };
}

export function initializeLocalSlateLedger(path: string, plan: Plan, budget: number) {
  validatePlan(plan);
  if (!integer(budget)) return fail('BUDGET_INVALID');
  locked(path, markUncertain => append(path, '0'.repeat(64), { type: 'init', plan, budget }, markUncertain, true));
}

export function updateLocalSlateLedger(path: string, plan: Plan, action: Exclude<Action, { type: 'init' }>) {
  validatePlan(plan);
  return locked(path, markUncertain => {
    if (action.type === 'receipt') markUncertain();
    const { state, previousHash } = load(path, plan);
    apply(state, action);
    append(path, previousHash, action, markUncertain);
    return { actualCredits: state.actual <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(state.actual) : state.actual.toString(), stopped: state.stopped };
  });
}