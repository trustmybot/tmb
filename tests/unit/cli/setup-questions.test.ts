// tmb onboard's questions and their defaults, and the program the project is tied to.
import { beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { type HostAdapter } from "../../../src/adapters/index.ts";
import { openProjectStore, tiedProgram } from "../../../src/engine/index.ts";
import { runOnboard } from "../../../src/cli/commands/setup.ts";
import { A, ANOTHER, auditCount, collectOutputIn, init, initAndOnboard, initAndOnboardOutsideGit, NO_REVIEW_MODE_LINE, optionsOf, PICK_CHECKS, PICK_FOLDERS, PICK_ONE, project, scripted, settings, setUpEachTest, TYPE_BRANCH } from "./setup-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

// Some tests here start the output afresh mid-test, so this file keeps its own.
let output: string[];
collectOutputIn(() => output);
beforeEach(() => {
  output = [];
});

describe("the questions", () => {
  test("without a terminal, take the defaults but never choose the review mode, and print each value stored", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await initAndOnboardOutsideGit();
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: ["go test ./..."], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null, labels: null });
    expect(output).toContain(
      "There is no terminal to ask on, so each question takes its default, except the review mode, which is yours to choose, and issue sync and each role's model, which stay as they are; --role, --base, --review-mode, --issue-sync, --check, --shared-folder and --role-model set them.",
    );
    expect(output).toContain("Settings in the record:");
    expect(output).toContain("  host: a");
    expect(output).toContain("  base branch: (not set)");
    expect(output).toContain("  review mode: (not set)");
    expect(output.at(-1)).toBe(NO_REVIEW_MODE_LINE);
    expect(output).toContain('  checks: "go test ./..."');
    expect(output).toContain("No base branch is set: this folder is not a git work tree. Run tmb onboard --base <branch> to set one.");
  });

  test("on a terminal, are asked one at a time as numbered choices, and the answers stored", async () => {
    writeFileSync(path.join(project, "Cargo.toml"), "");
    // A typed branch; Enter for the recommended mode; a typed check, the found one by its number, Enter to finish; a typed folder; issue sync by number.
    const ask = scripted(["trunk", "", "cargo clippy", "1", "", "target", "", "2"]);
    await initAndOnboardOutsideGit({ ask });
    expect(ask.prompts).toEqual([TYPE_BRANCH, PICK_ONE, PICK_CHECKS, ANOTHER, ANOTHER, PICK_FOLDERS, ANOTHER, PICK_ONE]);
    expect(output).toContain("Which workflow should tmb follow?");
    expect(output).toContain("  3. One per task: A branch per task, its pull request opened when the task's review passes. Every task is reviewed and gets its own small pull request. A review for every task uses more tokens.");
    expect(output).toContain("tmb found: the command `cargo test`.");
    expect(output).toContain("  1. cargo test (recommended): A command the project's own files name. Recommended because the project already runs it.");
    expect(output).toContain("  2. All issues: Your agents see closed issues too, with their past decisions. A repo with thousands of closed issues takes longer and makes a bigger record.");
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "trunk", review_mode: "agile", checks: ["cargo clippy", "cargo test"], shared_folders: ["target"], graph_resolution: null, repos: null, issue_sync: "all", role_models: null, labels: null });
  });

  // The role is no question: --role sets it, and it keeps its default or what is stored.
  test("never ask the role of the host's main agent", async () => {
    const ask = scripted(["main", "", "", "", ""]);
    await initAndOnboard({ ask });
    expect(ask.prompts.some((prompt) => /role/i.test(prompt))).toBe(false);
    expect(output.some((line) => line.includes("Role of"))).toBe(false);
    expect(settings().host_roles).toEqual({ a: "planner" });
  });

  test("with no detected base branch, asks again until it gets one", async () => {
    const ask = scripted(["", "  ", "main"]);
    await initAndOnboardOutsideGit({ ask });
    expect(ask.prompts.slice(0, 3)).toEqual(Array(3).fill(TYPE_BRANCH));
    expect(output).toContain("This question has no answer Enter takes.");
    expect(settings().base_branch).toBe("main");
  });

  test("refuse an answer that is no option, and ask again", async () => {
    // One per task is the workflow card's third preset.
    const ask = scripted(["main", "strict", "12", "3", ""]);
    await initAndOnboard({ ask });
    expect(output).toContain("Answer with a number from the list, 1 to 9.");
    expect(output).toContain("12 is not a number in the list; the numbers are 1 to 9.");
    expect(settings().review_mode).toBe("truest");
  });

  test("a shared folder outside the repo is refused, and asked again", async () => {
    const ask = scripted(["main", "", "", "../elsewhere", "", "node_modules", ""]);
    await initAndOnboard({ ask });
    expect(output.some((line) => line.startsWith("Shared folders: a shared folder is named by its path inside the repo"))).toBe(true);
    expect(settings().shared_folders).toEqual(["node_modules"]);
  });

  test("none clears the checks; Enter keeps what is stored", async () => {
    writeFileSync(path.join(project, "go.mod"), "");
    await initAndOnboard({ ask: scripted(["main", "", "none"]) });
    expect(settings().checks).toEqual([]);
    await initAndOnboard({ ask: scripted(["", "", ""]) });
    expect(output).toContain("  1. No checks (stored now): tmb accepts work without running anything, so nothing catches a broken change before the review.");
    expect(settings().checks).toEqual([]);
  });

  test("a re-run offers the stored answers first and, input ending at the first question, records nothing", async () => {
    writeFileSync(path.join(project, "go.mod"), "");
    await initAndOnboard({ flags: { base: "develop", reviewMode: "agile", checks: ["make check"] } });
    const recorded = auditCount();
    // Five settings, the review mode's naming which way it was chosen, and the program the project is tied to.
    expect(recorded).toBe(6);
    output = [];
    const ask = scripted([]);
    await initAndOnboard({ ask });
    expect(ask.prompts).toEqual(["Type a number, or type another branch's name, or press Enter for 1: "]);
    expect(output).toContain("  1. develop (stored now): The branch pull requests merge into today.");
    // Input ended at the first question: it and the rest take their defaults, and no later question is shown.
    expect(output).toContain("Input ended, so this question and the ones after it take their defaults; the ones only you may answer stay as they are.");
    expect(output.some((line) => line.includes("make check (stored now)"))).toBe(false);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(auditCount()).toBe(recorded);
  });

  // In a host's session there is no terminal: the planner asks the same questions on the host's cards.
  test("without a terminal inside a host's session, say in one line that the planner asks them", async () => {
    const inSession: HostAdapter = { ...A, askHuman: { layOut: () => [], readAnswers: () => ({}), inSession: (env) => env.IN_HOST_A === "1" } };
    const line = "This runs inside a Host A session, where the planner asks you these questions itself: ask it to.";
    await init({ adapters: [inSession] });
    await runOnboard({ ...optionsOf({ adapters: [inSession] }), env: { IN_HOST_A: "1" } });
    expect(output.filter((said) => said === line)).toHaveLength(1);
    expect(settings().review_mode).toBeNull();
    output = [];
    await runOnboard({ ...optionsOf({ adapters: [inSession] }), env: {} });
    expect(output).not.toContain(line);
  });
});

describe("the program the project is tied to (trustmybot/tmb#89)", () => {
  test("is the one whose init wired it, and moves only when another program's init runs; another version is recorded quietly", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.3" }, tmbCommand: ["/bin/tmb-dev"] });
    expect(output).toContain("This project runs tmb-dev: its hooks and tool server call /bin/tmb-dev.");
    const opened = openProjectStore(project, { create: false });
    if (!opened.ok) throw opened.error;
    try {
      expect(tiedProgram(opened.store)).toEqual({ program: "tmb-dev", version: "1.0.0-dev.3", command: ["/bin/tmb-dev"] });
    } finally {
      opened.store.close();
    }

    output = [];
    const before = auditCount();
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.4" }, tmbCommand: ["/bin/tmb-dev"] });
    expect(output.some((line) => line.startsWith("This project runs") || line.startsWith("Moved"))).toBe(false);
    // The record names the version that last wired the project, so a session start can tell when to refresh (trustmybot/tmb#128).
    expect(auditCount()).toBe(before + 1);
    const reopened = openProjectStore(project, { create: false });
    if (!reopened.ok) throw reopened.error;
    try {
      expect(tiedProgram(reopened.store)?.version).toBe("1.0.0-dev.4");
    } finally {
      reopened.store.close();
    }

    output = [];
    await init({ program: { name: "tmb", version: "1.0.0" }, tmbCommand: ["/bin/tmb"] });
    expect(output).toContain("Moved this project from tmb-dev 1.0.0-dev.4 to tmb 1.0.0.");
    expect(output).toContain("This project runs tmb: its hooks and tool server call /bin/tmb.");
  });

  test("onboard names the program the wiring calls, not the record's, in the line for another tool's push hook", async () => {
    const wired: HostAdapter = { ...A, wiredCommand: () => ["/opt/bin/tmb-rc"] };
    await init({ adapters: [wired], program: { name: "tmb-dev", version: "1.0.0-dev.3" }, tmbCommand: ["/bin/tmb-dev"] });
    writeFileSync(path.join(project, ".git", "hooks", "pre-push"), "#!/usr/bin/env python3\nprint('mine')\n", { mode: 0o755 });
    output = [];
    await runOnboard(optionsOf({ adapters: [wired], flags: { yes: true } }));
    const line = output.find((said) => said.startsWith("The push gate stays off in"));
    expect(line).toContain("`'tmb-rc' 'pre-push'");
  });
});
