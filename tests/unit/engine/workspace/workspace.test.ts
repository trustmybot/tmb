// A workspace (trustmybot/tmb#163): a folder that is not a git work tree, holding repos that share
// one record. Its per-repo settings, and the one rule for where the record is.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, settingsSet } from "../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import type { Actor } from "../../../../src/engine/record/index.ts";
import { SRC } from "../../../lib/paths.ts";
import { gitRepo } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

describe("settings in a workspace", () => {
  test("settings_set takes repos for a registered repo, and refuses base_branch and checks", () => {
    const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-workspace-settings-")));
    for (const [repo, base] of [["a", "dev"], ["b", "main"]] as const) gitRepo(path.join(workspace, repo), { "main.ts": "export function hello() {}\n" }, base);
    mkdirSync(path.join(workspace, "notes"));
    const opened = openCopiedProjectStore(workspace);
    if (!opened.ok) throw opened.error;
    const store = opened.store;
    try {
      writeSetting(store, { kind: "human" }, "repos", { a: { base_branch: "dev", checks: ["touch checked-in-a"] }, b: { base_branch: "main", checks: ["false"] }, notes: { git: false } });
      const context = { projectDir: workspace };
      expect(refusal(() => settingsSet(store, PLANNER, { base_branch: "dev" }, context)).message).toContain("set base_branch for a repo through repos");
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { zz: { base_branch: "x" } } }, context)).code).toBe("not_found");
      const set = settingsSet(store, PLANNER, { repos: { b: { base_branch: "main", checks: ["true"] } } }, context);
      expect(set.changed).toEqual(["repos"]);
      expect(set.settings.repos).toEqual({ a: { base_branch: "dev", checks: ["touch checked-in-a"] }, b: { base_branch: "main", checks: ["true"] }, notes: { git: false } });
      expect(refusal(() => settingsSet(store, PLANNER, { repos: { notes: { base_branch: "main" } } }, context)).message).toContain("the folder notes is not a repo");
      expect(set.empty).toEqual(["branching_strategy"]);
    } finally {
      store.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});

describe("one rule for where the record is", () => {
  test("no module but project.ts names the record's file", () => {
    const src = SRC;
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(file);
        else if (/\.tsx?$/.test(entry.name) && readFileSync(file, "utf8").includes("trajectory.db")) offenders.push(path.relative(src, file).split(path.sep).join("/"));
      }
    };
    walk(src);
    // The dashboard's help copy names the file to the Human and opens nothing.
    expect(offenders.sort()).toEqual(["dashboard/web/shared/help-copy.ts", "engine/workspace/project.ts"]);
  });
});
