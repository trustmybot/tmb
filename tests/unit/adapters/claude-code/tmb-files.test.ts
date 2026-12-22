// The `tmb_files` setting: whether tmb's agent and skill files show to git, and what the Human is told on the way back.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { applyTmbFiles, HOST_ADAPTERS, refreshTmbFiles } from "../../../../src/adapters/index.ts";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { appliedTmbFiles, openProjectStore, SettingError, tmbFilesChanged, validateSetting, writeSetting } from "../../../../src/engine/index.ts";
import { excludeLines, git, statusLines } from "../../../lib/git.ts";
import { BINARY, gitInit, project, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

/** A hand edit of config.toml, as the Human makes it. */
function setTmbFiles(value: string | null): void {
  mkdirSync(path.join(project, ".tmb"), { recursive: true });
  writeFileSync(path.join(project, ".tmb", "config.toml"), value === null ? "" : `tmb_files = "${value}"\n`);
}

/** A line added to the config file tmb wrote, as a hand edit adds it. */
function appendToConfig(line: string): void {
  const config = path.join(project, ".tmb", "config.toml");
  writeFileSync(config, `${readFileSync(config, "utf8")}${line}`);
}

function editConfig(from: string, to: string): void {
  const config = path.join(project, ".tmb", "config.toml");
  writeFileSync(config, readFileSync(config, "utf8").replace(from, to));
}

function projectSetUpForClaude(): void {
  gitInit(project);
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw new Error(opened.error.message);
  try {
    writeSetting(opened.store, { kind: "human" }, "host_roles", { [adapter.id]: "planner" });
  } finally {
    opened.store.close();
  }
  adapter.setup(project, BINARY);
}

const MACHINE_FILES = ["/.tmb/", "/.mcp.json", "/.claude/settings.local.json"];

describe("tmb_files", () => {
  test("unset and private leave git status empty with every file of tmb's", () => {
    gitInit(project);
    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual([]);
    gitInit(project);
    setTmbFiles("private");
    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual([]);
  });

  test("shared shows the agent and skill files to git, and still hides .tmb/ and the config and hooks files", () => {
    gitInit(project);
    setTmbFiles("shared");
    const lines = adapter.setup(project, BINARY);
    const status = statusLines(project);
    expect(status).toContain("?? .claude/agents/worker.md");
    expect(status.some((line) => line.startsWith("?? .claude/skills/"))).toBe(true);
    expect(status.filter((line) => /\.tmb\/|\.mcp\.json|settings\.local\.json/.test(line))).toEqual([]);
    expect(excludeLines(project)).toEqual(expect.arrayContaining(MACHINE_FILES));
    expect(excludeLines(project).filter((line) => line.startsWith("/.claude/agents/") || line.startsWith("/.claude/skills/"))).toEqual([]);
    expect(lines.join("\n")).not.toContain("git add");
    // tmb adds and commits nothing.
    expect(git(project, "diff", "--cached", "--name-only")).toBe("");
  });

  test("private to shared takes the earlier lines out, and shared to private puts them back", () => {
    projectSetUpForClaude();
    expect(excludeLines(project)).toContain("/.claude/agents/worker.md");

    appendToConfig('tmb_files = "shared"\n');
    const toShared = applyTmbFiles(project, HOST_ADAPTERS);
    expect(toShared.join("\n")).toContain("tmb_files is shared");
    expect(excludeLines(project)).not.toContain("/.claude/agents/worker.md");
    expect(statusLines(project)).toContain("?? .claude/agents/worker.md");

    editConfig('tmb_files = "shared"', 'tmb_files = "private"');
    const toPrivate = applyTmbFiles(project, HOST_ADAPTERS);
    expect(toPrivate.join("\n")).not.toContain("git rm");
    expect(statusLines(project)).toEqual([]);
  });

  test("back to private with committed files leaves them tracked, names them once with the git rm --cached command, and runs nothing", () => {
    projectSetUpForClaude();
    appendToConfig('tmb_files = "shared"\n');
    applyTmbFiles(project, HOST_ADAPTERS);
    git(project, "add", ".claude/agents/worker.md", ".claude/skills");
    git(project, "commit", "-q", "-m", "share tmb's files");
    const trackedBefore = git(project, "ls-files");

    editConfig('tmb_files = "shared"', 'tmb_files = "private"');
    const first = applyTmbFiles(project, HOST_ADAPTERS);
    const note = first.filter((line) => line.includes("git rm"));
    expect(note).toHaveLength(1);
    expect(note[0]).toContain("tmb_files is private again");
    expect(note[0]).toContain(".claude/agents/worker.md");
    expect(note[0]).toContain("git rm -r --cached -- ");
    expect(git(project, "ls-files")).toBe(trackedBefore);
    expect(git(project, "diff", "--cached", "--name-only")).toBe("");
    // Said once: the next refresh finds nothing to say.
    expect(applyTmbFiles(project, HOST_ADAPTERS).filter((line) => line.includes("git rm"))).toEqual([]);
  });

  test("a wrong value is refused as pr_merger's is, and the right ones are kept", () => {
    expect(() => validateSetting("tmb_files", "public")).toThrow(new SettingError('tmb_files must be private or shared, got "public"'));
    expect(validateSetting("tmb_files", "shared")).toBe("shared");
    expect(validateSetting("tmb_files", "private")).toBe("private");
  });

  test("config.toml shows the key with its two values above it", () => {
    gitInit(project);
    const opened = openProjectStore(project, { create: true });
    if (!opened.ok) throw new Error(opened.error.message);
    try {
      writeSetting(opened.store, { kind: "human" }, "tmb_files", "shared");
    } finally {
      opened.store.close();
    }
    expect(readFileSync(path.join(project, ".tmb", "config.toml"), "utf8")).toContain('# private | shared\ntmb_files = "shared"');
  });
});

describe("the refresh at a session start and after settings_set", () => {
  test("a hand edit is picked up in both directions, and an unchanged setting is a read of two small files", () => {
    projectSetUpForClaude();
    expect(refreshTmbFiles(project, HOST_ADAPTERS)).toEqual([]);
    expect(tmbFilesChanged(project)).toBe(false);

    appendToConfig('tmb_files = "shared"\n');
    expect(tmbFilesChanged(project)).toBe(true);
    expect(refreshTmbFiles(project, HOST_ADAPTERS).join("\n")).toContain("tmb_files is shared");
    expect(statusLines(project)).toContain("?? .claude/agents/worker.md");
    expect(appliedTmbFiles(project)).toBe("shared");
    expect(tmbFilesChanged(project)).toBe(false);
    expect(refreshTmbFiles(project, HOST_ADAPTERS)).toEqual([]);

    editConfig('tmb_files = "shared"', 'tmb_files = "private"');
    expect(tmbFilesChanged(project)).toBe(true);
    refreshTmbFiles(project, HOST_ADAPTERS);
    expect(statusLines(project)).toEqual([]);
    expect(tmbFilesChanged(project)).toBe(false);
  });

  test("a config file that does not read changes nothing in git's view", () => {
    projectSetUpForClaude();
    appendToConfig('tmb_files = "shared"\n');
    applyTmbFiles(project, HOST_ADAPTERS);
    appendToConfig("not toml [\n");
    expect(tmbFilesChanged(project)).toBe(false);
    expect(refreshTmbFiles(project, HOST_ADAPTERS)).toEqual([]);
    expect(statusLines(project)).toContain("?? .claude/agents/worker.md");
  });

  test("a setup that runs before the refresh, as a version refresh does, does not lose the line on tracked files", () => {
    projectSetUpForClaude();
    appendToConfig('tmb_files = "shared"\n');
    applyTmbFiles(project, HOST_ADAPTERS);
    git(project, "add", ".claude/agents/worker.md");
    git(project, "commit", "-q", "-m", "share one");
    editConfig('tmb_files = "shared"', 'tmb_files = "private"');
    adapter.setup(project, BINARY);
    expect(refreshTmbFiles(project, HOST_ADAPTERS).join("\n")).toContain("git rm -r --cached -- .claude/agents/worker.md");
  });

  test("applyTmbFiles puts the files in git's view for the hosts the project is set up for", () => {
    projectSetUpForClaude();
    appendToConfig('tmb_files = "shared"\n');
    applyTmbFiles(project, HOST_ADAPTERS);
    expect(statusLines(project)).toContain("?? .claude/agents/worker.md");
  });
});
