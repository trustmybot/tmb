// What holds a project on an old build, said so a person can free it (docs/flows/1_INSTALL.md,
// "A running session keeps its build"): the sessions that cannot move yet, and the tasks with a live run.
import type { OpenTask } from "./move-rule.ts";
import type { Lease } from "./update-state.ts";

/** The build a project is held on, the running sessions on it that cannot move and why, and the tasks with a live run there. */
export type PinHold = {
  build: string;
  project: string;
  /** Each lease is of a running process: leases of ended ones are cleared before this is built. */
  sessions: { lease: Lease; reason: string }[];
  /** The tasks in progress with a live run; null when the record cannot be read. */
  tasks: OpenTask[] | null;
};

/** The lines after the build line: the holding sessions, the tasks, and the way to free the project. Tmb frees none of them itself. */
export function pinLines(hold: PinHold): string[] {
  const lines = hold.sessions.map(({ lease, reason }) => {
    const title = lease.title ? `"${lease.title}", ` : "";
    return `Held by the session in ${lease.project} (${title}started ${new Date(lease.startedAt).toLocaleString()}; its process ${lease.pid} still runs): ${reason}.`;
  });
  if (hold.tasks === null) lines.push("The record cannot be read, so the tasks with a live run are not known.");
  else if (hold.tasks.length > 0) lines.push(`Tasks with a live run there: ${hold.tasks.map((task) => `"${task.title}" (${task.id})`).join(", ")}.`);
  const frees = ["end or restart that session"];
  if (hold.tasks !== null && hold.tasks.length > 0) frees.push(`close or abandon ${hold.tasks.length === 1 ? "the task" : "the tasks"} named above`);
  lines.push(`To free the project: ${frees.join(", or ")}. tmb never ends a session or drops a task by itself.`);
  return lines;
}
