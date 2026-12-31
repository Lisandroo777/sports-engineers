import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { register } from 'node:module';
import { isAbsolute, resolve } from 'node:path';

register('./deepside2-ts-loader.mjs', import.meta.url);
let stage = 'INPUT';

function argument(name) {
  const entries = process.argv.slice(2).filter(value => value.startsWith(`--${name}=`));
  if (entries.length !== 1) throw new Error('COORDINATOR_ARGUMENT_INVALID');
  return entries[0].slice(name.length + 3);
}

function optionalArgument(name) {
  const entries = process.argv.slice(2).filter(value => value.startsWith(`--${name}=`));
  if (entries.length > 1) throw new Error('COORDINATOR_ARGUMENT_INVALID');
  return entries[0]?.slice(name.length + 3);
}

function readGrant(path) {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error('COORDINATOR_GRANT_INVALID');
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid()
    || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.size > 16384
    || realpathSync(path) !== path) throw new Error('COORDINATOR_GRANT_INVALID');
  const token = readFileSync(path, 'utf8').trim();
  if (!token || /\s/.test(token)) throw new Error('COORDINATOR_GRANT_INVALID');
  return token;
}

async function main() {
  const action = argument('action');
  const executionId = argument('execution-id');
  const date = argument('date');
  const gameId = argument('game-id');
  const eventId = argument('event-id');
  const requestedMarkets = optionalArgument('markets');
  const expectedArguments = (action === 'prepare' || action === 'verify' ? 5 : action === 'execute' ? 6 : 0)
    + (requestedMarkets === undefined ? 0 : 1);
  if (process.argv.length !== expectedArguments + 2
    || action === 'verify' && requestedMarkets !== undefined
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(executionId)
    || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,20}$/.test(gameId)
    || !/^[a-f0-9]{32}$/.test(eventId)) throw new Error('COORDINATOR_ARGUMENT_INVALID');
  if (process.env.VERCEL || process.env.VERCEL_ENV !== 'preview'
    || process.env.DEEPSIDE_LOCAL_NBA_WORKER !== 'true'
    || process.env.DEEPSIDE2_ACQUISITION_LEDGER !== 'isolated-v1') {
    throw new Error('COORDINATOR_RUNTIME_INVALID');
  }
  stage = 'IMPORT';
  const [{ observeIsolatedProviderBalance }, ledger, gate, scope, coordinator] = await Promise.all([
    import('../lib/nba/prediction/isolatedAcquisitionLedger.ts'),
    import('../lib/odds/autoRefreshLedger.ts'),
    import('../lib/nba/prediction/v1AcquisitionConsistencyGate.ts'),
    import('../lib/nba/coordinatorAcquisitionScope.ts'),
    import('../lib/nba/prediction/v1FullSlateExecutionCoordinator.ts'),
  ]);
  stage = 'SCOPE';
  const { markets, maxCredits } = scope.resolveNBASingleGameAcquisitionMarkets(requestedMarkets);
  stage = 'BALANCE';
  const observation = await observeIsolatedProviderBalance();
  stage = 'LEDGER_OBSERVATION';
  await ledger.recordProviderRemaining(String(observation.balance));
  process.env.DEEPSIDE2_COORDINATOR_EVENT_ID = eventId;
  stage = 'CONSISTENCY';
  await gate.activateIsolatedV1Coordinator(eventId);
  if (action === 'verify') {
    gate.assertV1AcquisitionConsistencyProven();
    console.log(JSON.stringify({ status: 'COORDINATOR_VERIFIED', date, gameId, eventId,
      providerRemaining: observation.balance, paidRequests: 0 }));
    return;
  }
  const input = {
    date, query: 'Best NBA plays today', markets,
    selectedGameIds: [gameId],
    requiredComplete: { events: [{ gameId, eventId }], maxCredits, maxRequests: 1,
      eligibilityScope: 'selected-single-game' },
  };
  if (action === 'prepare') {
    stage = 'PUBLIC_EVIDENCE';
    console.error(JSON.stringify({ diagnostic: 'COORDINATOR_STAGE', stage }));
    const { prepareNBAStrictPublicEvidence } = await import('../lib/finder/nbaPreparedPublicEvidence.ts');
    const gameLineGameIds = markets.some(market => ['h2h', 'spreads', 'totals', 'team_totals'].includes(market)) ? [gameId] : [];
    const evidence = await prepareNBAStrictPublicEvidence(date, {}, [gameId], true, gameLineGameIds, [gameId]);
    stage = 'PREPARATION';
    console.error(JSON.stringify({ diagnostic: 'COORDINATOR_STAGE', stage }));
    const result = await coordinator.recoverV1FullSlatePreparation(executionId, input, { gameId, evidence });
    if (result.executionId !== executionId || result.paidRequests !== 0 || result.failures.length
      || result.estimatedCredits !== maxCredits || result.estimatedRequests !== 1 || result.games.length !== 1
      || result.games[0]?.gameId !== gameId || result.games[0]?.eventId !== eventId
      || JSON.stringify([...result.games[0].refreshMarkets].sort()) !== JSON.stringify([...markets].sort())
      || result.games[0]?.previouslyPurchasedRefreshes.length !== 0
      || !Number.isSafeInteger(result.expiresAt) || result.expiresAt <= Date.now()) {
      const failure = result.failures[0]?.error;
      const code = typeof failure === 'string' && /^[A-Z0-9_:]{1,100}$/.test(failure)
        ? failure : 'COORDINATOR_PREPARATION_INCOMPLETE';
      console.error(JSON.stringify({ status: 'STOPPED', code, stage, noRetry: true, paidRequests: 0 }));
      process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify({ status: 'PREPARED', executionId, date, gameId, eventId,
      markets, estimatedCredits: result.estimatedCredits, estimatedRequests: result.estimatedRequests,
      expiresAt: result.expiresAt, paidRequests: 0 }));
    return;
  }
  const token = readGrant(argument('grant-file'));
  stage = 'PREPARATION_READ';
  const prepared = await coordinator.readV1FullSlatePreparationResult(executionId, input);
  if (prepared.estimatedCredits !== maxCredits || prepared.estimatedRequests !== 1 || prepared.games.length !== 1
    || prepared.games[0].gameId !== gameId || prepared.games[0].eventId !== eventId
    || JSON.stringify([...prepared.games[0].refreshMarkets].sort()) !== JSON.stringify([...markets].sort())
    || prepared.games[0].previouslyPurchasedRefreshes.length !== 0) throw new Error('COORDINATOR_SCOPE_INVALID');
  stage = 'ACQUISITION';
  const result = await coordinator.executeV1FullSlateSearch({
    executionId, grantToken: token, date, query: input.query, markets: input.markets,
    selectedGameIds: input.selectedGameIds, gameId, phase: 'ACQUIRE',
  });
  if (result.failures.length || result.games.length !== 1 || result.games[0]?.gameId !== gameId
    || result.games[0]?.state !== 'RESEARCH_READY' || result.games[0]?.error) {
    const outcome = result.games[0];
    const code = typeof outcome?.error === 'string' && /^[A-Z0-9_:]{1,100}$/.test(outcome.error)
      ? outcome.error : 'COORDINATOR_ACQUISITION_NOT_SETTLED';
    const state = typeof outcome?.state === 'string' && /^[A-Z_]{1,40}$/.test(outcome.state)
      ? outcome.state : null;
    console.error(JSON.stringify({ status: 'STOPPED', code, state, stage, noRetry: true }));
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify({ status: 'ACQUISITION_SETTLED', executionId, gameId, noRetry: true }));
}

main().catch(error => {
  const code = error instanceof Error && /^[A-Z0-9_:]{1,100}$/.test(error.message)
    ? error.message : 'COORDINATOR_FAILED';
  const diagnostic = error && typeof error === 'object' && 'code' in error
    && typeof error.code === 'string' && /^ERR_[A-Z_]{1,60}$/.test(error.code) ? error.code : null;
  const name = error instanceof Error && ['Error', 'TypeError', 'TimeoutError', 'AbortError',
    'NBADataUnavailableError'].includes(error.name) ? error.name : 'OTHER';
  console.error(JSON.stringify({ status: 'STOPPED', code, diagnostic, stage, name, noRetry: true }));
  process.exitCode = 1;
});
