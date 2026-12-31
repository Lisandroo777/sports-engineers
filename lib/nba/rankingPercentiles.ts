export function percentileFactorScores(values: readonly (readonly (number | null)[])[], missingFirst = false): number[] {
  const scores = values.map(() => 0);
  const factors = values[0]?.length ?? 0;
  for (let factor = 0; factor < factors; factor++) {
    const ordered = values.map((entry, index) => ({ index, value: entry[factor] }))
      .filter((entry): entry is { index: number; value: number } =>
        typeof entry.value === 'number' && Number.isFinite(entry.value))
      .sort((a, b) => a.value - b.value);
    for (let first = 0; first < ordered.length;) {
      let end = first + 1;
      while (end < ordered.length && ordered[end].value === ordered[first].value) end++;
      const percentile = (first + end + (missingFirst ? 2 * (values.length - ordered.length) : 0)) / (2 * values.length);
      for (let index = first; index < end; index++) scores[ordered[index].index] += percentile;
      first = end;
    }
  }
  return scores;
}
