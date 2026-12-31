export function sameLocalSlateTeam(first: unknown, second: unknown): boolean {
  if (typeof first !== 'string' || typeof second !== 'string' || !first || !second) return false;
  const normalize = (name: string) => name === 'LA Clippers' ? 'Los Angeles Clippers' : name;
  return normalize(first) === normalize(second);
}