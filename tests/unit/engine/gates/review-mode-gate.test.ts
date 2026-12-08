// No task starts until the review mode is set (trustmybot/tmb#114). The planner sets it, attended or
// not, to the workflow branching_strategy_scan recommends (decision 01M8SGKZ6QY63BXTHAESYF7MB8); a
// set mode only the Human changes, so an unattended run cannot. The record keeps which way it was chosen.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, HandlerError, issueCreate, settingsSet, taskStart } from "../../../../src/engine/tools/handlers/index.ts";
import { chooseBranchingStrategy, openProjectStore, readSettings, branchingStrategyChosenVia, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "test" };
const FEATURE = "feat/goal";

let project: string;
let store: Store;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-review-mode-gate-")));
  git(project, "init", "-q", "-b", "main");
  writeFileSync(path.join(project, ".gitignore"), ".tmb/\n");
  git(project, "add", ".");
  git(project, "commit", "-q", "-m", "first");
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  // Everything but the review mode, as the planner applies it at the first session.
  writeSetting(store, PLANNER, "base_branch", "main");
  writeSetting(store, PLANNER, "checks", ["true"]);
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
  featureStart(store, PLANNER, { name: FEATURE }, attended());
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const attended = () => ({ projectDir: project });
const unattended = () => ({ projectDir: project, unattended: true });
const spec = () => ({ issue_id: issueId, kind: "code", intent: "Add the feature", files: ["src/a"], criteria: ["SC1: it works"] });

function refusal(call: () => unknown): HandlerError {
  try {
    call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

function expectNoTask(): void {
  expect(store.listTasks()).toEqual([]);
  expect(git(project, "branch", "--format=%(refname:short)").split("\n").sort()).toEqual([FEATURE, "main"]);
}

describe("the review mode gate", () => {
  test("with the review mode chosen, a task starts in that mode, and the record says who chose it", () => {
    expect(chooseBranchingStrategy(store, HUMAN, "feature-branch", "onboard")).toBe(true);
    const started = taskStart(store, PLANNER, spec(), attended());
    expect(started.brief.state).toBe("in_progress");
    expect(store.getTask(started.id)!.reviewMode).toBe("agile");
    expect(branchingStrategyChosenVia(store)).toBe("onboard");
  });

  test("with no review mode, the start is refused naming the scan, settings_set and .tmb/config.toml; the planner sets it, and the task starts", () => {
    const refused = refusal(() => taskStart(store, PLANNER, spec(), attended()));
    expect(refused.code).toBe("refused");
    expect(refused.message).toBe("no branching strategy is set; the planner applies the preset branching_strategy_scan recommends with settings_set, or set branching_strategy in .tmb/config.toml");
    expect(refused.message).not.toContain("onboard");
    expectNoTask();

    // The planner applies the workflow it recommends; the record names the planner.
    const set = settingsSet(store, PLANNER, { branching_strategy: "github-flow" }, attended());
    expect(set.changed).toEqual(["branching_strategy"]);
    expect(branchingStrategyChosenVia(store)).toBe("planner");
    expect(store.newestSettingChange("branching_strategy")!.createdBy).toEqual(PLANNER);

    // In truest mode a task names no feature branch.
    const started = taskStart(store, PLANNER, spec(), attended());
    expect(store.getTask(started.id)!.reviewMode).toBe("truest");
  });

  test("with no review mode and no one to ask, the start is refused the same way, and the planner sets the mode so a task can start", () => {
    expect(refusal(() => taskStart(store, PLANNER, spec(), unattended())).message).toStartWith("no branching strategy is set; ");

    expect(settingsSet(store, PLANNER, { branching_strategy: "feature-branch" }, unattended()).changed).toEqual(["branching_strategy"]);
    expect(readSettings(store).branching_strategy).toBe("feature-branch");
    expect(branchingStrategyChosenVia(store)).toBe("planner");
    expect(taskStart(store, PLANNER, spec(), unattended()).brief.state).toBe("in_progress");

    // The other settings stay the planner's, unattended too.
    expect(settingsSet(store, PLANNER, { checks: ["echo ok"] }, unattended()).changed).toEqual(["checks"]);
  });

  test("an unattended run keeps a mode the Human chose, and the planner may repeat it but not change it", () => {
    chooseBranchingStrategy(store, HUMAN, "feature-branch", "init");
    expect(settingsSet(store, PLANNER, { branching_strategy: "feature-branch" }, unattended()).changed).toEqual([]);
    const changed = refusal(() => settingsSet(store, PLANNER, { branching_strategy: "github-flow" }, unattended()));
    expect(changed.code).toBe("refused");
    expect(changed.message).toBe("the branching strategy is already set, and only the Human changes it: they ask the planner in a session they attend, or edit branching_strategy in .tmb/config.toml");
    expect(readSettings(store).branching_strategy).toBe("feature-branch");
    expect(branchingStrategyChosenVia(store)).toBe("init");
    expect(taskStart(store, PLANNER, spec(), unattended()).brief.state).toBe("in_progress");
  });

  test("a project whose mode was set before tmb recorded the way keeps it, and its tasks start", () => {
    writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
    expect(branchingStrategyChosenVia(store)).toBeNull();
    expect(taskStart(store, PLANNER, spec(), attended()).brief.state).toBe("in_progress");
  });
});
