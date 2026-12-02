// branching_strategy_scan: the operation scans the project's repo and returns the evidence, the
// preset, the built preset it maps to and the branching strategy that one stores.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { HandlerError, OPERATIONS, branchingStrategyScan } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };

let project: string;
let store: Store;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-branching-strategy-scan-tool-")));
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, "README.md"), "x");
  git(project, "add", "README.md");
  git(project, "commit", "-q", "-m", "first");
  git(project, "branch", "develop");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const context = () => ({ projectDir: project });

describe("branching_strategy_scan", () => {
  test("is in the catalog, read-only and open-world, with a closed schema", () => {
    const operation = OPERATIONS.branching_strategy_scan;
    expect(operation.inputSchema.additionalProperties).toBe(false);
    expect(operation.annotations).toEqual({ readOnlyHint: true, openWorldHint: true });
    expect("permission" in operation && operation.permission).toBe("record.read");
  });

  test("names the preset, the built preset it maps to, the branching strategy it stores and the axis that differs", () => {
    const result = branchingStrategyScan(store, PLANNER, {}, context());
    expect(result.repo).toBe(".");
    expect(result.evidence.localBranches).toEqual(["develop", "main"]);
    expect(result.preset.id).toBe("gitflow");
    expect(result.builtPreset.id).toBe("feature-branch");
    expect(result.branchingStrategy).toBe("feature-branch");
    expect(result.unbuiltAxes).toEqual(["releaseBranches"]);
    expect(result.matched[0]!.facts[0]).toMatch(/`develop` and `main` both exist/);
    expect(result.evidence.unread.map((source) => source.source)).toEqual(["github"]);
  });

  test("refuses a repo the project does not have, naming its one repo", () => {
    expect(() => branchingStrategyScan(store, PLANNER, { repo: "web" }, context())).toThrow(HandlerError);
    expect(() => branchingStrategyScan(store, PLANNER, { repo: "web" }, context())).toThrow(/its one repo is \./);
  });

  test("refuses a field the tool does not take", () => {
    expect(() => branchingStrategyScan(store, PLANNER, { branch: "main" }, context())).toThrow(HandlerError);
  });
});
