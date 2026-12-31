import type { NBAOperatorGrantScope } from './operatorGrant';

export function validateNBAOperatorBrokerRequest(value: unknown, now?: number): {
  scope: NBAOperatorGrantScope;
  authorizationExpiresAt?: number;
  matchup: string;
  commenceTime: string;
} | null;
