import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { getOddsRefreshLimits } from '../../odds/autoRefreshLedger';
import { NBA_SUPPORTED_PLAYER_PROP_MARKETS } from '../fullSlateScope';
import { createLocalSlateApprovalScope } from './localSlateApprovalScope';
import type { prepareLocalSlateAcquisitionPlan } from './localSlateAcquisitionPlan';
import { issueLocalSlateSignedApproval, type LocalSlateSignedApproval } from './localSlateSignedApproval';

export const RECURRING_NBA_APPROVAL_PHRASE = 'I_APPROVE_RECURRING_NBA_SPEND';
const PREFIX = 'deepside-local-nba-recurring-authorization-v1:';
const EXPECTED_MARKETS = [...NBA_SUPPORTED_PLAYER_PROP_MARKETS];
const EXPECTED_REGIONS = ['us', 'us2'];

export type RecurringNBAAuthorizationPayload = Readonly<{
  version: 1;
  policyId: string;
  sport: 'nba';
  enabled: true;
  timezone: 'America/New_York';
  markets: readonly string[];
  regions: readonly string[];
  oddsFormat: 'american';
  perSlateCreditLimit: number;
  dailyCreditLimit: number;
  monthlyCreditLimit: number;
  minimumProviderRemaining: number;
  maximumSlatesPerDate: 1;
  retries: 0;
  validFrom: string;
  expiresAt: string;
  issuedAt: number;
  nonce: string;
}>;

export type SignedRecurringNBAAuthorization = Readonly<{
  payload: RecurringNBAAuthorizationPayload;
  payloadSha256: string;
  signature: string;
}>;

const secretValid = (secret: string) => secret.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(secret);
const sign = (hash: string, secret: string) => createHmac('sha256', secret).update(PREFIX).update(hash).digest('base64url');
const constantTimeEqual = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const utcDate = (time: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric',
  month: '2-digit', day: '2-digit' }).format(new Date(time));

export function signRecurringNBAAuthorization(input: {
  policyId: string;
  perSlateCreditLimit: number;
  dailyCreditLimit: number;
  monthlyCreditLimit: number;
  minimumProviderRemaining: number;
  validFrom: string;
  expiresAt: string;
  approvalPhrase: string;
}, secret: string, now: number): SignedRecurringNBAAuthorization {
  const limits = getOddsRefreshLimits('nba');
  const validFrom = Date.parse(input.validFrom);
  const expiresAt = Date.parse(input.expiresAt);
  if (!secretValid(secret) || !Number.isSafeInteger(now) || input.approvalPhrase !== RECURRING_NBA_APPROVAL_PHRASE
    || !/^[a-zA-Z0-9_-]{1,80}$/.test(input.policyId) || !Number.isSafeInteger(validFrom) || !Number.isSafeInteger(expiresAt)
    || validFrom > now || expiresAt <= now || expiresAt - now > 366 * 24 * 60 * 60_000
    || !Number.isSafeInteger(input.perSlateCreditLimit) || input.perSlateCreditLimit < 6
    || input.perSlateCreditLimit > limits.dailyCredits || !Number.isSafeInteger(input.dailyCreditLimit)
    || input.dailyCreditLimit < input.perSlateCreditLimit || input.dailyCreditLimit > limits.dailyCredits
    || !Number.isSafeInteger(input.monthlyCreditLimit) || input.monthlyCreditLimit < input.dailyCreditLimit
    || input.monthlyCreditLimit > limits.monthlyCredits || !Number.isSafeInteger(input.minimumProviderRemaining)
    || input.minimumProviderRemaining < limits.minProviderRemaining) {
    throw new Error('NBA_RECURRING_AUTHORIZATION_POLICY_INVALID');
  }
  const payload: RecurringNBAAuthorizationPayload = { version: 1, policyId: input.policyId, sport: 'nba', enabled: true,
    timezone: 'America/New_York', markets: EXPECTED_MARKETS, regions: EXPECTED_REGIONS, oddsFormat: 'american',
    perSlateCreditLimit: input.perSlateCreditLimit, dailyCreditLimit: input.dailyCreditLimit,
    monthlyCreditLimit: input.monthlyCreditLimit, minimumProviderRemaining: input.minimumProviderRemaining,
    maximumSlatesPerDate: 1, retries: 0, validFrom: new Date(validFrom).toISOString(), expiresAt: new Date(expiresAt).toISOString(),
    issuedAt: now, nonce: randomUUID() };
  const payloadSha256 = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return { payload, payloadSha256, signature: sign(payloadSha256, secret) };
}

export function verifyRecurringNBAAuthorization(policy: SignedRecurringNBAAuthorization, secret: string, now: number): boolean {
  if (!policy || !secretValid(secret) || !Number.isSafeInteger(now) || policy.payload?.version !== 1
    || policy.payload.sport !== 'nba' || policy.payload.enabled !== true || policy.payload.timezone !== 'America/New_York'
    || policy.payload.maximumSlatesPerDate !== 1 || policy.payload.retries !== 0
    || JSON.stringify(policy.payload.markets) !== JSON.stringify(EXPECTED_MARKETS)
    || JSON.stringify(policy.payload.regions) !== JSON.stringify(EXPECTED_REGIONS)
    || !/^[a-f0-9]{64}$/.test(policy.payloadSha256) || !/^[A-Za-z0-9_-]{43}$/.test(policy.signature)
    || !/^[a-zA-Z0-9_-]{1,80}$/.test(policy.payload.policyId)
    || !Number.isFinite(Date.parse(policy.payload.validFrom)) || !Number.isFinite(Date.parse(policy.payload.expiresAt))
    || now < Date.parse(policy.payload.validFrom) || now >= Date.parse(policy.payload.expiresAt)) return false;
  const actualHash = createHash('sha256').update(JSON.stringify(policy.payload)).digest('hex');
  return actualHash === policy.payloadSha256 && constantTimeEqual(sign(actualHash, secret), policy.signature);
}

export function authorizeRecurringNBAPlan(policy: SignedRecurringNBAAuthorization,
  plan: ReturnType<typeof prepareLocalSlateAcquisitionPlan>, secret: string, now: number): Readonly<{
    signedApproval: LocalSlateSignedApproval;
    policyId: string;
    dailyCreditLimit: number;
    monthlyCreditLimit: number;
    minimumProviderRemaining: number;
  }> {
  if (!verifyRecurringNBAAuthorization(policy, secret, now)) throw new Error('NBA_RECURRING_AUTHORIZATION_INVALID');
  const runtimeLimits = getOddsRefreshLimits('nba');
  if (policy.payload.perSlateCreditLimit > runtimeLimits.dailyCredits
    || policy.payload.dailyCreditLimit > runtimeLimits.dailyCredits
    || policy.payload.monthlyCreditLimit > runtimeLimits.monthlyCredits
    || policy.payload.minimumProviderRemaining < runtimeLimits.minProviderRemaining) {
    throw new Error('NBA_RECURRING_RUNTIME_LIMIT_MISMATCH');
  }
  const { planSha256, ...unsigned } = plan ?? {};
  if (!/^[a-f0-9]{64}$/.test(planSha256 ?? '') || createHash('sha256').update(JSON.stringify(unsigned)).digest('hex') !== planSha256
    || plan.version !== 1 || plan.mode !== 'OFFLINE_PROPOSAL_NO_DISPATCH' || plan.paidAuthorization !== 'NOT_GRANTED'
    || plan.retries !== 0 || !Array.isArray(plan.games) || plan.games.length < 1
    || JSON.stringify(plan.markets) !== JSON.stringify(policy.payload.markets)
    || JSON.stringify(plan.regions) !== JSON.stringify(policy.payload.regions) || plan.oddsFormat !== policy.payload.oddsFormat
    || plan.expectedCredits !== plan.games.length * plan.markets.length * plan.regions.length
    || plan.expectedCredits > policy.payload.perSlateCreditLimit
    || plan.maximumRequests !== plan.games.length || utcDate(now) !== plan.slateDate
    || Date.parse(policy.payload.validFrom) > now || Date.parse(plan.approvalScope?.expiresAt) <= now) {
    throw new Error('NBA_RECURRING_PLAN_OUT_OF_SCOPE');
  }
  const scope = createLocalSlateApprovalScope({ slateDate: plan.slateDate, games: plan.games, markets: plan.markets,
    regions: plan.regions, oddsFormat: plan.oddsFormat, nowMs: Date.parse(plan.evaluatedAt) });
  if (JSON.stringify(scope) !== JSON.stringify(plan.approvalScope)) throw new Error('NBA_RECURRING_SCOPE_MISMATCH');
  return { signedApproval: issueLocalSlateSignedApproval(scope, secret, now), policyId: policy.payload.policyId,
    dailyCreditLimit: policy.payload.dailyCreditLimit, monthlyCreditLimit: policy.payload.monthlyCreditLimit,
    minimumProviderRemaining: policy.payload.minimumProviderRemaining };
}