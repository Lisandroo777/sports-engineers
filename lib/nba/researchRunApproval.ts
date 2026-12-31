import { createHash } from 'node:crypto';
import { hasDurableKV, kvSetNx } from '../storage/kv';

export const NBA_RESEARCH_APPROVAL_TTL_MS = 48 * 60 * 60 * 1000;

export class NBAResearchApprovalError extends Error {
  constructor(public readonly code: 'RESEARCH_PLAN_ALREADY_USED' | 'STORAGE_UNAVAILABLE') {
    super(code === 'RESEARCH_PLAN_ALREADY_USED'
      ? 'This research plan has already been used. No new acquisition was started.'
      : 'Research approval storage is temporarily unavailable. No new acquisition was started.');
    this.name = 'NBAResearchApprovalError';
  }
}

export async function claimNBAResearchRunApproval(planToken: string): Promise<void> {
  let claimed: boolean;
  try {
    if (!hasDurableKV()) throw new Error('Durable storage required.');
    const digest = createHash('sha256').update(planToken).digest('hex');
    claimed = await kvSetNx(`nba:research-run-approval:v1:${digest}`, 'claimed', NBA_RESEARCH_APPROVAL_TTL_MS);
  } catch {
    throw new NBAResearchApprovalError('STORAGE_UNAVAILABLE');
  }
  if (!claimed) throw new NBAResearchApprovalError('RESEARCH_PLAN_ALREADY_USED');
}