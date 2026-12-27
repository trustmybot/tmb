// An issue's required outcomes (IP-10): a "## Required outcomes" heading in its body followed by a
// Markdown task list. "- [ ] ..." is unmet, "- [x] ..." is met, and an item whose text is struck
// out with ~~...~~ is removed, whatever its box. A section ends at the next heading of level one
// or two. Every such section counts, so an item cannot drop out by sitting in a second one; more
// than one is an ambiguity the body should fix (issue-progress.ts). Automatic closure waits until
// the outcomes are settled: at least one is listed and none is unmet (tools/handlers/issue-close.ts).

/** `sections` is how many required-outcomes sections the body holds, outside fences. */
export type RequiredOutcomes = { met: string[]; unmet: string[]; removed: string[]; sections: number };

const SECTION_HEADING = /^ {0,3}##[ \t]+Required outcomes[ \t]*$/;
const SECTION_END = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const TASK_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\][ \t]+(.*?)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const STRUCK_OUT = /^~~(?:(?!~~).)*~~$/;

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

/** `line` with its checkbox, if it is an item of a task list, unticked. */
export const unticked = (line: string): string => (TASK_ITEM.test(line) ? line.replace(/\[[ xX]\]/, "[ ]") : line);

/** The outcomes listed in every required-outcomes section of `body`, by state; null when the body has no such section. */
export function requiredOutcomes(body: string): RequiredOutcomes | null {
  const outcomes: RequiredOutcomes = { met: [], unmet: [], removed: [], sections: 0 };
  let inSection = false;
  for (const line of outsideFences(body.split(/\r?\n/))) {
    if (SECTION_HEADING.test(line)) {
      inSection = true;
      outcomes.sections++;
      continue;
    }
    if (SECTION_END.test(line)) inSection = false;
    if (!inSection) continue;
    const item = TASK_ITEM.exec(line);
    if (item === null) continue;
    const [, box, text] = item as unknown as [string, string, string];
    if (STRUCK_OUT.test(text)) outcomes.removed.push(text);
    else if (box === " ") outcomes.unmet.push(text);
    else outcomes.met.push(text);
  }
  return outcomes.sections === 0 ? null : outcomes;
}

/** The outcomes `body` lists as met. */
export const metOutcomes = (body: string): string[] => requiredOutcomes(body)?.met ?? [];

/** The outcomes `after` shows as met that `before` does not, or shows less often. */
export function newlyMet(before: string, after: string): string[] {
  const left = metOutcomes(before);
  return metOutcomes(after).filter((outcome) => {
    const at = left.indexOf(outcome);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** What a body's required outcomes come to: none listed (no section, or no item), some unmet, or all met or removed. */
export type OutcomeState = { state: "none_listed" | "unmet" | "settled"; unmet: number };

export function outcomeState(body: string): OutcomeState {
  const listed = requiredOutcomes(body);
  const unmet = listed?.unmet.length ?? 0;
  if (listed === null || listed.met.length + unmet + listed.removed.length === 0) return { state: "none_listed", unmet };
  return { state: unmet > 0 ? "unmet" : "settled", unmet };
}
