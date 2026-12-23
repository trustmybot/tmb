// Fitting a session start's text to the host's budget: the list sizes tried, longest first,
// and the first text within the budget, cut with a note when none is.
import { OPEN_WORK_MAX } from "./open-work.ts";
import { PROJECT_MAP_MAX_DIRS } from "./project-map.ts";
import { STALLED_RUNS_MAX } from "./stalled-runs.ts";

/** The parts that have text, a blank line between each, ending in one newline; empty when none has. */
export function joined(parts: readonly string[]): string {
  const kept = parts.map((part) => part.trim()).filter((part) => part !== "");
  return kept.length === 0 ? "" : `${kept.join("\n\n")}\n`;
}

/** How many items each list shows: the open work's lists, the runs that may have stalled, and the map's directories. */
export type ListSizes = { work: number; stalled: number; dirs: number };

/** The sizes tried, longest first, each half the one before, down to none. */
export function listSizes(): ListSizes[] {
  const sizes: ListSizes[] = [{ work: OPEN_WORK_MAX, stalled: STALLED_RUNS_MAX, dirs: PROJECT_MAP_MAX_DIRS }];
  for (let last = sizes[0]!; last.work > 0 || last.stalled > 0 || last.dirs > 0; ) {
    last = { work: Math.floor(last.work / 2), stalled: Math.floor(last.stalled / 2), dirs: Math.floor(last.dirs / 2) };
    sizes.push(last);
  }
  return sizes;
}

/**
 * The first text, longest first, within the budget. When even the shortest is over, tmb cuts it
 * at the budget and says so, so the host never cuts it and the agent knows which tools list the rest.
 * When the budget is shorter than that note, the answer is empty: the budget is a hard limit.
 */
export function fitted(texts: readonly string[], budget: number | undefined): string {
  const fit = budget === undefined ? texts[0] : texts.find((text) => text.length <= budget);
  if (fit !== undefined || budget === undefined) return fit ?? "";
  const note = `\n\n…cut to fit tmb's budget of ${budget} characters for this text; issue_list, task_list, settings_get and code_graph_map show the rest.\n`;
  if (note.length > budget) return "";
  return `${texts[0]!.slice(0, budget - note.length).trimEnd()}${note}`;
}
