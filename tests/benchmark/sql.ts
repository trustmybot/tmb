// The ground truth for SQL's routines (trustmybot/tmb#141): sqlglot, an SQL parser written apart from the
// code graph's SQL rules and sqlparser-rs, run by sql_ground_truth.py. The script only parses the files it
// is given; it never runs them. sqlglot reads a text in one dialect, which the caller names.
import { spawnSync } from "node:child_process";
import path from "node:path";

const SCRIPT = path.join(import.meta.dir, "sql_ground_truth.py");

/** sqlglot's answer for each file: its routines as `<kind> <name>@<start line>`, or why it could not parse the file. */
type FileAnswer = { routines: string[] } | { error: string };
export type SqlGroundTruth = { version: string; files: Record<string, FileAnswer> };

/** True when the `python3` on PATH imports sqlglot, the ground truth's parser. */
export function sqlglotFound(python = "python3"): boolean {
  return spawnSync(python, ["-I", "-c", "import sqlglot"], { encoding: "utf8" }).status === 0;
}

/** sqlglot's routines for the files at `files`, paths relative to `root`, read in `dialect` (sqlglot's name for it) by the `python3` on PATH. */
export function sqlGroundTruth(root: string, dialect: string, files: readonly string[], python = "python3"): SqlGroundTruth {
  const run = spawnSync(python, ["-I", SCRIPT, dialect, ...files], { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 * 1024 });
  if (run.error !== undefined || run.status !== 0) throw new Error(`${python} ${SCRIPT} failed: ${run.error?.message ?? run.stderr}`);
  return JSON.parse(run.stdout) as SqlGroundTruth;
}
