// `tmb doctor` and a graph an earlier tmb kept under .tmb/: it names each with its size, and `--fix`
// removes, on the Human's yes, only those whose declarations are all copied into the repo's graph.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { answering, env, io, of, project, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

/** An old graph file with its side files, and the mark beside it when `done` says. */
function oldGraph(name: string, done: boolean | null): string {
  const file = path.join(project, ".tmb", name);
  mkdirSync(path.dirname(file), { recursive: true });
  for (const part of ["", "-wal", "-shm"]) writeFileSync(`${file}${part}`, "x".repeat(1000));
  if (done !== null) writeFileSync(`${file}.copied.json`, JSON.stringify({ done, copied: [], refused: done ? [] : [{ what: "area a", why: "because" }] }));
  return file;
}

const left = (file: string) => ["", "-wal", "-shm"].map((part) => existsSync(`${file}${part}`));

describe("an old code graph", () => {
  test("is named with its size, and --fix removes only one whose copy is done, after a yes", async () => {
    const copied = oldGraph("graph.db", true);
    const refused = oldGraph("graphs/apps/web.db", false);
    const unread = oldGraph("graphs/api.db", null);
    const graph = of(runChecks(env()), "code graph").filter((finding) => finding.summary.includes("old code graph"));
    expect(graph.map((finding) => [finding.status, /\(3 kB\)/.test(finding.summary), finding.fix?.apply !== undefined])).toEqual([
      ["warn", true, true],
      ["warn", true, false],
      ["warn", true, false],
    ]);
    expect(graph.flatMap((finding) => finding.details ?? [])).toEqual(["area a: because"]);
    // Nothing of it is a line at a session start: an older session may still read these files.
    expect(sessionStartLine(env())).toBeNull();

    const no = answering("n");
    await runDoctorCommand(["--fix"], env(), io(no.ask).io);
    expect(no.asked.join("")).toContain("graph.db");
    expect(left(copied)).toEqual([true, true, true]);

    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(left(copied)).toEqual([false, false, false]);
    expect(existsSync(`${copied}.copied.json`)).toBe(true);
    expect(left(refused)).toEqual([true, true, true]);
    expect(left(unread)).toEqual([true, true, true]);
  });
});
