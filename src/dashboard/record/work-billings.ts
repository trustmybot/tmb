// How the agent runs of a task or an issue were billed, each billing by the name of its kind, for the lists to filter by.
import type { Database } from "bun:sqlite";
import { billedName, billedOf, type BillingSource } from "./ran-on.ts";

const WORK_BILLINGS_SQL = {
  task: "SELECT DISTINCT r.task_id AS work, r.billing, r.provider FROM runs r WHERE r.task_id IS NOT NULL",
  issue: "SELECT DISTINCT t.issue_id AS work, r.billing, r.provider FROM runs r JOIN tasks t ON t.id = r.task_id",
} as const;

/** Reads, in one query, the kinds of billing of every task's or every issue's agent runs; the answer gives those of the works named, each once, none for work with no agent run. */
export function workBillings(db: Database, of: keyof typeof WORK_BILLINGS_SQL): (works: readonly unknown[]) => string[] {
  const rows = db.query(WORK_BILLINGS_SQL[of]).all() as Array<BillingSource & { work: string }>;
  const held = Map.groupBy(rows, ({ work }) => work);
  return (works) => [...new Set(works.flatMap((work) => held.get(String(work)) ?? []).map((run) => billedName(billedOf(run))))].sort();
}
