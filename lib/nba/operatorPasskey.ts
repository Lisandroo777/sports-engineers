import { createHash, randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { kvEval } from '../storage/kv';
import { readNBAOneOffTestAuthorizationUsage } from '../odds/autoRefreshLedger';
import { issueNBAOperatorGrant, issueNBASlateBatchGrant, issueNBAOneOffTestAuthorization,
  verifyNBAOneOffTestAuthorization, NBA_ONE_OFF_TEST_AUTHORIZATION_TTL_MS } from './operatorGrant';
import { validateNBAOperatorBrokerRequest } from './operatorBrokerScope.mjs';
import { activateNBAOperatorPasskeySession, readNBAOperatorSession, requireNBAOperatorOrigin } from './operatorSession';

const PREFIX = 'nba:passkey:{nba-passkey}:';
const ENROLL_COOKIE = '__Host-deepside_passkey_enrollment';
const TEST_AUTHORIZATION_COOKIE = '__Host-deepside_nba_test_authorization';
const ENROLL_TTL = 10 * 60_000;
const AUTH_TTL = 60_000;
const HEX = /^[a-f0-9]{64}$/;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const id = () => randomBytes(32).toString('hex');
const credentialKey = (origin: string) => `${PREFIX}credential:${digest(origin)}`;
const get = (key: string) => kvEval<string | null>("return redis.call('GET', KEYS[1])", [key], []);

type StoredCredential = { id: string; publicKey: string; counter: number; transports?: string[] };
type Enrollment = { origin: string; challenge: string; cookieHash: string };
type Authentication = { origin: string; challenge: string; purpose: 'login' | 'grant' | 'test-authorization';
  plan?: unknown; planTestAuthorization?: NonNullable<import('./operatorGrant').NBAOperatorGrantScope['testAuthorization']>;
  testAuthorization?: { maxCredits: number; maxRequests: number } };

function cookie(request: Request, name: string) {
  const found = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(`${name}=`));
  return found.length === 1 ? found[0].slice(name.length + 1) : null;
}

export async function readNBAOperatorPasskeyTestAuthorization(request: Request) {
  requireNBAOperatorOrigin(request);
  if (!await readNBAOperatorSession(request)) throw new Error('PASSKEY_SESSION_REQUIRED');
  const token = cookie(request, TEST_AUTHORIZATION_COOKIE);
  const authorization = verifyNBAOneOffTestAuthorization(token, process.env.PAID_RESEARCH_OPERATOR_SECRET);
  if (!authorization) return { authorization: null, usage: null };
  const usage = await readNBAOneOffTestAuthorizationUsage({ id: authorization.id,
    maxCredits: authorization.maxCredits, maxRequests: authorization.maxRequests,
    approvedBy: authorization.approvedBy, issuedAt: authorization.issuedAt, expiresAt: authorization.expiresAt });
  return { authorization: { id: authorization.id, maxCredits: authorization.maxCredits,
    maxRequests: authorization.maxRequests, expiresAt: authorization.expiresAt }, usage };
}

function parse<T>(raw: string | null): T {
  if (!raw || raw.length > 32_000) throw new Error('PASSKEY_STATE_UNAVAILABLE');
  return JSON.parse(raw) as T;
}

async function createEphemeral(key: string, value: unknown, ttl: number) {
  const created = await kvEval<number>("if redis.call('EXISTS',KEYS[1]) == 1 then return 0 end redis.call('SET',KEYS[1],ARGV[1],'PX',ARGV[2]); return 1",
    [key], [JSON.stringify(value), ttl]);
  if (created !== 1) throw new Error('PASSKEY_STATE_UNAVAILABLE');
}

function responseObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function registrationResponse(value: unknown): value is RegistrationResponseJSON {
  return responseObject(value) && typeof value.id === 'string' && typeof value.rawId === 'string'
    && value.type === 'public-key' && responseObject(value.clientExtensionResults)
    && responseObject(value.response) && typeof value.response.clientDataJSON === 'string'
    && typeof value.response.attestationObject === 'string';
}

function authenticationResponse(value: unknown): value is AuthenticationResponseJSON {
  return responseObject(value) && typeof value.id === 'string' && typeof value.rawId === 'string'
    && value.type === 'public-key' && responseObject(value.clientExtensionResults)
    && responseObject(value.response) && typeof value.response.clientDataJSON === 'string'
    && typeof value.response.authenticatorData === 'string' && typeof value.response.signature === 'string';
}

export async function beginNBAOperatorPasskeyEnrollment(request: Request) {
  const origin = requireNBAOperatorOrigin(request);
  if (await get(credentialKey(origin))) throw new Error('PASSKEY_ALREADY_ENROLLED');
  const options = await generateRegistrationOptions({
    rpName: 'DeepSide AI', rpID: new URL(origin).hostname, userName: 'nba-operator',
    userID: new TextEncoder().encode('deepside-nba-operator'), timeout: ENROLL_TTL,
    attestationType: 'none', authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  const code = id();
  const token = id();
  const enrollment: Enrollment = { origin, challenge: options.challenge, cookieHash: digest(token) };
  await createEphemeral(`${PREFIX}enroll:${digest(code)}`, enrollment, ENROLL_TTL);
  return { body: { code, options }, cookie: `${ENROLL_COOKIE}=${token}; Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Strict` };
}

export async function finishNBAOperatorPasskeyEnrollment(request: Request, code: unknown, response: unknown) {
  const origin = requireNBAOperatorOrigin(request);
  const token = cookie(request, ENROLL_COOKIE);
  if (typeof code !== 'string' || !HEX.test(code) || !token || !HEX.test(token)
    || !registrationResponse(response)) {
    throw new Error('PASSKEY_ENROLLMENT_INVALID');
  }
  const key = `${PREFIX}enroll:${digest(code)}`;
  const approval = `${PREFIX}approval:${digest(code)}`;
  const raw = await get(key);
  const enrollment = parse<Enrollment>(raw);
  if (enrollment.origin !== origin || enrollment.cookieHash !== digest(token) || await get(approval) !== origin) {
    throw new Error('PASSKEY_ENROLLMENT_NOT_APPROVED');
  }
  const verified = await verifyRegistrationResponse({ response,
    expectedChallenge: enrollment.challenge, expectedOrigin: origin, expectedRPID: new URL(origin).hostname,
    requireUserVerification: true });
  if (!verified.verified) throw new Error('PASSKEY_ENROLLMENT_INVALID');
  const credential = verified.registrationInfo.credential;
  const saved: StoredCredential = { id: credential.id, publicKey: Buffer.from(credential.publicKey).toString('base64url'),
    counter: credential.counter, ...(credential.transports ? { transports: credential.transports } : {}) };
  const result = await kvEval<number>(`if redis.call('GET',KEYS[1]) ~= ARGV[1]
    or redis.call('GET',KEYS[2]) ~= ARGV[2] or redis.call('EXISTS',KEYS[3]) == 1 then return 0 end
    redis.call('SET',KEYS[3],ARGV[3]); redis.call('DEL',KEYS[1],KEYS[2]); return 1`,
  [key, approval, credentialKey(origin)], [raw!, origin, JSON.stringify(saved)]);
  if (result !== 1) throw new Error('PASSKEY_ENROLLMENT_INVALID');
  return { cookie: `${ENROLL_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` };
}

export async function beginNBAOperatorPasskeyAuthentication(request: Request, plan: unknown) {
  const origin = requireNBAOperatorOrigin(request);
  const purpose = plan === null ? 'login' : 'grant';
  if (purpose === 'grant' && !await readNBAOperatorSession(request)) throw new Error('PASSKEY_SESSION_REQUIRED');
  const testAuthorizationToken = cookie(request, TEST_AUTHORIZATION_COOKIE);
  const planWithAuthorization = plan && typeof plan === 'object' && !Array.isArray(plan)
    && (plan as Record<string, unknown>).authorizationWorkflow === 'v1-hosted-test'
    ? { ...(plan as Record<string, unknown>), testAuthorizationToken } : plan;
  const validPlan = purpose === 'grant' ? validateNBAOperatorBrokerRequest(planWithAuthorization) : undefined;
  if (purpose === 'grant' && !validPlan) throw new Error('PASSKEY_PLAN_INVALID');
  const credential = parse<StoredCredential>(await get(credentialKey(origin)));
  if (typeof credential.id !== 'string' || !Number.isSafeInteger(credential.counter)) throw new Error('PASSKEY_CREDENTIAL_INVALID');
  const options = await generateAuthenticationOptions({ rpID: new URL(origin).hostname, timeout: AUTH_TTL,
    userVerification: 'required', allowCredentials: [{ id: credential.id, transports: credential.transports }] });
  const requestId = id();
  const planForStorage = planWithAuthorization && typeof planWithAuthorization === 'object'
    && !Array.isArray(planWithAuthorization)
    ? Object.fromEntries(Object.entries(planWithAuthorization).filter(([key]) => key !== 'testAuthorizationToken'))
    : planWithAuthorization;
  const authentication: Authentication = { origin, challenge: options.challenge, purpose,
    ...(validPlan ? { plan: planForStorage,
      ...(validPlan.scope.testAuthorization ? { planTestAuthorization: validPlan.scope.testAuthorization } : {}) } : {}) };
  await createEphemeral(`${PREFIX}auth:${requestId}`, authentication, AUTH_TTL);
  const scope = validPlan?.scope;
  const games = scope?.games ?? (scope && 'gameId' in scope
    ? [{ gameId: scope.gameId, eventId: scope.eventId, refreshMarkets: scope.refreshMarkets }] : []);
  const testAuthorizationUsage = scope?.testAuthorization
    ? await readNBAOneOffTestAuthorizationUsage(scope.testAuthorization) : undefined;
  if (scope?.testAuthorization && testAuthorizationUsage
    && (testAuthorizationUsage.uncertain || testAuthorizationUsage.pendingCredits > 0
      || testAuthorizationUsage.pendingRequests > 0
      || scope.maxCredits > testAuthorizationUsage.remainingCredits
      || scope.maxRequests > testAuthorizationUsage.remainingRequests)) {
    throw new Error('TEST_AUTHORIZATION_BUDGET_EXHAUSTED');
  }
  return { requestId, options, ...(validPlan && scope ? { summary: { date: scope.date, matchup: validPlan.matchup,
    commenceTime: validPlan.commenceTime, markets: validPlan.scope.markets, maxCredits: validPlan.scope.maxCredits,
    maxRequests: validPlan.scope.maxRequests, regions: scope.regions, planToken: scope.planToken, games,
    ...('testAuthorization' in scope && scope.testAuthorization ? { testAuthorization: { id: scope.testAuthorization.id,
      maxCredits: scope.testAuthorization.maxCredits, maxRequests: scope.testAuthorization.maxRequests,
      expiresAt: scope.testAuthorization.expiresAt }, testAuthorizationUsage } : {}) } } : {}) };
}

export async function beginNBAOperatorPasskeyTestAuthorization(request: Request, input: unknown) {
  const origin = requireNBAOperatorOrigin(request);
  if (!await readNBAOperatorSession(request) || !responseObject(input)) throw new Error('PASSKEY_SESSION_REQUIRED');
  const { maxCredits, maxRequests } = input;
  const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!secret || typeof maxCredits !== 'number' || !Number.isSafeInteger(maxCredits) || maxCredits < 1 || maxCredits > 1000
    || typeof maxRequests !== 'number' || !Number.isSafeInteger(maxRequests) || maxRequests < 1 || maxRequests > maxCredits) {
    throw new Error('TEST_AUTHORIZATION_SCOPE_INVALID');
  }
  const credential = parse<StoredCredential>(await get(credentialKey(origin)));
  if (typeof credential.id !== 'string' || !Number.isSafeInteger(credential.counter)) throw new Error('PASSKEY_CREDENTIAL_INVALID');
  const options = await generateAuthenticationOptions({ rpID: new URL(origin).hostname, timeout: AUTH_TTL,
    userVerification: 'required', allowCredentials: [{ id: credential.id, transports: credential.transports }] });
  const requestId = id();
  await createEphemeral(`${PREFIX}auth:${requestId}`, { origin, challenge: options.challenge,
    purpose: 'test-authorization', testAuthorization: { maxCredits, maxRequests } } satisfies Authentication, AUTH_TTL);
  return { requestId, options, summary: { maxCredits, maxRequests, cumulative: true,
    recoveryReusesIdentity: true, newApprovalRequiredToCreateAnother: true } };
}

export async function finishNBAOperatorPasskeyAuthentication(request: Request, requestId: unknown, response: unknown) {
  const origin = requireNBAOperatorOrigin(request);
  if (typeof requestId !== 'string' || !HEX.test(requestId) || !authenticationResponse(response)) {
    throw new Error('PASSKEY_ASSERTION_INVALID');
  }
  const key = `${PREFIX}auth:${requestId}`;
  const raw = await get(key);
  const authentication = parse<Authentication>(raw);
  if (authentication.origin !== origin || !['login', 'grant', 'test-authorization'].includes(authentication.purpose)
    || authentication.purpose === 'grant' && !await readNBAOperatorSession(request)) throw new Error('PASSKEY_ASSERTION_INVALID');
  if (authentication.purpose === 'test-authorization' && !await readNBAOperatorSession(request)) throw new Error('PASSKEY_ASSERTION_INVALID');
  const credentialRaw = await get(credentialKey(origin));
  const credential = parse<StoredCredential>(credentialRaw);
  const verified = await verifyAuthenticationResponse({ response,
    expectedChallenge: authentication.challenge, expectedOrigin: origin, expectedRPID: new URL(origin).hostname,
    requireUserVerification: true, credential: { id: credential.id, publicKey: Buffer.from(credential.publicKey, 'base64url'),
      counter: credential.counter, transports: credential.transports } });
  if (!verified.verified) throw new Error('PASSKEY_ASSERTION_INVALID');
  const next = { ...credential, counter: verified.authenticationInfo.newCounter };
  const consumed = await kvEval<number>(`if redis.call('GET',KEYS[1]) ~= ARGV[1] or redis.call('GET',KEYS[2]) ~= ARGV[2]
    then return 0 end redis.call('DEL',KEYS[1]); redis.call('SET',KEYS[2],ARGV[3]); return 1`,
  [key, credentialKey(origin)], [raw!, credentialRaw!, JSON.stringify(next)]);
  if (consumed !== 1) throw new Error('PASSKEY_ASSERTION_INVALID');
  if (authentication.purpose === 'login') return { login: await activateNBAOperatorPasskeySession(request) };
  if (authentication.purpose === 'test-authorization') {
    const limits = authentication.testAuthorization;
    if (!limits || !Number.isSafeInteger(limits.maxCredits) || !Number.isSafeInteger(limits.maxRequests)) {
      throw new Error('PASSKEY_ASSERTION_INVALID');
    }
    const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
    if (!secret) throw new Error('PASSKEY_AUTHORITY_UNAVAILABLE');
    const testAuthorizationToken = issueNBAOneOffTestAuthorization({ ...limits,
      approvedBy: digest(`deepside-nba-passkey-approval-v1:${credential.id}`) }, secret);
    const authorization = verifyNBAOneOffTestAuthorization(testAuthorizationToken, secret);
    if (!authorization) throw new Error('PASSKEY_AUTHORITY_UNAVAILABLE');
    return { authorization: { id: authorization.id, maxCredits: authorization.maxCredits,
      maxRequests: authorization.maxRequests, expiresAt: authorization.expiresAt },
    testAuthorizationCookie: `${TEST_AUTHORIZATION_COOKIE}=${testAuthorizationToken}; Path=/; Max-Age=${Math.floor(NBA_ONE_OFF_TEST_AUTHORIZATION_TTL_MS / 1000)}; HttpOnly; Secure; SameSite=Strict` };
  }
  const storedPlan = authentication.plan;
  const planInput = storedPlan && typeof storedPlan === 'object' && !Array.isArray(storedPlan)
    && (storedPlan as Record<string, unknown>).authorizationWorkflow === 'v1-hosted-test'
    ? { ...(storedPlan as Record<string, unknown>), testAuthorizationToken: cookie(request, TEST_AUTHORIZATION_COOKIE) }
    : storedPlan;
  const plan = validateNBAOperatorBrokerRequest(planInput);
  if (!plan) throw new Error('PASSKEY_PLAN_INVALID');
  if (plan.scope.testAuthorization && JSON.stringify(plan.scope.testAuthorization)
    !== JSON.stringify(authentication.planTestAuthorization)) {
    throw new Error('PASSKEY_TEST_AUTHORIZATION_CHANGED');
  }
  const secret = process.env.PAID_RESEARCH_OPERATOR_SECRET;
  if (!secret) throw new Error('PASSKEY_AUTHORITY_UNAVAILABLE');
  const grant = plan.authorizationExpiresAt === undefined
    ? issueNBAOperatorGrant(plan.scope, secret)
    : issueNBASlateBatchGrant(plan.scope, plan.authorizationExpiresAt, secret);
  return { grant };
}
