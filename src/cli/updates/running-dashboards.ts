// The running dashboards of an installed program: one file each in the program's state folder, named by
// its process id. They are kept apart from the sessions' entries, which count as open conversations.
import { rmSync } from "node:fs";
import path from "node:path";
import { isRunning, readdirSafe, readJson, writeJson } from "./update-state.ts";

/** Where a program keeps one entry per running dashboard. */
export const DASHBOARDS_DIR = "dashboards";

export type DashboardEntry = {
  pid: number;
  project: string;
  port: number;
  startedAt: string;
  /** The version of the build that serves it. */
  build: string;
  /** Why it stays on that build although another is installed; null while it does not. */
  stays: string | null;
};

const entryFile = (stateDir: string, pid: number) => path.join(stateDir, DASHBOARDS_DIR, `${pid}.json`);

const byStart = (a: DashboardEntry, b: DashboardEntry) => (a.startedAt === b.startedAt ? a.pid - b.pid : a.startedAt < b.startedAt ? -1 : 1);

/** Every dashboard entry that can be read, its process running or not, in the order they were started, then by process id. */
export function dashboardEntries(stateDir: string): DashboardEntry[] {
  return readdirSafe(path.join(stateDir, DASHBOARDS_DIR))
    .filter((name) => /^\d+\.json$/.test(name))
    .flatMap((name) => {
      const entry = readJson<Partial<DashboardEntry>>(path.join(stateDir, DASHBOARDS_DIR, name));
      if (typeof entry?.pid !== "number" || typeof entry.project !== "string" || typeof entry.port !== "number" || typeof entry.build !== "string") return [];
      return [{ pid: entry.pid, project: entry.project, port: entry.port, startedAt: String(entry.startedAt), build: entry.build, stays: typeof entry.stays === "string" ? entry.stays : null }];
    })
    .sort(byStart);
}

export function writeDashboardEntry(stateDir: string, entry: DashboardEntry): void {
  writeJson(entryFile(stateDir, entry.pid), entry);
}

export function removeDashboardEntry(stateDir: string, pid: number): void {
  rmSync(entryFile(stateDir, pid), { force: true });
}

/** Removes the entries of dashboards whose process ended without removing its own. One that cannot be removed stays: no reader takes an ended process for a running dashboard. */
export function clearEndedDashboards(stateDir: string): void {
  for (const { pid } of dashboardEntries(stateDir)) {
    if (isRunning(pid)) continue;
    try {
      removeDashboardEntry(stateDir, pid);
    } catch {
      continue;
    }
  }
}
