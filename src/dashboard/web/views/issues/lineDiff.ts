// Which lines of two texts are in one of them only, by their longest common subsequence of lines.

export interface DiffLine {
  text: string;
  /** In this text and not in the other. */
  only: boolean;
}

/** Above this many line pairs left to compare, each of those lines is marked: a page must not wait for them. */
const MOST_PAIRS = 4_000_000;

const linesOf = (text: string) => (text === '' ? [] : text.split(/\r\n|\r|\n/));

export function diffLines(left: string, right: string): { left: DiffLine[]; right: DiffLine[] } {
  const [a, b] = [linesOf(left), linesOf(right)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [aEnd, bEnd] = [a.length, b.length];
  while (aEnd > start && bEnd > start && a[aEnd - 1] === b[bEnd - 1]) [aEnd, bEnd] = [aEnd - 1, bEnd - 1];

  const [shared, sharedRight] = [new Set<number>(), new Set<number>()];
  const [rows, columns] = [aEnd - start, bEnd - start];
  if (rows * columns <= MOST_PAIRS) {
    // longest[i * width + j]: the most lines a[start + i..] and b[start + j..] share in order.
    const width = columns + 1;
    const longest = new Uint32Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = columns - 1; j >= 0; j--) {
        longest[i * width + j] = a[start + i] === b[start + j] ? longest[(i + 1) * width + j + 1]! + 1 : Math.max(longest[(i + 1) * width + j]!, longest[i * width + j + 1]!);
      }
    }
    for (let [i, j] = [0, 0]; i < rows && j < columns; ) {
      if (a[start + i] === b[start + j]) {
        shared.add(start + i++);
        sharedRight.add(start + j++);
      } else if (longest[(i + 1) * width + j]! >= longest[i * width + j + 1]!) i++;
      else j++;
    }
  }
  const marked = (lines: string[], end: number, common: Set<number>) => lines.map((text, at) => ({ text, only: at >= start && at < end && !common.has(at) }));
  return { left: marked(a, aEnd, shared), right: marked(b, bEnd, sharedRight) };
}
