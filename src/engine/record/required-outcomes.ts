// An issue's required outcomes (IP-10): a "## Required outcomes" heading in its body followed by a
// Markdown task list. "- [ ] ..." is unmet, "- [x] ..." is met, and an item whose text is struck
// out with ~~...~~ is removed, whatever its box. The section ends at the next heading of level one
// or two. Automatic closure waits until no outcome is unmet (tools/handlers/issue-close.ts).

export type RequiredOutcomes = { met: string[]; unmet: string[]; removed: string[] };

const SECTION_HEADING = /^ {0,3}##[ \t]+Required outcomes[ \t]*$/;
const SECTION_END = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const TASK_ITEM = /^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+(.*?)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const STRUCK_OUT = /^~~.*~~$/;

/** `lines` with each fenced code block, its fences included, blanked, so an example in a fence is neither a heading nor an item. */
function outsideFences(lines: string[]): string[] {
  let open: string | null = null;
  return lines.map((line) => {
    const fence = FENCE.exec(line)?.[1] ?? null;
    if (open === null) {
      if (fence === null) return line;
      open = fence;
      return "";
    }
    if (fence !== null && fence[0] === open[0] && fence.length >= open.length && line.trim() === fence) open = null;
    return "";
  });
}

/** The outcomes listed in `body`'s required-outcomes section, by state; null when the body has no such section. */
export function requiredOutcomes(body: string): RequiredOutcomes | null {
  const lines = outsideFences(body.split(/\r?\n/));
  const start = lines.findIndex((line) => SECTION_HEADING.test(line));
  if (start === -1) return null;
  const outcomes: RequiredOutcomes = { met: [], unmet: [], removed: [] };
  for (const line of lines.slice(start + 1)) {
    if (SECTION_END.test(line)) break;
    const item = TASK_ITEM.exec(line);
    if (item === null) continue;
    const [, box, text] = item as unknown as [string, string, string];
    if (STRUCK_OUT.test(text)) outcomes.removed.push(text);
    else if (box === " ") outcomes.unmet.push(text);
    else outcomes.met.push(text);
  }
  return outcomes;
}
