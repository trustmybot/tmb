// tmb onboard and a review mode per repo in a workspace (trustmybot/tmb#216): a repo with no mode
// of its own follows a change of the workspace's, and only the Human sets a repo's mode.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { readSettings } from "../../../../src/engine/index.ts";
import { runInit, runOnboard } from "../../../../src/cli/commands/setup.ts";
import { a, b, makeRepo, scratch, scripted, setUpEachTest, setupOptions, withStore } from "./review-mode-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
let workspace: string;
let output: string[];
setUpEachTest({
  get workspace() {
    return workspace;
  },
  set workspace(value) {
    workspace = value;
  },
  get output() {
    return output;
  },
  set output(value) {
    output = value;
  },
});

describe("tmb onboard in a workspace", () => {
  test("--repo with --review-mode sets that repo's own mode, and workspace takes it away", async () => {
    await runOnboard(setupOptions({ repo: "a", reviewMode: "truest", yes: true }));
    expect(withStore((store) => readSettings(store))).toMatchObject({ review_mode: "agile", repos: { a: { base_branch: "dev", review_mode: "truest" } } });
    await runOnboard(setupOptions({ repo: "b", reviewMode: "workspace", yes: true }));
    expect(withStore((store) => readSettings(store).repos?.b)).toEqual({ base_branch: "main", checks: [] });
    await expect(runOnboard(setupOptions({ repo: "a", reviewMode: "fast", yes: true }))).rejects.toThrow("review mode must be agile or truest");
    // Without --repo, --review-mode is the workspace's, and workspace is no mode of its own.
    await expect(runOnboard(setupOptions({ reviewMode: "workspace", yes: true }))).rejects.toThrow("review mode must be agile or truest");
  });

  const OFFER = "Which repos should have a workflow of their own?";
  const WORKFLOW = "Which workflow should tmb follow?";
  const OWN = "Which workflow should tmb follow in ";

  test("on a terminal it asks the workspace's workflow once, the repos card once, and each named repo's own workflow among that repo's questions", async () => {
    const prompts: string[] = [];
    output = [];
    // The workspace's workflow, the repos card, then per repo: base, checks, shared folders, and its own workflow when
    // the repos card names it; issue sync last. The repos card lists b first, as it has a workflow of its own, then
    // None, then a: 3 names a alone. On a's own card, One per task is the fourth: after the stored Same as the
    // workspace, the recommended One per topic and GitHub Flow, which the scan pointed to.
    const answers = ["", "3", "", "", "", "4", "", "", "", ""];
    await runOnboard(setupOptions({}, scripted(answers, prompts)));
    expect(prompts).toHaveLength(10);
    expect(output.filter((line) => line === WORKFLOW)).toHaveLength(1);
    expect(output.filter((line) => line === OFFER)).toHaveLength(1);
    expect(output.indexOf(WORKFLOW)).toBeLessThan(output.indexOf(OFFER));
    expect(output.indexOf(OFFER)).toBeLessThan(output.findIndex((line) => line.startsWith("a base.")));
    expect(output).toContain("  1. b (stored now): It gets a workflow that fits how it works. You answer one more question, for that repo.");
    expect(output.filter((line) => line === `${OWN}a?`)).toHaveLength(1);
    expect(output.some((line) => line === `${OWN}b?`)).toBe(false);
    expect(output).toContain("  1. Same as the workspace (stored now): One workflow for every repo is the simplest to follow. This repo follows it, even where it works differently.");
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [], review_mode: "truest" }, b: { base_branch: "main", checks: [] } });
    // On a second run a's own workflow is its first choice, and the workspace's takes it away again.
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "4", "", "", "", ""], prompts)));
    expect(output).toContain("  1. One per task (stored now): A branch per task, its pull request opened when the task's review passes. Every task is reviewed and gets its own small pull request. A review for every task uses more tokens.");
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [] } });
  });

  // trustmybot/tmb#263: a workspace with no mode of its own, the repos api, tools and notes.
  async function workspaceOfThree(): Promise<void> {
    workspace = path.join(scratch, "todo");
    mkdirSync(workspace);
    for (const name of ["api", "tools", "notes"]) makeRepo(name, "main");
    await runInit(setupOptions());
    output = [];
  }
  const NO_MODE = "No review mode is chosen, so no task starts yet";
  const said = (text: string) => output.some((line) => line.includes(text));

  test("once every repo has a mode of its own, onboard no longer says none is chosen", async () => {
    await workspaceOfThree();
    await runOnboard(setupOptions({ repo: "api", reviewMode: "agile", yes: true }));
    expect(said(NO_MODE)).toBe(true);
    output = [];
    await runOnboard(setupOptions({ repo: "tools", reviewMode: "truest", yes: true }));
    expect(said(NO_MODE)).toBe(true);
    output = [];
    await runOnboard(setupOptions({ repo: "notes", reviewMode: "agile", yes: true }));
    expect(said("tools")).toBe(true);
    expect(said(NO_MODE)).toBe(false);
    // init run again says the same.
    output = [];
    await runInit(setupOptions());
    expect(said("No review mode is chosen")).toBe(false);
  });

  test("an exempt repo with no mode of its own does not count", async () => {
    await workspaceOfThree();
    await runOnboard(setupOptions({ repo: "api", reviewMode: "agile", yes: true }));
    await runOnboard(setupOptions({ repo: "tools", reviewMode: "truest", yes: true }));
    output = [];
    await runOnboard(setupOptions({ repo: "notes", exempt: true, yes: true }));
    expect(said(NO_MODE)).toBe(false);
  });

  test("Enter at the repos card keeps the repos that have a workflow of their own, and Enter at each one's card keeps what is stored", async () => {
    const prompts: string[] = [];
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "", "", "", "", ""], prompts)));
    expect(output.filter((line) => line.startsWith(OWN))).toEqual([`${OWN}b?`]);
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [], review_mode: "truest" } });
  });

  test("naming no repo on the repos card asks no repo's workflow, and each repo follows the workspace's", async () => {
    const prompts: string[] = [];
    output = [];
    // The workspace's workflow, None on the repos card (its second choice while b has a workflow of its own), then per repo: base, checks, shared folders; issue sync.
    await runOnboard(setupOptions({}, scripted(["", "2", "", "", "", "", "", "", ""], prompts)));
    expect(output.filter((line) => line === OFFER)).toHaveLength(1);
    expect(output.some((line) => line.startsWith(OWN))).toBe(false);
    expect(prompts).toHaveLength(9);
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [] } });
    // With no repo's own workflow left, None is the first choice, and Enter takes it.
    output = [];
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "", "", "", ""], prompts)));
    expect(output).toContain(
      "  1. None, all follow the workspace (stored now, recommended): One workflow for every repo is the simplest to follow. A repo that has one of its own now gives it up. Recommended because one workflow for every repo is the simplest to follow.",
    );
    expect(output.some((line) => line.startsWith(OWN))).toBe(false);
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [] } });
  });

  test("with --yes, flags or no terminal the offer is not made, nothing waits, and no repo's mode changes", async () => {
    const before = withStore((store) => readSettings(store).repos);
    const prompts: string[] = [];
    for (const [flags, ask] of [[{ yes: true }, scripted(["2"], prompts)], [{}, null], [{ repo: "b", base: "main" }, null], [{ reviewMode: "truest", yes: true }, null]] as const) {
      output = [];
      await runOnboard(setupOptions(flags, ask));
      expect(output).not.toContain(OFFER);
      expect(withStore((store) => readSettings(store).repos)).toEqual(before);
    }
    expect(prompts).toEqual([]);
    // Input that ends at the offer leaves each repo's mode as it is.
    await runOnboard(setupOptions({}, scripted([""], prompts)));
    expect(withStore((store) => readSettings(store).repos)).toEqual(before);
  });
});
