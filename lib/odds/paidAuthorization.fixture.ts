import { withVerifiedServerPaidResearchAuthority } from './paidAuthorization';

export function authorizeFixtureOddsClient(client: typeof import('./client')) {
  return {
    ...client,
    withOneRunPaidRefresh: <Result>(...args: Parameters<typeof client.withOneRunPaidRefresh<Result>>) =>
      withVerifiedServerPaidResearchAuthority(() => client.withOneRunPaidRefresh(...args)),
    withAutomaticOddsRefresh: <Result>(...args: Parameters<typeof client.withAutomaticOddsRefresh<Result>>) =>
      withVerifiedServerPaidResearchAuthority(() => client.withAutomaticOddsRefresh(...args)),
    getAuthorizedNBAActivationOdds: (...args: Parameters<typeof client.getAuthorizedNBAActivationOdds>) =>
      withVerifiedServerPaidResearchAuthority(() => client.getAuthorizedNBAActivationOdds(...args)),
  };
}