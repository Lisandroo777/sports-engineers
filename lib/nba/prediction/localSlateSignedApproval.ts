import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { createLocalSlateApprovalScope } from './localSlateApprovalScope';

type ApprovalScope = ReturnType<typeof createLocalSlateApprovalScope>;

export type LocalSlateSignedApproval = Readonly<{ token: string; scopeSha256: string; expiresAt: string }>;
type ApprovalPayload = Readonly<{ version: 1; purpose: 'local-nba-acquisition'; scopeSha256: string;
  expiresAt: string; billingAcknowledgement: string; approvedAt: number; nonce: string }>;

const prefix = 'deepside-local-nba-acquisition-approval-v1:';
const validSecret = (secret: string) => secret.length >= 32 && !/\s|\[(SENSITIVE|REDACTED)\]/i.test(secret);
const signature = (payload: string, secret: string) => createHmac('sha256', secret).update(prefix).update(payload).digest('base64url');
const same = (left: string, right: string) => {
  const first = Buffer.from(left);
  const second = Buffer.from(right);
  return first.length === second.length && timingSafeEqual(first, second);
};

export function issueLocalSlateSignedApproval(scope: ApprovalScope, secret: string, now: number): LocalSlateSignedApproval {
  if (!validSecret(secret) || !Number.isSafeInteger(now) || Date.parse(scope.expiresAt) <= now
    || !/^[a-f0-9]{64}$/.test(scope.scopeSha256)) throw new Error('LOCAL_NBA_APPROVAL_ISSUE_REJECTED');
  const payload: ApprovalPayload = { version: 1, purpose: 'local-nba-acquisition', scopeSha256: scope.scopeSha256,
    expiresAt: scope.expiresAt, billingAcknowledgement: scope.billingAcknowledgement, approvedAt: now, nonce: randomUUID() };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${encoded}.${signature(encoded, secret)}`, scopeSha256: scope.scopeSha256, expiresAt: scope.expiresAt };
}

export function verifyLocalSlateSignedApproval(approval: LocalSlateSignedApproval, scope: ApprovalScope,
  secret: string, now: number): boolean {
  const { scopeSha256, ...unsignedScope } = scope;
  if (!approval || !validSecret(secret) || !Number.isSafeInteger(now) || approval.scopeSha256 !== scope.scopeSha256
    || createHash('sha256').update(JSON.stringify(unsignedScope)).digest('hex') !== scopeSha256
    || approval.expiresAt !== scope.expiresAt || now >= Date.parse(scope.expiresAt)
    || typeof approval.token !== 'string' || approval.token.length > 4096) return false;
  try {
    const [encoded, supplied, extra] = approval.token.split('.');
    if (!encoded || !supplied || extra != null || !/^[A-Za-z0-9_-]+$/.test(encoded)
      || !/^[A-Za-z0-9_-]+$/.test(supplied) || !same(signature(encoded, secret), supplied)) return false;
    const text = Buffer.from(encoded, 'base64url').toString('utf8');
    if (Buffer.from(text).toString('base64url') !== encoded) return false;
    const payload = JSON.parse(text) as ApprovalPayload;
    return payload.version === 1 && payload.purpose === 'local-nba-acquisition'
      && payload.scopeSha256 === scope.scopeSha256 && payload.expiresAt === scope.expiresAt
      && payload.billingAcknowledgement === scope.billingAcknowledgement
      && Number.isSafeInteger(payload.approvedAt) && payload.approvedAt <= now
      && /^[0-9a-f-]{36}$/i.test(payload.nonce);
  } catch { return false; }
}