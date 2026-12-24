// A task's checklist at its close: one mark per success criterion of its spec, given by whoever
// closes the task and kept in the spec's JSON beside `criteria`.
import type { Actor, Store, Task } from "../../record/index.ts";
import { HandlerError } from "../errors.ts";
import { IN_PROGRESS } from "./common.ts";

/** What the closer says of one criterion: `item` is its number in the spec's `criteria`, from 1; `note` is the proof, or why it could not be finished. */
export type CriterionMark = { item: number; done: boolean; note: string };

/** The task's spec as the fields task_start stored; none for a task recorded another way. */
export function storedSpec(task: Pick<Task, "spec">): Record<string, unknown> {
  try {
    const stored: unknown = JSON.parse(task.spec);
    return typeof stored === "object" && stored !== null ? (stored as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isMark(value: unknown): value is CriterionMark {
  const { item, done, note } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return typeof item === "number" && typeof done === "boolean" && typeof note === "string";
}

/** The marks a close kept in the spec; absent when there are none. */
export function marksOf(stored: unknown): { checklist?: CriterionMark[] } {
  const marks = Array.isArray(stored) ? stored.filter(isMark) : [];
  return marks.length === 0 ? {} : { checklist: marks };
}

/** The task's spec with these marks beside its criteria, as text to store; undefined, so nothing is written, when there are none. */
export function specWithMarks(task: Task, marks: CriterionMark[]): string | undefined {
  return marks.length === 0 ? undefined : JSON.stringify({ ...storedSpec(task), checklist: marks });
}

/** What keeps `given` from marking each of `items` once, one line each and each item named; `list` names the list and where it ends. */
export function markProblems(items: readonly string[], given: readonly CriterionMark[], list: string): string[] {
  const named = (item: number) => `  ${item}. ${items[item - 1]}`;
  const numbers = items.map((_, index) => index + 1);
  const times = (item: number) => given.filter((mark) => mark.item === item).length;
  const problems: string[] = [];
  const missing = numbers.filter((item) => times(item) === 0);
  if (missing.length > 0) problems.push("not marked:", ...missing.map(named));
  const repeated = numbers.filter((item) => times(item) > 1);
  if (repeated.length > 0) problems.push("marked more than once:", ...repeated.map(named));
  const unknown = [...new Set(given.map((mark) => mark.item))].filter((item) => item > items.length);
  if (unknown.length > 0) problems.push(`not in ${list}: ${unknown.join(", ")}`);
  return problems;
}

/** The marks in their items' order, each note on one line. */
export function inItemOrder(given: readonly CriterionMark[]): CriterionMark[] {
  return given.map((mark) => ({ ...mark, note: mark.note.trim().replace(/\s*[\r\n]+\s*/gu, " ") })).sort((a, b) => a.item - b.item);
}

/**
 * The marks of a close, one per criterion in the criteria's order, each note on one line. Refuses a
 * criterion with no mark or several, and a number the criteria lack, naming each; writes nothing.
 */
export function requireEveryMark(id: string, criteria: readonly string[], given: readonly CriterionMark[]): CriterionMark[] {
  const problems = markProblems(criteria, given, `the task's criteria, which ${criteria.length === 0 ? "are none" : `end at ${criteria.length}`}`);
  if (problems.length > 0) {
    const pass =
      criteria.length === 0
        ? "Leave checklist out"
        : "Pass checklist with one entry per criterion: item (its number in the brief, from 1), done (true or false) and note (one line: the test or output that proves it, or why it could not be finished)";
    throw new HandlerError("refused", `task ${id} closes only when each of its criteria is marked once, so no check ran and it stays in progress:\n${problems.join("\n")}\n${pass}, then close again.`);
  }
  return inItemOrder(given);
}

/** Keeps the marks and refuses the close when an item is not finished: the planner, not the closer, changes or removes a criterion. */
export function refuseUnfinished(store: Store, actor: Actor, task: Task, criteria: readonly string[], marks: CriterionMark[]): void {
  const unfinished = marks.filter((mark) => !mark.done);
  if (unfinished.length === 0) return;
  store.updateTask(actor, task.id, { spec: specWithMarks(task, marks) });
  const lines = unfinished.map((mark) => `  ${mark.item}. ${criteria[mark.item - 1]}\n     not finished: ${mark.note}`);
  throw new HandlerError(
    "refused",
    `task ${task.id} has criteria that are not finished, so no check ran, nothing was merged and it stays ${IN_PROGRESS}; tmb kept the marks:\n${lines.join("\n")}\nNext, the planner reopens the task with new criteria that change or remove these (task_start with reopen, note and criteria); a worker reports them to the planner and stops.`,
  );
}
