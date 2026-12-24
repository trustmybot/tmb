// The checklists a close and a verdict take, with every item marked done, for the tests that close a task or record a review.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Store } from "../../src/engine/index.ts";
import { reviewItemsOf } from "../../src/engine/tools/handlers/review-checklist.ts";
import { callJson } from "./tmb-processes.ts";

/** One done mark per criterion, in order. */
export function doneMarks(criteria: readonly string[]): { item: number; done: boolean; note: string }[] {
  return criteria.map((_, index) => ({ item: index + 1, done: true, note: "a test proves it" }));
}

/** task_close's input for a task as task_start or task_brief answers it, every criterion done. */
export function closing(task: { id: string; spec?: { criteria: string[] }; brief?: { spec: { criteria: string[] } } }) {
  const spec = task.brief?.spec ?? task.spec;
  if (spec === undefined) throw new Error(`task ${task.id} comes without its spec: pass what task_start or task_brief answered`);
  return { id: task.id, checklist: doneMarks(spec.criteria) };
}

/** task_close's input for a task in the record, every criterion done; a spec that is not JSON has none. */
export function allDone(store: Store, id: string) {
  const text = store.getTask(id)?.spec ?? "";
  const criteria = text.startsWith("{") ? ((JSON.parse(text) as { criteria?: string[] }).criteria ?? []) : [];
  return { id, checklist: doneMarks(criteria) };
}

/** feature_review's checklist for a verdict on the feature branch at `commit`, every item done; `projectDir` is the branch's repo. */
export function reviewTicks(store: Store, projectDir: string, feature: string, commit: string) {
  return doneMarks(reviewItemsOf(store, projectDir, store.findFeature(feature)!, commit).map((item) => item.text));
}

/** The same over the tool server: every item of the checklist feature_brief answers now. */
export async function briefTicks(client: Client, feature: string) {
  return doneMarks((await callJson(client, "feature_brief", { feature })).checklist);
}
