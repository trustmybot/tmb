// The rules an issue's labels follow (ISSUES.md, "How fields and labels are applied";
// trustmybot/tmb#417): every label in the list, no group over its limit, and a type, a priority and
// an area, else the issue needs triage. Pure: the caller brings the list and the issue's facts.
import type { LabelList } from "./setting-types.ts";

/** The group whose labels say which part of the project an issue is about; one is required. */
export const AREA_GROUP = "area";

/** Each label as the list counts it: a mapped label as its target. */
export function countedLabels(list: LabelList, labels: readonly string[]): string[] {
  return labels.map((label) => (list.mapping !== undefined && Object.hasOwn(list.mapping, label) ? list.mapping[label]! : label));
}

/** What the check reads of one issue; `fromRemote` names the labels that came from the remote. */
export type IssueLabelFacts = { labels: readonly string[]; hasType: boolean; hasPriority: boolean; fromRemote: readonly string[] };

/** Why the labels are refused, one line each, and whether the issue needs triage. */
export type LabelCheck = { refusals: string[]; needsTriage: boolean };

function groupValues(list: LabelList, group: string): string {
  const labels = Object.keys(list.groups[group]!.labels);
  return labels.length === 0 ? "no labels yet" : labels.join(", ");
}

/**
 * Checks an issue's labels against the project's list. A mapped label counts as its target. A
 * label from the remote that is outside the list is not refused, and the rules ignore it.
 */
export function checkIssueLabels(list: LabelList, issue: IssueLabelFacts): LabelCheck {
  const known = new Map(Object.entries(list.groups).flatMap(([group, { labels }]) => Object.keys(labels).map((label) => [label, group] as const)));
  const remote = new Set(issue.fromRemote);
  const refusals: string[] = [];
  const byGroup = new Map<string, Set<string>>();
  const countedAs = countedLabels(list, issue.labels);
  const other = Object.keys(list.other ?? {});
  const noGroup = other.length === 0 ? "" : `; the labels with no group are ${other.join(", ")}`;
  for (const [index, label] of issue.labels.entries()) {
    const counted = countedAs[index]!;
    const group = known.get(counted);
    if (group !== undefined) {
      byGroup.set(group, (byGroup.get(group) ?? new Set()).add(counted));
      continue;
    }
    if (other.includes(counted) || remote.has(label)) continue;
    const named = counted.split("/")[0]!;
    if (counted.includes("/") && Object.hasOwn(list.groups, named)) {
      refusals.push(`the label ${label} is not in the project's list; the group ${named} allows ${groupValues(list, named)}${noGroup}`);
    } else {
      const groups = Object.keys(list.groups).map((name) => `${name} (${groupValues(list, name)})`);
      refusals.push(`the label ${label} names no group in the project's list; the groups are ${groups.length === 0 ? "none" : groups.join("; ")}${noGroup}`);
    }
  }
  for (const [group, labels] of byGroup) {
    const limit = list.groups[group]!.at_most;
    if (limit !== undefined && labels.size > limit) {
      refusals.push(`${labels.size} labels of the group ${group} (${[...labels].join(", ")}), which allows at most ${limit}`);
    }
  }
  const needsTriage = !issue.hasType || !issue.hasPriority || (byGroup.get(AREA_GROUP)?.size ?? 0) === 0;
  return { refusals, needsTriage };
}

/** The label that marks an issue as needing triage, when the list in force has it. */
export const TRIAGE_LABEL = "status/triage";

/** Every label that marks an issue as needing triage: `status/triage`, then those the list maps to it, by name. */
export function triageMarks(list: LabelList): string[] {
  const own = Object.entries(list.mapping ?? {}).filter(([, target]) => target === TRIAGE_LABEL).map(([name]) => name).sort();
  return [TRIAGE_LABEL, ...own.filter((name) => name !== TRIAGE_LABEL)];
}

/**
 * An issue's labels with the triage mark put right: added when the issue lacks a type, a priority
 * or an area, or left a required field of its issue form empty, and taken off once none of these
 * holds. The mark is the project's own label where the mapping maps one to `status/triage`, the
 * first by name of several, and `status/triage` where it maps none; all of them are taken off. It
 * is added only while its group has room under its `at_most`, so the marked labels pass the check
 * whenever the unmarked ones do. A list in force without `status/triage` marks nothing, so the
 * labels come back as they were.
 */
export function withTriageMark(list: LabelList, issue: Omit<IssueLabelFacts, "fromRemote"> & { emptyRequiredField?: boolean }): string[] {
  const inList = [...Object.values(list.groups).map((group) => group.labels), list.other ?? {}].some((labels) => Object.hasOwn(labels, TRIAGE_LABEL));
  if (!inList) return [...issue.labels];
  const marks = new Set(triageMarks(list));
  const own = [...marks].slice(1);
  const unmarked = issue.labels.filter((label) => !marks.has(label));
  const plain = checkIssueLabels(list, { ...issue, labels: unmarked, fromRemote: [] });
  if (!plain.needsTriage && issue.emptyRequiredField !== true) return unmarked;
  const marked = [...unmarked, own[0] ?? TRIAGE_LABEL];
  // A refusal the unmarked labels lack is the mark's own: its group has no room left.
  const markRefused = checkIssueLabels(list, { ...issue, labels: marked, fromRemote: [] }).refusals.some((refusal) => !plain.refusals.includes(refusal));
  return markRefused ? unmarked : marked;
}
