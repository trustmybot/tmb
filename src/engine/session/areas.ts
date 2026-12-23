// Which open work falls to a session that owns areas: the labels the Human gave it.
import type { Store } from "../record/index.ts";
import { AREA_GROUP, countedLabels, labelsInForce, type LabelList, type Settings } from "../workspace/index.ts";

/** An item's labels as the list in force for its repo counts them. */
export type CountedLabels = (repoId: string, labels: readonly string[]) => string[];

/** Reads labels through each repo's mapping, resolving a repo's list once. */
export function labelReader(store: Store, settings: Settings): CountedLabels {
  const lists = new Map<string, LabelList>();
  return (repoId, labels) => {
    let list = lists.get(repoId);
    if (list === undefined) lists.set(repoId, (list = labelsInForce(store, settings, store.repoNameById(repoId)).list));
    return countedLabels(list, labels);
  };
}

/** Whether the labels carry one the session owns. */
export const inAreas = (labels: readonly string[], areas: readonly string[]): boolean => labels.some((label) => areas.includes(label));

/** Whether the labels name any area at all; an issue with none is every session's. */
export const hasArea = (labels: readonly string[]): boolean => labels.some((label) => label.startsWith(`${AREA_GROUP}/`));
