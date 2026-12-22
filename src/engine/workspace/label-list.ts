// The project's issue labels in force: the `labels` setting, else the list tmb ships (ISSUES.md,
// "The list is a setting"; trustmybot/tmb#417). The default lives here, in code; the record keeps none of it.
import { FROM_REMOTE, type LabelList, type Settings } from "./setting-types.ts";
import { SettingError, validateSetting } from "./setting-validation.ts";
import { AREA_GROUP } from "./label-check.ts";

/** The list in force while the project sets none: status, decision, four themes and no areas yet. */
export const DEFAULT_LABEL_LIST: LabelList = {
  groups: {
    status: { at_most: 1, labels: { "status/triage": "Not triaged yet: the issue lacks a type, a priority or an area." } },
    decision: {
      at_most: 1,
      labels: {
        "decision/needs-human": "The planner decided something here on the Human's behalf, and the Human has not reviewed it yet.",
        "decision/reviewed": "The Human has reviewed the decisions the planner made here.",
      },
    },
    theme: {
      labels: {
        "theme/design-gap": "The design leaves a case out or gets it wrong, whatever the area.",
        "theme/docs-drift": "The docs have drifted from what the code does.",
        "theme/regression": "Something that worked before is broken.",
        "theme/tech-debt": "Code that works but costs more to change than it should.",
      },
    },
    area: { labels: {} },
  },
};

/**
 * The label list in force, whether it is tmb's default, and why a set list was passed over: a
 * hand-edited list that fails the rules reads as the default rather than failing its readers.
 * `remote` is there for a list that follows the remote, and says whether it was read; `each`, for a
 * workspace's default with no remote of its own, that each repo follows its own, so this is no repo's list.
 */
export type LabelListInForce = { list: LabelList; default: boolean; problem: string | null; remote?: "read" | "unread" | "each" };

/** `followed` is the list last read from the repo's remote; readers take it from labelsInForce (lists-in-force.ts). */
export function labelListInForce(settings: Settings, repo: string | null = null, followed: LabelList | null = null): LabelListInForce {
  const set = (repo === null ? undefined : settings.repos?.[repo]?.labels) ?? settings.labels;
  const asDefault = (problem: string | null) => ({ list: structuredClone(DEFAULT_LABEL_LIST), default: true, problem });
  if (set === null) return asDefault(null);
  if (set === FROM_REMOTE) return followed === null ? { ...asDefault(null), remote: "unread" } : { list: followed, default: false, problem: null, remote: "read" };
  try {
    return { list: validateSetting("labels", set) as LabelList, default: false, problem: null };
  } catch (error) {
    if (error instanceof SettingError) return asDefault(error.message);
    throw error;
  }
}

/** A code-graph area as its label needs it: the name after `area/`, and its purpose as the description. */
export type AreaOfGraph = { name: string; purpose: string };

/**
 * The list with the code graph's areas as its area labels (ISSUES.md, "The area labels in force
 * are the code graph's areas"): while the list names no area label, the area group holds
 * `area/<name>` for each area `readAreas` gives. A list that names its own area labels is kept as
 * it is, and `readAreas` is not called. Pure: the caller reads the areas from the repo's graph.
 */
export function withGraphAreas(list: LabelList, readAreas: () => readonly AreaOfGraph[]): LabelList {
  const own = list.groups[AREA_GROUP];
  if (own !== undefined && Object.keys(own.labels).length > 0) return list;
  const labels = Object.fromEntries(readAreas().map((area) => [`${AREA_GROUP}/${area.name}`, area.purpose]));
  return { ...list, groups: { ...list.groups, [AREA_GROUP]: { ...own, labels } } };
}
