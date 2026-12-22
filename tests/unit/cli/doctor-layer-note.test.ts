// `tmb doctor`'s code graph check and a layer's note: a part of the note the user can act on
// (layers.actionable_note), such as a language tool that could not run or could not follow part of the
// repo, makes a warning that names the repo and quotes only those parts as written; a part that only
// informs, such as a language with no language tool, is no problem, so a layer whose note holds only
// such parts is ok (trustmybot/tmb#728).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { buildLayer } from "../../../src/engine/graph/index.ts";
import { BASE_LAYER, openGraphDb } from "../../../src/engine/graph/index.ts";
import { baseCommit } from "../../../src/engine/platform/index.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, HUMAN, of, project, root, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

const NOTE = "TypeScript: tsc: the repo's installed packages are missing; run its install, then index again.";
const INFORMATION = "bash: no language tool, so name-based resolution";

/**
 * Sets the base layer's note in the graph of `repo` (null: the project's own): the parts the user can
 * act on, and the whole note, which holds them after any informational part, as the build writes it.
 */
function setNote(dir: string, repo: string | null, actionable: string | null, whole: string | null = actionable): void {
  const graph = openGraphDb(dir, repo);
  try {
    graph.run("UPDATE layers SET strategy_note = ?, actionable_note = ? WHERE layer = ?", [whole, actionable, BASE_LAYER]);
  } finally {
    graph.close();
  }
}

describe("the code graph check and a layer's note", () => {
  test("a layer with no note: the check is ok and mentions no note", () => {
    setNote(project, null, null);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("ok");
    expect(finding!.summary).not.toContain("note");
  });

  test("a layer whose only note is a language with no language tool: the check is ok and mentions no note", () => {
    setNote(project, null, null, INFORMATION);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("ok");
    expect(finding!.summary).not.toContain("note");
    expect(finding!.fix).toBeUndefined();
  });

  test("a layer with both kinds of note: a warning that quotes only the note the user can act on", () => {
    setNote(project, null, NOTE, `${INFORMATION}; ${NOTE}`);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toBe(`the code graph: its language tools note "${NOTE}"`);
    expect(finding!.summary).not.toContain(INFORMATION);
    expect(finding!.fix?.say).toContain("act on the note");
  });

  test("a layer with a note the user can act on: a warning that quotes the note as written", () => {
    setNote(project, null, NOTE);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toBe(`the code graph: its language tools note "${NOTE}"`);
    expect(finding!.fix?.say).toContain("act on the note");
  });

  test("after a failed background install: the check says the download failed", () => {
    setNote(project, null, null, "typescript: the TypeScript compiler cannot run (the TypeScript compiler is missing: tmb's tools folder holds no typescript), so name-based resolution");
    writeFileSync(path.join(project, ".tmb", "graph-tools.json"), JSON.stringify({ "": { cause: "c", reason: "r", at: "2026-12-21T05:39:45Z", download: true } }));
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.summary).toContain("tmb's download of it failed on 2026-12-21 05:39 UTC");
  });

  test("in a workspace, the warning names the repo whose layer has the note, and the other repo stays ok", async () => {
    const workspace = path.join(root, "workspace");
    for (const name of ["api", "web"]) {
      const dir = path.join(workspace, name);
      mkdirSync(dir, { recursive: true });
      git(dir, "init", "-q", "-b", "main");
      git(dir, "config", "user.email", "t@example.com");
      git(dir, "config", "user.name", "T");
      writeFileSync(path.join(dir, "a.ts"), "export const a = 1;\n");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "first");
      const graph = openGraphDb(workspace, name);
      try {
        await buildLayer(graph, dir, baseCommit(dir, "main")!, BASE_LAYER);
      } finally {
        graph.close();
      }
    }
    withStore(workspace, (store) => writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", checks: [] }, web: { base_branch: "main", checks: [] } }));
    setNote(workspace, "api", NOTE);
    const findings = of(runChecks(env({ cwd: workspace })), "code graph");
    const api = findings.find((f) => f.summary.includes("of api"));
    const web = findings.find((f) => f.summary.includes("of web"));
    expect(api!.status).toBe("warn");
    expect(api!.summary).toBe(`the code graph of api: its language tools note "${NOTE}"`);
    expect(web!.status).toBe("ok");
    expect(web!.summary).not.toContain("note");
  });
});
