// `tmb doctor`'s code graph check and a layer's note (layers.strategy_note): a note says a language
// tool could not run or could not follow part of the repo, so a layer with one is a warning that names
// the repo and quotes the note as written; a layer with none says nothing of it (trustmybot/tmb#728).
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import { buildLayer } from "../../../src/engine/graph/build.ts";
import { BASE_LAYER, openGraphDb } from "../../../src/engine/graph/database/db.ts";
import { baseCommit } from "../../../src/engine/graph/git-source.ts";
import { writeSetting } from "../../../src/engine/index.ts";
import { git } from "../../lib/git.ts";
import { env, HUMAN, of, project, root, setUpEachTest, withStore } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

const NOTE = "TypeScript: tsc: the repo's installed packages are missing; run its install, then index again.";

/** Sets the base layer's note in the graph of `repo` (null: the project's own). */
function setNote(dir: string, repo: string | null, note: string | null): void {
  const graph = openGraphDb(dir, repo);
  try {
    graph.run("UPDATE layers SET strategy_note = ? WHERE layer = ?", [note, BASE_LAYER]);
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

  test("a layer with a note: a warning that quotes the note as written", () => {
    setNote(project, null, NOTE);
    const [finding] = of(runChecks(env()), "code graph");
    expect(finding!.status).toBe("warn");
    expect(finding!.summary).toBe(`the code graph: its language tools note "${NOTE}"`);
    expect(finding!.fix?.say).toContain("act on the note");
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
