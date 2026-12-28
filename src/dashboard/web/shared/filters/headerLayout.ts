/** The widths a list's header is laid out by, in pixels. */
export interface HeaderWidths {
  /** The room inside the header. */
  header: number;
  gap: number;
  /** What stands before the search, such as the checkbox that turns on selecting; 0 or left out for none. */
  lead?: number;
  search: number;
  tabs: number;
  /** The filter buttons that always stand in the header, such as those in force. */
  kept: readonly number[];
  /** The controls after the filters, such as Sort. */
  after: readonly number[];
  /** The page's own actions, 0 for none. */
  actions: number;
  /** A button that is an icon alone, as each other filter's and More are. */
  button: number;
}

export interface HeaderLayout {
  /** Search and Clear filters are their icons alone, as a header this narrow has no room for their words. */
  compact: boolean;
  /** The tabs, the search and the actions stand in a row over the filters and Sort. */
  stacked: boolean;
  /** How many of the filters that may go into More stay in the header. */
  shown: number;
}

/** The header's width in pixels under which it is compact: read from the header alone, so that what it hides cannot bring it back. */
const COMPACT_BELOW = 480;

/** How many of `loose` filters stay in the header, and whether it takes two rows: one row while the filters it must show fit in it, with as many of the others as fit. */
export function headerLayout({ header, gap, lead = 0, search, tabs, kept, after, actions, button }: HeaderWidths, loose: number): HeaderLayout {
  const needed = (shown: number) => {
    const buttons = [...kept, ...after, ...Array<number>(shown + (shown < loose ? 1 : 0)).fill(button)];
    return buttons.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, buttons.length - 1);
  };
  const fitting = (room: number) => Array.from({ length: loose + 1 }, (_, folded) => loose - folded).find((shown) => needed(shown) <= room);
  const compact = header < COMPACT_BELOW;
  const beside = [lead, search, tabs, actions].filter((width) => width > 0);
  const oneRow = fitting(header - beside.reduce((sum, width) => sum + width + gap, 0));
  if (oneRow !== undefined) return { compact, stacked: false, shown: oneRow };
  return { compact, stacked: true, shown: fitting(header) ?? 0 };
}
