// The lines of one of a session start's lists, which the start asks for at each list size.

/** The first `max` lines of a list, each made once, at the first size that shows it. */
export function firstLines<Item>(items: readonly Item[], line: (item: Item) => string): (max: number) => string[] {
  const made: string[] = [];
  return (max) => {
    while (made.length < Math.min(max, items.length)) made.push(line(items[made.length]!));
    return made.slice(0, max);
  };
}
