export function selectUpcomingNBAEvents(events, slateDate, now) {
  if (!Array.isArray(events) || !/^\d{4}-\d{2}-\d{2}$/.test(slateDate) || !Number.isFinite(now)) {
    throw new Error('NBA_DISCOVERY_SCOPE_INVALID');
  }
  const eligible = [], excluded = [];
  const easternDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York',
    year: 'numeric', month: '2-digit', day: '2-digit' });
  for (const event of events) {
    const startsAt = typeof event?.date === 'string' ? Date.parse(event.date) : NaN;
    if (!Number.isFinite(startsAt)) {
      excluded.push({ gameId: String(event?.id), reason: 'INVALID_START_TIME' });
      continue;
    }
    if (easternDate.format(new Date(startsAt)) !== slateDate) continue;
    const status = event.status?.type;
    const reason = startsAt <= now ? 'STARTED_OR_CUTOFF_REACHED'
      : status?.name !== 'STATUS_SCHEDULED' || status.state !== 'pre' || status.completed !== false ? 'NOT_SCHEDULED' : null;
    if (reason) excluded.push({ gameId: String(event.id), reason });
    else eligible.push(event);
  }
  return { eligible, excluded };
}

export function assessDiscoveryScope(plan, remainingCredits, limits) {
  const remaining = typeof remainingCredits === 'string' && /^\d+$/.test(remainingCredits)
    ? Number(remainingCredits) : null;
  const validRemaining = Number.isSafeInteger(remaining) && remaining >= 0 ? remaining : null;
  const blockers = ['PREPARED_PLAYER_HISTORY_NOT_CHECKED', 'OFFICIAL_INJURY_IDENTITY_NOT_CHECKED',
    'SHARED_BUDGET_AND_UNCERTAIN_CHARGES_NOT_CHECKED'];
  if (validRemaining === null) blockers.push('PROVIDER_BALANCE_UNKNOWN');
  else if (validRemaining - plan.expectedCredits < limits.minProviderRemaining) blockers.push('PROVIDER_BALANCE_BELOW_RESERVE');
  if (plan.expectedCredits > limits.dailyCredits) blockers.push('SCOPE_EXCEEDS_CONFIGURED_DAILY_CAP');
  if (plan.games.some(game => game.expectedCredits > limits.perSearchCredits)) blockers.push('EVENT_EXCEEDS_CONFIGURED_PER_SEARCH_CAP');
  if (plan.expectedCredits > limits.monthlyCredits) blockers.push('SCOPE_EXCEEDS_CONFIGURED_MONTHLY_CAP');
  return { readyForFreshAcquisition: false, blockers, observedProviderRemaining: validRemaining,
    minimumProviderRemaining: limits.minProviderRemaining,
    observedHeadroomAfterExpectedCredits: validRemaining === null ? null : validRemaining - plan.expectedCredits - limits.minProviderRemaining,
    configuredCaps: { perSearchCredits: limits.perSearchCredits, dailyCredits: limits.dailyCredits, monthlyCredits: limits.monthlyCredits },
    limitations: ['Provider balance is an observation, not a reservation.',
      'Expected credits are not a provider-enforced spending cap.',
      'Daily and monthly spend, pending reservations, uncertain charges and balance freshness must be checked at dispatch.'] };
}

export function assessEligibleScope(plan, remainingCredits, limits, checks) {
  const discovery = assessDiscoveryScope(plan, remainingCredits, limits);
  const blockers = discovery.blockers.filter(blocker => !['PREPARED_PLAYER_HISTORY_NOT_CHECKED',
    'OFFICIAL_INJURY_IDENTITY_NOT_CHECKED', 'SHARED_BUDGET_AND_UNCERTAIN_CHARGES_NOT_CHECKED'].includes(blocker));
  const now = checks.now;
  if (!checks.publicEvidenceVerified) blockers.push('PUBLIC_EVIDENCE_INCOMPLETE_OR_EXPIRED');
  if (!Number.isFinite(now) || !Number.isFinite(Date.parse(checks.discoveryObservedAt ?? ''))
    || now < Date.parse(checks.discoveryObservedAt) || now - Date.parse(checks.discoveryObservedAt) >= 300000) blockers.push('DISCOVERY_STALE');
  if (!Number.isFinite(Date.parse(checks.scoreboardObservedAt ?? '')) || now < Date.parse(checks.scoreboardObservedAt)
    || now - Date.parse(checks.scoreboardObservedAt) >= 300000) blockers.push('SCOREBOARD_STALE');
  if (!checks.operatorSigningAvailable) blockers.push('OPERATOR_SIGNING_UNAVAILABLE');
  if (!Number.isFinite(Date.parse(plan.approvalScope?.expiresAt ?? '')) || now >= Date.parse(plan.approvalScope.expiresAt)) blockers.push('SCOPE_EXPIRED');
  const budget = checks.allowance;
  if (!budget || !budget.balanceCurrent) blockers.push('SHARED_BALANCE_STALE_OR_UNAVAILABLE');
  if (budget && (budget.dailyAvailable < plan.expectedCredits || budget.monthlyAvailable < plan.expectedCredits
    || budget.providerAvailable == null || budget.providerAvailable < plan.expectedCredits
    || !budget.monthlyInitialized && budget.monthlyPendingCredits > 0)) blockers.push('SHARED_BUDGET_INSUFFICIENT');
  if (!checks.sharedClaims || !checks.localClaims) blockers.push('DUPLICATE_CLAIMS_UNAVAILABLE');
  if (checks.sharedClaims?.monthlyUnknownCredits > 0) blockers.push('UNCERTAIN_CHARGES_REQUIRE_REVIEW');
  if (checks.sharedClaims?.scopeClaimed || checks.sharedClaims?.claimedEventIds.length
    || checks.localClaims?.scopeClaimed || checks.localClaims?.claimedEventIds.length) blockers.push('DUPLICATE_SCOPE_OR_EVENT');
  return { ...discovery, readyForFreshAcquisition: blockers.length === 0, blockers,
    sharedBudget: budget ?? null, sharedClaims: checks.sharedClaims ?? null, localClaims: checks.localClaims ?? null,
    publicEvidenceVerified: checks.publicEvidenceVerified === true,
    limitations: [...discovery.limitations, 'An explicit signed approval is still required; readiness does not reserve credits.',
      'Checks are snapshots and must be repeated at dispatch.'] };
}