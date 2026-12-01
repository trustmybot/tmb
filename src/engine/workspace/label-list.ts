// The project's issue labels in force: the `labels` setting, else the list tmb ships (ISSUES.md,
// "The list is a setting"; trustmybot/tmb#417). The default lives here, in code; the record keeps none of it.
import type { LabelList, Settings } from "./setting-types.ts";
import { SettingError, validateSetting } from "./setting-validation.ts";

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
 */
export type LabelListInForce = { list: LabelList; default: boolean; problem: string | null };

export function labelListInForce(settings: Settings): LabelListInForce {
  if (settings.labels === null) return { list: structuredClone(DEFAULT_LABEL_LIST), default: true, problem: null };
  try {
    return { list: validateSetting("labels", settings.labels), default: false, problem: null };
  } catch (error) {
    if (error instanceof SettingError) return { list: structuredClone(DEFAULT_LABEL_LIST), default: true, problem: error.message };
    throw error;
  }
}

/** The project's label list in force: its `labels` setting, else tmb's default. */
export function labelListOf(settings: Settings): LabelList {
  return labelListInForce(settings).list;
}
