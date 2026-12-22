// The `.git/info/exclude` lines tmb adds for the files it writes in a project, and none in .gitignore.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import { setUpRecord } from "../../../../src/adapters/common/record.ts";
import { keepOutOfGit, releaseFromGit, SUBAGENT_ROLES } from "../../../../src/engine/index.ts";
import { excludeLines, git, statusLines } from "../../../lib/git.ts";
import { BINARY, gitInit, project, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

const gitignore = () => path.join(project, ".gitignore");

describe(".git/info/exclude", () => {
  test("a fresh init leaves git status empty and writes no .gitignore (the Human's own new files still show)", () => {
    gitInit(project);
    const lines = adapter.setup(project, BINARY);
    expect(lines.filter((line) => line.includes(".git/info/exclude"))).toHaveLength(1);
    expect(existsSync(gitignore())).toBe(false);
    expect(statusLines(project)).toEqual([]);

    mkdirSync(path.join(project, ".claude", "skills", "mine"), { recursive: true });
    writeFileSync(path.join(project, ".claude", "skills", "mine", "SKILL.md"), "mine\n");
    writeFileSync(path.join(project, ".claude", "agents", "mine.md"), "mine\n");
    expect(statusLines(project)).toEqual(["?? .claude/agents/mine.md", "?? .claude/skills/mine/SKILL.md"]);
  });

  test("leaves the .gitignore the Human wrote as it was, and adds no line for what it already ignores", () => {
    gitInit(project);
    writeFileSync(gitignore(), "*.local.json\n");
    adapter.setup(project, BINARY);
    expect(readFileSync(gitignore(), "utf8")).toBe("*.local.json\n");
    expect(excludeLines(project)).not.toContain("/.claude/settings.local.json");
    expect(excludeLines(project)).not.toContain("/.mcp.json");
  });

  test("keeps the whole .tmb/ folder out of git when the project already ignores *.db (#130)", () => {
    gitInit(project);
    writeFileSync(gitignore(), "*.db\n");
    adapter.setup(project, BINARY);
    expect(readFileSync(gitignore(), "utf8")).toBe("*.db\n");
    expect(excludeLines(project)).toContain("/.tmb/");
    writeFileSync(path.join(project, ".tmb", "claude-code-created.json"), "{}");
    expect(statusLines(project).filter((line) => line.includes(".tmb/"))).toEqual([]);
  });

  test("an earlier tmb's project, set up with .gitignore lines, gets the missing lines at the next setup and its .gitignore stays", () => {
    gitInit(project);
    adapter.setup(project, BINARY);
    writeFileSync(path.join(project, ".git", "info", "exclude"), "");
    writeFileSync(gitignore(), ".tmb/\n.mcp.json\n.claude/settings.local.json\n");
    expect(statusLines(project)).toContain("?? .claude/agents/worker.md");
    adapter.setup(project, BINARY);
    expect(statusLines(project)).toEqual(["?? .gitignore"]);
    expect(readFileSync(gitignore(), "utf8")).toBe(".tmb/\n.mcp.json\n.claude/settings.local.json\n");
  });

  test("a role change keeps its agent file out of git too, in one line", () => {
    gitInit(project);
    setUpRecord(project);
    const lines = adapter.writeRoles!(project, SUBAGENT_ROLES);
    expect(lines.filter((line) => line.includes(".git/info/exclude"))).toHaveLength(1);
    expect(excludeLines(project)).toEqual(expect.arrayContaining(["/.tmb/", "/.claude/agents/worker.md", "/.claude/agents/reviewer.md"]));
  });

  test("creates nothing outside a git work tree", () => {
    expect(adapter.setup(project, BINARY).filter((line) => line.includes("exclude"))).toEqual([]);
    expect(existsSync(gitignore())).toBe(false);
    expect(existsSync(path.join(project, ".git"))).toBe(false);
  });

  test("remove takes out the lines tmb added, keeps the Human's and the record's while the record stays", () => {
    gitInit(project);
    writeFileSync(path.join(project, ".git", "info", "exclude"), "/mine\n");
    adapter.setup(project, BINARY);
    adapter.remove(project);
    expect(excludeLines(project)).toEqual(["/mine", "/.tmb/"]);
  });

  test("a file git already tracks gets no line", () => {
    gitInit(project);
    mkdirSync(path.join(project, ".claude"), { recursive: true });
    writeFileSync(path.join(project, ".claude", "settings.local.json"), "{}");
    git(project, "add", "-A");
    adapter.setup(project, BINARY);
    expect(excludeLines(project)).not.toContain("/.claude/settings.local.json");
  });
});

describe("keepOutOfGit and releaseFromGit", () => {
  test("a project in a subfolder of its repo, a linked worktree and special characters get the line git reads", () => {
    gitInit(project);
    git(project, "commit", "--allow-empty", "-q", "-m", "first");
    const sub = path.join(project, "mono", "pk[g]");
    mkdirSync(sub, { recursive: true });
    expect(keepOutOfGit(sub, [{ path: "out dir", folder: true }, { path: ".tmb/x*.db" }])).toBe(2);
    expect(excludeLines(project)).toEqual(["/mono/pk\\[g]/out dir/", "/mono/pk\\[g]/.tmb/x\\*.db"]);
    expect(keepOutOfGit(sub, [{ path: "out dir", folder: true }])).toBe(0);

    const tree = mkdtempSync(path.join(project, "wt-"));
    git(project, "worktree", "add", "-q", "-b", "side", path.join(tree, "w"));
    expect(keepOutOfGit(path.join(tree, "w"), [{ path: "gen.txt" }])).toBe(1);
    expect(excludeLines(project)).toContain("/gen.txt");

    expect(releaseFromGit(sub, [{ path: "out dir", folder: true }, { path: ".tmb/x*.db" }])).toBe(2);
    expect(excludeLines(project)).toEqual(["/gen.txt"]);
  });
});
