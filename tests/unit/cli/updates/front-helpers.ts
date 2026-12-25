// Shared helpers for tests that run `tmb mcp`'s front through session-program.ts.
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export const SESSION_PROGRAM = path.join(import.meta.dir, "session-program.ts");

/** What tmb's own `mcp --takes-over 1` answers, by build: asked once each, since every start of tmb's source is slow. */
const takesOverAnswers = new Map<string, string>();
export function takesOver(version: string): string {
  let answer = takesOverAnswers.get(version);
  if (answer === undefined) {
    answer = spawnSync(process.execPath, [SESSION_PROGRAM, version, "mcp", "--takes-over", "1"], { encoding: "utf8" }).stdout.trim();
    takesOverAnswers.set(version, answer);
  }
  return answer;
}

/** Puts a stand-in build at `target`, by a rename as an update does; `refuses` makes one that takes no front over. */
export function installStandIn(target: string, version: string, refuses = false): void {
  const next = `${target}.next`;
  const asked = refuses ? 'echo "Unknown option" >&2; exit 2' : `echo '${takesOver(version)}'; exit 0`;
  writeFileSync(next, `#!/bin/sh\ncase "$*" in *'--takes-over 1'*) ${asked};; esac\nexec '${process.execPath}' '${SESSION_PROGRAM}' ${version} "$@"\n`);
  chmodSync(next, 0o755);
  renameSync(next, target);
}

/** The process ids of the engines recorded in `file`, ended or not. */
export function readEngines(file: string): number[] {
  return existsSync(file) ? readFileSync(file, "utf8").trim().split("\n").map(Number) : [];
}

/** Polls until `holds()` returns true, or throws after 25s. */
export async function until(what: string, holds: () => boolean): Promise<void> {
  const limit = Date.now() + 25_000;
  while (!holds()) {
    if (Date.now() > limit) throw new Error(`timed out waiting until ${what}`);
    await Bun.sleep(10);
  }
}
