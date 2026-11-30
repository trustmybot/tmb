// tmb init and tmb onboard with fake host adapters: host choice, defaults, the questions and flags.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type HostAdapter, SUPPORTED_HOST_IDS } from "../../../src/adapters/index.ts";
import { type ModelAdvice, openProjectStore, readSettings, reviewModeChosenVia, SettingError, type Settings, SUBAGENT_ROLES, type SubagentRole, tiedProgram, TMB_EVENT_TYPES } from "../../../src/engine/index.ts";
import type { SettingChange } from "../../../src/engine/record/index.ts";
import { type Ask, runInit, runOnboard, SetupError, type SetupFlags, type SetupOptions } from "../../../src/cli/commands/setup.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let output: string[];
let setUpWith: string[];

beforeEach(() => {
  // Not a git work tree, so the base branch has no detected default unless a test makes one.
  project = mkdtempSync(path.join(tmpdir(), "tmb-setup-"));
  output = [];
  setUpWith = [];
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** A host adapter whose setup only creates the record, as every real one does first. */
function fakeHost(id: string, installed: boolean): HostAdapter {
  return {
    id,
    name: `Host ${id.toUpperCase()}`,
    command: `host-${id}`,
    reconnectToolServer: "restart the host",
    limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
    detect: () => ({ installed }),
    setup(projectDir) {
      setUpWith.push(id);
      const opened = openProjectStore(projectDir, { create: true });
      if (!opened.ok) throw opened.error;
      opened.store.close();
      return [`wired ${id}`];
    },
    remove: () => [],
    answerHook: () => "",
  };
}

const A = fakeHost("a", true);
const B = fakeHost("b", true);
const MISSING = fakeHost("c", false);

/** An asker that gives the scripted answers in turn, then ends input, keeping each prompt. */
function scripted(answers: (string | null)[]): Ask & { prompts: string[] } {
  const prompts: string[] = [];
  const ask = async (prompt: string) => {
    prompts.push(prompt);
    return answers.length > 0 ? answers.shift()! : null;
  };
  return Object.assign(ask, { prompts });
}

type RunOptions = {
  adapters?: HostAdapter[];
  flags?: SetupFlags;
  ask?: Ask | null;
  supportedHostIds?: string[];
  program?: { name: string; version: string };
  tmbCommand?: string[];
  colour?: boolean;
};

function optionsOf(options: RunOptions): SetupOptions {
  const adapters = options.adapters ?? [A];
  return {
    projectDir: project,
    tmbCommand: options.tmbCommand ?? ["tmb"],
    program: options.program,
    adapters,
    supportedHostIds: options.supportedHostIds ?? adapters.map((adapter) => adapter.id),
    flags: options.flags ?? {},
    ask: options.ask ?? null,
    out: (line) => output.push(line),
    colour: options.colour,
  };
}

const init = (options: RunOptions = {}) => runInit(optionsOf(options));
const onboard = (options: RunOptions = {}) => runOnboard(optionsOf(options));
/** init, then onboard with the same options, as the Human runs them on a fresh project. */
async function initAndOnboard(options: RunOptions = {}): Promise<void> {
  await init(options);
  await onboard(options);
}

/**
 * init, then onboard in a folder that is no longer a git work tree, so no base branch is detected:
 * init runs git init in a folder holding no repo, and git always names a branch.
 */
async function initAndOnboardOutsideGit(options: RunOptions = {}): Promise<void> {
  await init(options);
  rmSync(path.join(project, ".git"), { recursive: true, force: true });
  await onboard(options);
}

function record<T>(read: (settings: Settings, audit: SettingChange[]) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return read(readSettings(opened.store), opened.store.listSettingChanges());
  } finally {
    opened.store.close();
  }
}

const settings = () => record((current) => current);
const chosenVia = () => {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return reviewModeChosenVia(opened.store);
  } finally {
    opened.store.close();
  }
};

/** The prompts of a question with a default: one answer, the checks, the shared folders, and a further value of a list. */
const PICK_ONE = "Type a number, or press Enter for 1: ";
const PICK_CHECKS = "Type the numbers, separated by commas, or type another shell command, or press Enter for 1: ";
const PICK_FOLDERS = "Type the numbers, separated by commas, or type a folder's path inside the repo, or press Enter for 1: ";
const ANOTHER = "Type another, or its number, or press Enter to finish: ";
const TYPE_BRANCH = "Type another branch's name: ";
const NO_REVIEW_MODE_LINE =
  "No review mode is chosen, so no task starts yet: it is your choice, as it decides how many tokens the project uses. Run tmb onboard, or tmb onboard --review-mode <agile|truest>, on a terminal.";
const auditCount = () => record((_, audit) => audit.length);

describe("choosing the host", () => {
  test("with none installed, fails naming every supported host and writes nothing", async () => {
    await expect(init({ adapters: [MISSING, fakeHost("d", false)] })).rejects.toThrow(
      new SetupError("no supported host is installed; tmb supports Host C (c) and Host D (d). Install one, then run tmb init again."),
    );
    expect(readdirSync(project)).toEqual([]);
    expect(setUpWith).toEqual([]);
  });

  test("with one installed, says which and uses it", async () => {
    await init({ adapters: [MISSING, A] });
    expect(setUpWith).toEqual(["a"]);
    expect(output[0]).toBe("Found Host A, the one supported host installed; setting tmb up for it.");
    expect(settings().host).toBe("a");
  });

  test("with several installed, never asks: takes the stored host, else the first, and names --host", async () => {
    const ask = scripted(["2"]);
    await init({ adapters: [A, B], ask });
    expect(output[0]).toBe("Several hosts are installed (Host A and Host B); taking Host A. Pass --host to choose.");
    expect(ask.prompts).not.toContain("Which host should tmb use? [a] ");
    expect(settings().host).toBe("a");
    await init({ adapters: [A, B], flags: { host: "b" } });
    await init({ adapters: [A, B] });
    expect(setUpWith).toEqual(["a", "b", "b"]);
    expect(settings().host).toBe("b");
  });

  test("--host picks the host and refuses one unknown or not installed, before writing anything", async () => {
    await expect(init({ adapters: [A, MISSING], flags: { host: "zz" } })).rejects.toThrow(/unknown host 'zz'; tmb supports Host A \(a\) and Host C \(c\)/);
    await expect(init({ adapters: [A, MISSING], flags: { host: "c" } })).rejects.toThrow("Host C is not installed");
    expect(readdirSync(project)).toEqual([]);
    await init({ adapters: [A, B], flags: { host: "b" } });
    expect(setUpWith).toEqual(["b"]);
  });
});

describe("a host this release does not support yet", () => {
  test("is set up so it can be tried, with a warning first and last", async () => {
    const warning = "Warning: Host B is not supported yet in this release: tmb sets it up so you can try it, but nothing guarantees it works.";
    await init({ adapters: [A, B], flags: { host: "b" }, supportedHostIds: ["a"] });
    expect(output[1]).toBe(warning);
    expect(output.at(-1)).toBe(warning);
    output.length = 0;
    await init({ adapters: [A, B], flags: { host: "a" }, supportedHostIds: ["a"] });
    expect(output.join("\n")).not.toContain("Warning:");
  });

  test("in this release, only Claude Code is supported", () => {
    expect(SUPPORTED_HOST_IDS).toEqual(["claude-code"]);
  });
});

describe("tmb init", () => {
  test("with no terminal, asks nothing, sets only the host and its role, and ends saying how the settings get filled and that no task starts without a review mode", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await init({ flags: { base: "main", reviewMode: "truest", checks: ["x"] } });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    expect(output).toContain("Settings in the record:");
    expect(output.slice(-5)).toEqual([
      "tmb is set up for Host A. Next:",
      "  1. Run `host-a` in this folder.",
      "  2. Send `@bro`.",
      "The settings are still empty: base branch and checks; bro applies the ones it recommends. To set them yourself, run `tmb onboard`.",
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, bro asks you among its onboarding questions at the first session, or run `tmb onboard`; no task starts until it is set.",
    ]);
  });

  // trustmybot/tmb#162: init is non-interactive; the review mode is asked at onboarding.
  test("on a terminal too, asks nothing, not even the review mode, and leaves it to onboarding", async () => {
    const ask = scripted(["truest"]);
    await init({ ask });
    expect(ask.prompts).toEqual([]);
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: null, shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    expect(chosenVia()).toBeNull();
    expect(output.at(-1)).toContain("bro asks you among its onboarding questions at the first session");
  });

  test("names the channel's program in the onboard hint", async () => {
    await init({ program: { name: "tmb-dev", version: "1.0.0-dev.1" } });
    expect(output.at(-2)).toEndWith("To set them yourself, run `tmb-dev onboard`.");
    expect(output.at(-1)).toContain("or run `tmb-dev onboard`;");
  });

  test("paints the commands to run when colour is on, and only then", async () => {
    await init({ colour: true });
    const painted = output.slice(-5).join("\n");
    expect(painted).toContain("`\u001b[1m\u001b[36mhost-a\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36m@bro\u001b[39m\u001b[22m`");
    expect(painted).toContain("`\u001b[1m\u001b[36mtmb onboard\u001b[39m\u001b[22m`");
    output.length = 0;
    await init({ colour: false });
    expect(output.join("\n")).not.toContain("\u001b[");
  });

  test("keeps what onboard stored, and a re-run changes nothing", async () => {
    await init();
    await onboard({ flags: { base: "trunk", reviewMode: "truest", checks: ["make check"], role: "reviewer" } });
    expect(chosenVia()).toBe("onboard");
    const recorded = auditCount();
    output.length = 0;
    await init({ ask: scripted(["agile"]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "reviewer" }, base_branch: "trunk", review_mode: "truest", checks: ["make check"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    expect(auditCount()).toBe(recorded);
    expect(output).toContain("No setting changed, so nothing was recorded.");
    expect(output.slice(-3)).toEqual(["tmb is set up for Host A. Next:", "  1. Run `host-a` in this folder; it starts as the reviewer.", "To change the settings, run `tmb onboard`."]);
  });

  test("sets the role --role names, and a reviewer host leaves the settings to the planner's", async () => {
    await init({ flags: { role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer" });
    expect(output.at(-2)).toBe(
      "The settings are still empty: base branch and checks; the planner's host applies the ones it recommends at its first session. To set them yourself, run `tmb onboard`.",
    );
    expect(output.at(-1)).toBe(
      "No review mode is chosen yet: it is your choice, as it decides how many tokens the project uses. To choose it, run `tmb onboard`; no task starts until it is set.",
    );
  });

  test("refuses an unknown role before anything is written", async () => {
    await expect(init({ flags: { role: "boss" } })).rejects.toThrow(new SettingError('a host\'s role must be planner or reviewer, got "boss"'));
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
  });
});

describe("tmb onboard", () => {
  test("refuses a project init has not prepared, and writes nothing", async () => {
    await expect(onboard({ flags: { base: "main" } })).rejects.toThrow(new SetupError("tmb is not set up in this project; run tmb init first"));
    expect(readdirSync(project)).toEqual([]);
  });

  test("refuses a host init has not wired", async () => {
    await init();
    await expect(onboard({ adapters: [A, B], flags: { host: "b", role: "reviewer" } })).rejects.toThrow(
      new SetupError("Host B is not set up in this project; run tmb init --host b first"),
    );
  });

  test("changes a setting, and can be run twice", async () => {
    await init();
    const before = auditCount();
    // The base branch typed, Enter for the recommended review mode and for no checks, then input ends.
    await onboard({ ask: scripted(["release", "", ""]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: "agile", checks: [], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    // Three settings; the review mode's change names which way it was chosen.
    expect(auditCount()).toBe(before + 3);
    expect(chosenVia()).toBe("onboard");
    // Enter keeps the stored base branch; the stored mode is 1 now, so truest is 2; a typed check, and Enter to finish the list.
    await onboard({ ask: scripted(["", "2", "make test", ""]) });
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: "truest", checks: ["make test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    expect(auditCount()).toBe(before + 5);
  });

  test("sets the role of the host --host names, keeping the others'", async () => {
    await init({ adapters: [A, B], flags: { host: "a" } });
    await init({ adapters: [A, B], flags: { host: "b" } });
    await onboard({ adapters: [A, B], flags: { host: "a", role: "reviewer" } });
    expect(settings().host_roles).toEqual({ a: "reviewer", b: "planner" });
  });
});

describe("the questions", () => {
  test("without a terminal, take the defaults but never choose the review mode, and print each value stored", async () => {
    writeFileSync(path.join(project, "go.mod"), "module x\n");
    await initAndOnboardOutsideGit();
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: null, review_mode: null, checks: ["go test ./..."], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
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
    expect(output).toContain("How often should changes be reviewed?");
    expect(output).toContain("  2. Every task (truest): A review of every task before its push; more tokens, as every task is reviewed.");
    expect(output).toContain("tmb found: the command `cargo test`.");
    expect(output).toContain("  1. cargo test (recommended): A command the project's own files name. Recommended because the project already runs it.");
    expect(output).toContain("  2. All issues: Open and closed issues; a big repo with thousands of closed issues takes longer and makes a bigger record.");
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "trunk", review_mode: "agile", checks: ["cargo clippy", "cargo test"], shared_folders: ["target"], graph_resolution: null, repos: null, issue_sync: "all", role_models: null });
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
    const ask = scripted(["main", "strict", "9", "2", ""]);
    await initAndOnboard({ ask });
    expect(output).toContain("Answer with a number from the list, 1 to 2.");
    expect(output).toContain("9 is not a number in the list; the numbers are 1 to 2.");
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
});

/** A host that offers models for the worker and the reviewer, with made-up names, and keeps each set of role files it is asked to write. */
function modelHost(): HostAdapter & { written: SubagentRole[][] } {
  const advice: ModelAdvice = {
    choices: (role) =>
      role === "worker" || role === "reviewer"
        ? [
            { model: "model-a", effort: "mid", label: "Model A, mid effort", detail: "A fair pair for most work.", reason: "it suits this work" },
            { model: "model-b", label: "Model B", detail: "A cheaper model for light work." },
          ]
        : [],
    startOn: "Name the model on that one start.",
  };
  const written: SubagentRole[][] = [];
  return Object.assign(fakeHost("a", true), {
    recommendModels: advice,
    written,
    writeRoles(_projectDir: string, roles: readonly SubagentRole[]) {
      written.push([...roles]);
      return ["wrote the role files"];
    },
  });
}

const pairOf = (roles: SubagentRole[] | undefined, name: string) => {
  const role = roles?.find((entry) => entry.name === name);
  return role?.model === undefined ? null : role.effort === undefined ? role.model : `${role.model}:${role.effort}`;
};

describe("each role's model", () => {
  test("on a terminal, is asked after issue sync, Enter taking the host's recommended pair, and the role files are rewritten", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    // Enter for the branch, the mode, the checks, the folders and issue sync; Enter for the worker's model, the session's for the reviewer.
    const ask = scripted(["main", "", "", "", "", "", "3"]);
    await onboard({ adapters: [host], ask });
    const pickModel = "Type a number, or type a model's name as your host knows it, or a model's name, a colon and an effort, or press Enter for 1: ";
    expect(ask.prompts.slice(-2)).toEqual([pickModel, pickModel]);
    expect(output).toContain("Which model and effort should the worker run on?");
    expect(output).toContain("  3. Same as this session: No model of its own: it runs on whatever model and effort the session that starts it runs on, which may be the dearest one.");
    expect(settings().role_models).toEqual({ reviewer: { model: "session" }, worker: { model: "model-a", effort: "mid" } });
    expect(output).toContain("  role models: reviewer session, worker model-a:mid");
    expect(output).toContain("wrote the role files");
    expect(pairOf(host.written.at(-1), "worker")).toBe("model-a:mid");
    // The session's pair is stored as the role's own, so it runs on the session's model and effort, not its header's.
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("session");
  });

  test("a re-run offers the stored pair first, Enter keeps it, and the role files are left alone", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    await onboard({ adapters: [host], flags: { roleModels: ["worker=model-b", "reviewer=own-model:deep"], yes: true } });
    const writes = host.written.length;
    const ask = scripted(["", "", "", "", "", "", ""]);
    await onboard({ adapters: [host], ask, flags: { base: "main" } });
    expect(output).toContain("  1. Model B (stored now): A cheaper model for light work.");
    expect(output).toContain("  1. own-model, deep effort (stored now): The model you typed earlier.");
    expect(settings().role_models).toEqual({ worker: { model: "model-b" }, reviewer: { model: "own-model", effort: "deep" } });
    expect(host.written).toHaveLength(writes);
  });

  test("--role-model sets a role's pair without asking, <role>=session stores the session's, and the role files follow", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    const ask = scripted([]);
    await onboard({ adapters: [host], ask, flags: { roleModels: ["worker=model-a:mid", "reviewer=Model-X"], yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(settings().role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "Model-X" } });
    // A pair with no effort takes no effort, not the header's.
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("Model-X");
    await onboard({ adapters: [host], flags: { roleModels: ["reviewer=session"], yes: true } });
    expect(settings().role_models).toEqual({ worker: { model: "model-a", effort: "mid" }, reviewer: { model: "session" } });
    expect(pairOf(host.written.at(-1), "reviewer")).toBe("session");
    expect(pairOf(host.written.at(-1), "worker")).toBe("model-a:mid");
  });

  test("--yes and a run with no terminal leave the role models as they are", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    await onboard({ adapters: [host], flags: { yes: true } });
    await onboard({ adapters: [host] });
    expect(settings().role_models).toBeNull();
    await onboard({ adapters: [host], flags: { roleModels: ["worker=model-b"], yes: true } });
    const writes = host.written.length;
    await onboard({ adapters: [host], flags: { yes: true } });
    await onboard({ adapters: [host] });
    expect(settings().role_models).toEqual({ worker: { model: "model-b" } });
    expect(host.written).toHaveLength(writes);
  });

  test("--role-model refuses a flag with no role, an empty model, and a role that runs no subagent, storing nothing", async () => {
    const host = modelHost();
    await init({ adapters: [host] });
    const before = auditCount();
    await expect(onboard({ adapters: [host], flags: { roleModels: ["model-a"] } })).rejects.toThrow(SettingError);
    await expect(onboard({ adapters: [host], flags: { roleModels: ["worker=:mid"] } })).rejects.toThrow(SettingError);
    await expect(onboard({ adapters: [host], flags: { roleModels: ["planner=model-a"], base: "release", yes: true } })).rejects.toThrow(/not planner/);
    expect(auditCount()).toBe(before);
    expect(settings().base_branch).toBeNull();
  });
});

describe("flags", () => {
  test("answer their questions without asking and override the defaults; --yes takes the rest but not the review mode", async () => {
    writeFileSync(path.join(project, "go.mod"), "");
    await init();
    const ask = scripted([]);
    await onboard({ ask, flags: { base: "release", checks: ["make lint", "make test"], yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(output).toContain(
      "--yes was given, so each question takes its default, except the review mode, which is yours to choose, and issue sync and each role's model, which stay as they are; --role, --base, --review-mode, --issue-sync, --check, --shared-folder and --role-model set them.",
    );
    expect(settings()).toEqual({ host: "a", host_roles: { a: "planner" }, base_branch: "release", review_mode: null, checks: ["make lint", "make test"], shared_folders: null, graph_resolution: null, repos: null, issue_sync: null, role_models: null });
    expect(output.at(-1)).toBe(NO_REVIEW_MODE_LINE);

    // --review-mode with --yes sets it without a question, for scripts.
    await onboard({ ask, flags: { reviewMode: "truest", yes: true } });
    expect(ask.prompts).toEqual([]);
    expect(settings().review_mode).toBe("truest");
    expect(chosenVia()).toBe("onboard");
  });

  test("answer only their own question on a terminal", async () => {
    await init();
    const ask = scripted(["", ""]);
    await onboard({ ask, flags: { base: "main", reviewMode: "agile", role: "planner" } });
    // The checks, the shared folders and issue sync, whose end of input keeps it unset.
    expect(ask.prompts).toEqual([PICK_CHECKS, PICK_FOLDERS, PICK_ONE]);
    expect(settings().base_branch).toBe("main");
    expect(settings().issue_sync).toBeNull();
  });

  test("--issue-sync sets issue sync without asking, and an unknown value is refused", async () => {
    await init();
    const ask = scripted([""]);
    await onboard({ ask, flags: { base: "main", reviewMode: "agile", role: "planner", issueSync: "off" } });
    expect(ask.prompts).toEqual([PICK_CHECKS, PICK_FOLDERS]);
    expect(settings().issue_sync).toBe("off");
    await expect(onboard({ flags: { issueSync: "on" } })).rejects.toThrow(SettingError);
  });

  test("refuse an unknown review mode and a blank check before anything is written", async () => {
    await expect(onboard({ flags: { reviewMode: "strict" } })).rejects.toThrow(new SettingError('review mode must be agile or truest, got "strict"'));
    await expect(onboard({ flags: { checks: ["bun test", ""] } })).rejects.toThrow(SettingError);
    await expect(onboard({ flags: { base: " " } })).rejects.toThrow(SettingError);
    await expect(onboard({ flags: { role: "boss" } })).rejects.toThrow(SettingError);
    expect(setUpWith).toEqual([]);
    expect(existsSync(path.join(project, ".tmb"))).toBe(false);
  });
});
