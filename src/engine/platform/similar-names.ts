// The names closest to a mistyped one: for an unknown command's tip and an unknown area's refusal.

/**
 * The fewest typing mistakes that turn `a` into `b`: a letter added, dropped or changed, or two
 * neighbouring letters swapped, each counting one.
 */
export function typingDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, d[i - 2]![j - 2]! + 1);
      d[i]![j] = best;
    }
  }
  return d[a.length]![b.length]!;
}

/** The candidates at most two typing mistakes from `typed`, or that start with it; none when none is close. */
export function similarNames(typed: string, candidates: readonly string[]): string[] {
  if (typed === "") return [];
  return candidates.filter((candidate) => candidate !== typed && (candidate.startsWith(typed) || typingDistance(typed, candidate) <= 2));
}
