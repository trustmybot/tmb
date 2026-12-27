// Reads what init leaves beside its screen: its log, with the details, and the problems it keeps for the planner.
import { readFileSync } from "node:fs";
import path from "node:path";
import { adapterById, type HostAdapter, readInitProblems } from "../../src/adapters/index.ts";

/** The whole log of the last init in `project`. */
export function initLog(project: string): string {
  return readFileSync(path.join(project, ".tmb", "init.log"), "utf8");
}

/** The lines of init's steps in it, without its head and the problems it ends with. */
export function initLogLines(project: string): string[] {
  const [, , ...lines] = initLog(project).trimEnd().split("\n");
  const problems = lines.lastIndexOf("Problems:");
  return problems < 0 ? lines : lines.slice(0, problems - 1);
}

/** The problems the last init in `project` left for the planner. */
export const initProblems = readInitProblems;

/** What the shipped host `id` gives init's screen: its name, its command and the ways to start it. */
export function startOf(id: string): Pick<HostAdapter, "name" | "command" | "startWays" | "startNow" | "startNotes"> {
  const adapter = adapterById(id);
  const { name, command, startWays, startNotes } = adapter;
  return { name, command, startWays, startNow: adapter.startNow?.bind(adapter), startNotes };
}
