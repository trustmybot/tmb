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

/**
 * The sizes tried, longest first, down to none: the open work and the map halve first, then the
 * stalled runs, because a stalled run holds work back until the planner acts, while the rest can be looked up.
 */
export function listSizes(): ListSizes[] {
  const sizes: ListSizes[] = [{ work: OPEN_WORK_MAX, stalled: STALLED_RUNS_MAX, dirs: PROJECT_MAP_MAX_DIRS }];
  for (let last = sizes[0]!; last.work > 0 || last.dirs > 0 || last.stalled > 0; ) {
    last =
      last.work > 0 || last.dirs > 0
        ? { ...last, work: Math.floor(last.work / 2), dirs: Math.floor(last.dirs / 2) }
        : { ...last, stalled: Math.floor(last.stalled / 2) };
    sizes.push(last);
  }
  return sizes;
}

/** What a session-start budget counts: UTF-16 code units ("characters") or UTF-8 bytes ("bytes"). */
export type TextUnit = "characters" | "bytes";

const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** The size of `text` in `unit`. */
export function textSize(text: string, unit: TextUnit = "characters"): number {
  return unit === "bytes" ? Buffer.byteLength(text, "utf8") : text.length;
}

/** The longest prefix of `text` whose size in `unit` is at most `limit`, never splitting a character. */
export function sliceToSize(text: string, limit: number, unit: TextUnit = "characters"): string {
  if (limit <= 0) return "";
  if (textSize(text, unit) <= limit) return text;
  let size = 0;
  let end = 0;
  for (const { segment, index } of GRAPHEME_SEGMENTER.segment(text)) {
    const next = size + textSize(segment, unit);
    if (next > limit) break;
    size = next;
    end = index + segment.length;
  }
  return text.slice(0, end);
}

/** The line appended when tmb cuts a session-start text to its budget. */
export function cutNote(budget: number, unit: TextUnit = "characters"): string {
  return `\n\n…cut to fit tmb's budget of ${budget} ${unit} for this text; issue_list, feature_list, task_list, settings_get and code_graph_map show the rest.\n`;
}

/**
 * The first text, longest first, within the budget. When even the shortest is over, tmb cuts it
 * at the budget without splitting a character and says so, so the host never cuts it and the agent
 * knows which tools list the rest. When the budget is shorter than that note, the answer is empty:
 * the budget is a hard limit.
 */
export function fitted(texts: readonly string[], budget: number | undefined, unit: TextUnit = "characters"): string {
  const fit = budget === undefined ? texts[0] : texts.find((text) => textSize(text, unit) <= budget);
  if (fit !== undefined || budget === undefined) return fit ?? "";
  const note = cutNote(budget, unit);
  const noteSize = textSize(note, unit);
  if (noteSize > budget) return "";
  return `${sliceToSize(texts.at(-1)!, budget - noteSize, unit).trimEnd()}${note}`;
}
