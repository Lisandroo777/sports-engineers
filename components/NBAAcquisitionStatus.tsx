export function NBAAcquisitionStatus({ games, preflight }: {
  games?: Array<{ state: string }>;
  preflight?: { games: Array<{ status: string }> };
}) {
  const states = games?.length ? games.map(game => game.state) : preflight?.games.map(game => game.status) ?? [];
  const blockers = [
    ['AUTHORIZATION_REQUIRED', 'Paid refresh authorization required'],
    ['BUDGET_BLOCKED', 'Acquisition budget insufficient'],
    ['PROVIDER_ERROR', 'Sportsbook provider failed'],
    ['NO_MARKETS', 'No supported sportsbook markets returned'],
    ['NOT_FETCHED', 'No current cached quotes; refresh not performed'],
    ['EVENT_IDENTITY_INVALID', 'Sportsbook event identity could not be verified'],
  ];
  const visible = blockers.flatMap(([state, label]) => {
    const count = states.filter(value => value === state).length;
    return count ? [`${label}: ${count} game${count === 1 ? '' : 's'}`] : [];
  });
  if (!visible.length) return null;
  return <section aria-label="NBA acquisition status" className="min-w-0 border-l-2 border-amber-300 px-3 py-1 text-xs text-amber-100">
    {visible.map(label => <p role="status" key={label}>{label}</p>)}
  </section>;
}