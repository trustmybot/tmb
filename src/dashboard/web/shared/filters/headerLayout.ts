/** The widths a list's header is laid out by, in pixels. */
export interface HeaderWidths {
  /** The room inside the header while it is not compact, which alone decides whether it is. */
  header: number;
  /** The room inside it while it is compact, whose sides are narrower; the same when left out. */
  headerCompact?: number;
  /** The space between the header's parts. */
  gap: number;
  /** What stands before the search, such as the checkbox that turns on selecting; 0 or left out for none. */
  lead?: number;
  search: number;
  /** What the search takes in the second row, where an open field shrinks. */
  searchStacked: number;
  tabs: number;
  /** The filter buttons that always stand in the header, such as those in force. */
  kept: readonly number[];
  /** The other buttons in the filters' group, such as Sort. */
  after: readonly number[];
  /** The space between two buttons of the group. */
  buttonGap: number;
  /** What the group's own border and padding take. */
  frame: number;
  /** What stands beside the group and goes with it to the second row, such as Clear filters. */
  beside: readonly number[];
  /** The page's own actions, 0 for none. */
  actions: number;
  /** The More button. */
  button: number;
}

export interface HeaderLayout {
  /** Search and Clear filters are their icons alone, as a header this narrow has no room for their words. */
  compact: boolean;
  /** The tabs and the actions stand in a row over the search, the filters and Sort. */
  stacked: boolean;
  /** How many of the filters that may go into More stay in the header. */
  shown: number;
}

/** The room in pixels under which the header is compact: read from the header alone, so that what it hides cannot bring it back. */
const COMPACT_BELOW = 480;

/** How many of the filters whose buttons are `loose` wide stay in the header, and whether it takes two rows: one row while the filters it must show fit in it, with as many of the others as fit. */
export function headerLayout({ header, headerCompact = header, gap, lead = 0, search, searchStacked, tabs, kept, after, buttonGap, frame, beside, actions, button }: HeaderWidths, loose: readonly number[]): HeaderLayout {
  const needed = (shown: number) => {
    const buttons = [...kept, ...after, ...loose.slice(0, shown), ...(shown < loose.length ? [button] : [])];
    const group = buttons.reduce((sum, width) => sum + width, frame) + buttonGap * Math.max(0, buttons.length - 1);
    return beside.reduce((sum, width) => sum + width + gap, group);
  };
  const fitting = (width: number) => Array.from({ length: loose.length + 1 }, (_, folded) => loose.length - folded).find((shown) => needed(shown) <= width);
  const compact = header < COMPACT_BELOW;
  const room = compact ? headerCompact : header;
  const others = [lead, search, tabs, actions].filter((width) => width > 0);
  const oneRow = fitting(room - others.reduce((sum, width) => sum + width + gap, 0));
  if (oneRow !== undefined) return { compact, stacked: false, shown: oneRow };
  return { compact, stacked: true, shown: fitting(room - searchStacked - gap) ?? 0 };
}
