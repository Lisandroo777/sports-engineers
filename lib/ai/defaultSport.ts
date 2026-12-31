export function resolveAIOpeningSport(sport: string | null): 'NBA' | 'MLB' | 'NFL' {
  const normalized = sport?.toLowerCase();
  return normalized === 'mlb' ? 'MLB' : normalized === 'nfl' ? 'NFL' : 'NBA';
}