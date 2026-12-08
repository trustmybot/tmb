// A session-start refresh where one workspace repo's pre-push hook cannot be written does not
// claim success, and leaves the version untied so the next session start tries again (trustmybot/tmb#710).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter as claudeCode } from "../../../src/adapters/claude-code/index.ts";
import { HOST_ADAPTERS } from "../../../src/adapters/index.ts";
import { installPushGates, openProjectStore, PUSH_GATE_NOT_WRITTEN, tiedProgram, tieProgram, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { refreshProject } from "../../../src/cli/updates/refresh.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const COMMAND = [path.join(tmpdir(), "tmb bin", "tmb")];
const A = "1.0.0";
const B = "1.1.0";
const REPOS = { api: { base_branch: "main" }, web: { base_branch: "main" } };

let root: string;
let workspace: string;
const savedEnv = { XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, GIT_CONFIG_GLOBAL: process.env.GIT_CONFIG_GLOBAL, CLAUDE_PROJECT_DIR: process.env.CLAUDE_PROJECT_DIR };

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-refresh-gate-")));
  process.env.XDG_CONFIG_HOME = path.join(root, ".no-xdg");
  process.env.GIT_CONFIG_GLOBAL = path.join(root, ".no-gitconfig");
  delete process.env.CLAUDE_PROJECT_DIR;
  workspace = path.join(root, "work");
  mkdirSync(workspace);
  for (const name of Object.keys(REPOS)) expect(spawnSync("git", ["init", "-q", name], { cwd: workspace, timeout: 10_000 }).status).toBe(0);
  // What `tmb init` of A leaves in the workspace: the host's wiring, each repo's push hook, the tie, the host and the repos.
  claudeCode.setup(workspace, COMMAND);
  installPushGates(workspace, REPOS, COMMAND);
  withStore((store) => {
    tieProgram(store, HUMAN, { program: "tmb", version: A, command: COMMAND });
    writeSetting(store, HUMAN, "host", "claude-code");
    writeSetting(store, HUMAN, "host_roles", { "claude-code": "planner" });
    writeSetting(store, HUMAN, "repos", REPOS);
  });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function withStore<T>(use: (store: Store) => T): T {
  const opened = openProjectStore(workspace, { create: false });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    return use(opened.store);
  } finally {
    opened.store.close();
  }
}

const refresh = () => refreshProject({ projectDir: workspace, program: { name: "tmb", version: B }, tmbCommand: COMMAND, adapters: HOST_ADAPTERS });

/** Makes the repo's hook unwritable: a regular file where its hooks folder goes. */
function blockHooks(name: string): void {
  const hooks = path.join(workspace, name, ".git", "hooks");
  rmSync(hooks, { recursive: true, force: true });
  writeFileSync(hooks, "not a folder\n");
}

describe("a refresh where one workspace repo's pre-push hook cannot be written", () => {
  test("says the refresh could not finish, names the repo's folder and init, and does not say it refreshed", () => {
    blockHooks("web");
    const line = refresh()!;
    expect(line).toStartWith(`tmb could not finish refreshing this project's host files from tmb ${A} to ${B}: `);
    expect(line).toContain(`could not be written in ${path.join(workspace, "web")} (`);
    expect(line).not.toContain(path.join(workspace, "api"));
    expect(line).toEndWith("Run `tmb init` to wire it again.");
    expect(line).not.toContain("tmb refreshed");
  });

  test("leaves the old version in the record, so the next refresh tries again and, once the hook can be written, succeeds", () => {
    blockHooks("web");
    refresh();
    expect(withStore(tiedProgram)).toEqual({ program: "tmb", version: A, command: COMMAND });
    expect(refresh()).toStartWith("tmb could not finish refreshing");
    rmSync(path.join(workspace, "web", ".git", "hooks"));
    expect(refresh()).toStartWith(`tmb refreshed this project's host files from tmb ${A} to ${B}`);
    expect(withStore(tiedProgram)).toEqual({ program: "tmb", version: B, command: COMMAND });
  });

  test("a refresh where every hook is written says it refreshed and ties the new version", () => {
    expect(refresh()).toStartWith(`tmb refreshed this project's host files from tmb ${A} to ${B}: `);
    expect(withStore(tiedProgram)).toEqual({ program: "tmb", version: B, command: COMMAND });
  });
});

describe("PUSH_GATE_NOT_WRITTEN", () => {
  test("recognises the line it builds, with its folder and reason, and no other push gate line", () => {
    const line = PUSH_GATE_NOT_WRITTEN.line("/work/web", "ENOTDIR: not a directory (open)");
    expect(line).toBe("git's pre-push hook could not be written in /work/web (ENOTDIR: not a directory (open)), so the push gate there is off or still runs an older hook.");
    expect(PUSH_GATE_NOT_WRITTEN.parse(line)).toEqual({ dir: "/work/web", reason: "ENOTDIR: not a directory (open)" });
    expect(PUSH_GATE_NOT_WRITTEN.parse("git's pre-push hook /work/web/.git/hooks/pre-push already runs the push gate.")).toBeNull();
    expect(PUSH_GATE_NOT_WRITTEN.parse("Wrote git's pre-push hook /work/web/.git/hooks/pre-push: every push from this project asks tmb first.")).toBeNull();
  });
});
