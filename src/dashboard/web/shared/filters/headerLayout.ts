/** The widths a list's header is laid out by, in pixels. */
export interface HeaderWidths {
  /** The room inside the header. */
  header: number;
  gap: number;
  search: number;
  tabs: number;
  /** The filter buttons that always stand in the header, such as those in force. */
  kept: readonly number[];
  /** The controls after the filters. */
  after: readonly number[];
  /** A button that is an icon alone, as each other filter's and More are. */
  button: number;
}

export interface HeaderLayout {
  /** Search and Clear filters are their icons alone, as a header this narrow has no room for their words. */
  compact: boolean;
  /** The tabs have a row of their own over the search and the buttons. */
  stacked: boolean;
  /** How many of the filters that may go into More stay in the header. */
  shown: number;
}

/** The header's width in pixels under which it is compact: read from the header alone, so that what it hides cannot bring it back. */
const COMPACT_BELOW = 480;

/** How many of `loose` filters stay in the header, and whether it takes two rows: one row while the filters it must show fit in it, with as many of the others as fit. */
export function headerLayout({ header, gap, search, tabs, kept, after, button }: HeaderWidths, loose: number): HeaderLayout {
  const needed = (shown: number) => {
    const buttons = [...kept, ...after, ...Array<number>(shown + (shown < loose ? 1 : 0)).fill(button)];
    return buttons.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, buttons.length - 1);
  };
  const fitting = (room: number) => Array.from({ length: loose + 1 }, (_, folded) => loose - folded).find((shown) => needed(shown) <= room);
  const compact = header < COMPACT_BELOW;
  const oneRow = fitting(header - search - tabs - 2 * gap);
  if (oneRow !== undefined) return { compact, stacked: false, shown: oneRow };
  return { compact, stacked: true, shown: fitting(header - search - gap) ?? fitting(header) ?? 0 };
}
