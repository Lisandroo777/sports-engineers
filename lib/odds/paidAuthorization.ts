import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, timingSafeEqual } from 'node:crypto';
import { hasValidNBAOperatorGrantSignature } from '../nba/operatorGrant';

const authority = new AsyncLocalStorage<{ active: boolean }>();

function matchesSecret(value: string | null, secret: string | undefined): boolean {
  if (!value || !secret || secret.length < 32) return false;
  const digest = (input: string) => createHash('sha256').update(input).digest();
  return timingSafeEqual(digest(value), digest(secret));
}

export function isPaidResearchRequestAuthorized(request: Request): boolean {
  if (typeof window !== 'undefined') return false;
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
  if (matchesSecret(bearer, process.env.PAID_RESEARCH_OPERATOR_SECRET)) return true;
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/api/ai/chat') return false;
  return hasValidNBAOperatorGrantSignature(request, process.env.PAID_RESEARCH_OPERATOR_SECRET);
}

export function hasPaidResearchAuthority(): boolean {
  return typeof window === 'undefined' && authority.getStore()?.active === true;
}

export function withPaidResearchAuthorization<T>(request: Request, operation: () => Promise<T>): Promise<T> {
  return runWithAuthority(isPaidResearchRequestAuthorized(request), operation);
}

/** Server-only entrypoint. Caller must verify worker credentials before invoking this wrapper. */
export function withVerifiedServerPaidResearchAuthority<T>(operation: () => Promise<T>): Promise<T> {
  if (typeof window !== 'undefined') throw new Error('Paid research authority is server-only.');
  return runWithAuthority(true, operation);
}

function runWithAuthority<T>(active: boolean, operation: () => Promise<T>): Promise<T> {
  const scope = { active };
  return authority.run(scope, () => {
    try { return operation().finally(() => { scope.active = false; }); }
    catch (error) { scope.active = false; throw error; }
  });
}