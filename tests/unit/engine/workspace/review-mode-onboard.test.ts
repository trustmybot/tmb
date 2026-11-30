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

  const OFFER = "Should any repo be reviewed more or less often than the rest of the workspace?";

  test("on a terminal it asks the workspace's mode once, offers a mode per repo once, and on a yes asks each repo's own among that repo's questions", async () => {
    const prompts: string[] = [];
    output = [];
    // The workspace's mode, the offer, then per repo: base, checks, shared folders, its own mode. b has a mode of its
    // own, so yes is the offer's first choice. For a, truest is the third choice; b has truest of its own, stored and
    // so first, and the workspace's is its second.
    const answers = ["", "1", "", "", "", "3", "", "", "", "2"];
    await runOnboard(setupOptions({}, scripted(answers, prompts)));
    expect(output.filter((line) => line === "How often should changes be reviewed?")).toHaveLength(1);
    expect(output.filter((line) => line === OFFER)).toHaveLength(1);
    expect(output.indexOf("How often should changes be reviewed?")).toBeLessThan(output.indexOf(OFFER));
    expect(output.indexOf(OFFER)).toBeLessThan(output.findIndex((line) => line.startsWith("a base.")));
    expect(output).toContain("  1. Yes, ask me for each repo (stored now): tmb asks about each repo in turn, and each one keeps the workspace's answer or takes its own.");
    expect(output.filter((line) => line === "How often should changes in a be reviewed?")).toHaveLength(1);
    expect(output).toContain("  1. Same as the workspace (stored now, recommended): It follows the answer you gave for the whole workspace, now and when that changes. Recommended because one answer for every repo is the simplest to follow.");
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [], review_mode: "truest" }, b: { base_branch: "main", checks: [] } });
    // On a second run a's own mode is its first choice, and the workspace's takes it away again.
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "2", "", "", "", ""], prompts)));
    expect(output).toContain("  1. Every task (truest) (stored now): A review of every task before its push; more tokens, as every task is reviewed.");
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

  test("Enter at the offer is yes while a repo has a mode of its own, and Enter at each repo's own mode keeps what is stored", async () => {
    const prompts: string[] = [];
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "", "", "", "", ""], prompts)));
    expect(output.filter((line) => line.startsWith("How often should changes in "))).toHaveLength(2);
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [], review_mode: "truest" } });
  });

  test("answering no to the offer asks no repo's mode, and each repo follows the workspace's", async () => {
    const prompts: string[] = [];
    output = [];
    // The workspace's mode, no to the offer (its second choice while b has a mode of its own), then per repo: base, checks, shared folders; issue sync.
    await runOnboard(setupOptions({}, scripted(["", "2", "", "", "", "", "", "", ""], prompts)));
    expect(output.filter((line) => line === OFFER)).toHaveLength(1);
    expect(output.some((line) => line.startsWith("How often should changes in "))).toBe(false);
    expect(prompts).toHaveLength(9);
    expect(withStore((store) => readSettings(store).repos)).toEqual({ a: { base_branch: "dev", checks: [] }, b: { base_branch: "main", checks: [] } });
    // With no repo's own mode left, no is the offer's first choice, and Enter takes it.
    output = [];
    await runOnboard(setupOptions({}, scripted(["", "", "", "", "", "", "", "", ""], prompts)));
    expect(output).toContain("  1. No, one answer for every repo (stored now, recommended): Every repo follows the workspace's answer, and a repo that has its own now gives it up. Recommended because one answer for every repo is the simplest to follow.");
    expect(output.some((line) => line.startsWith("How often should changes in "))).toBe(false);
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
