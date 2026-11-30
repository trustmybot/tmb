// The project's checks that need no record: GitHub's CLI, and other tmb records above or below
// the project (trustmybot/tmb#160). Each reads only.
import { readdirSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME } from "../../../engine/index.ts";
import { finding, holdsRecord } from "./record-check.ts";
import type { DoctorEnv, Finding } from "./types.ts";

export function ghCheck(env: DoctorEnv): Finding {
  const gh = env.gh();
  if (!gh.installed) return finding("gh", { status: "warn", summary: "GitHub's CLI, gh, is not installed: tmb needs it for pull requests and to file feedback", fix: { say: "install it from https://cli.github.com, then `gh auth login`" } });
  if (!gh.signedIn) return finding("gh", { status: "warn", summary: "gh is installed and not signed in to github.com", fix: { say: "`gh auth login`" } });
  return finding("gh", { status: "ok", summary: "gh is installed and signed in to github.com" });
}

const SKIPPED_DIRS = new Set(["node_modules", ".git", PROJECT_DIR_NAME]);
const BELOW_DEPTH = 3;

/** Every other record above the project or below it, to a few levels down. */
export function otherRecords(projectDir: string): { above: string[]; below: string[] } {
  const above: string[] = [];
  for (let dir = path.dirname(projectDir); ; dir = path.dirname(dir)) {
    if (holdsRecord(dir)) above.push(dir);
    if (path.dirname(dir) === dir) break;
  }
  const below: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > BELOW_DEPTH) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || SKIPPED_DIRS.has(entry.name)) continue;
      const child = path.join(dir, entry.name);
      if (holdsRecord(child)) below.push(child);
      walk(child, depth + 1);
    }
  };
  walk(projectDir, 1);
  return { above, below };
}

export function otherRecordsCheck(projectDir: string): Finding {
  const { above, below } = otherRecords(projectDir);
  if (above.length + below.length === 0) return finding("other records", { status: "ok", summary: "no other tmb record above or below this project" });
  return finding("other records", {
    status: "warn",
    summary: `${above.length + below.length} other tmb record${above.length + below.length === 1 ? "" : "s"} near this project: a session started in one of those folders uses that record, not this one`,
    details: [...above.map((dir) => `above: ${dir}`), ...below.map((dir) => `below: ${dir}`)],
    fix: { say: "shown only: remove a record you no longer use, or start sessions in the folder whose record you mean" },
  });
}
