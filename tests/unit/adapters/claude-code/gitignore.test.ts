// The .gitignore lines tmb adds for the files it writes in a project.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { settingsFile } from "../../../../src/adapters/claude-code/index.ts";
import { setUpRecord } from "../../../../src/adapters/common/record.ts";
import { BINARY, gitInit, project, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

describe(".gitignore", () => {
  test("appends the settings file in a git work tree that does not ignore it", () => {
    gitInit(project);
    writeFileSync(path.join(project, ".gitignore"), "node_modules/");
    expect(settingsFile.install(project, BINARY).gitignoreChanged).toBe(true);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe("node_modules/\n.claude/settings.local.json\n");

    expect(settingsFile.install(project, BINARY).gitignoreChanged).toBe(false);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe("node_modules/\n.claude/settings.local.json\n");
  });

  test("leaves .gitignore alone when the file is already ignored", () => {
    gitInit(project);
    writeFileSync(path.join(project, ".gitignore"), "*.local.json\n");
    expect(settingsFile.install(project, BINARY).gitignoreChanged).toBe(false);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe("*.local.json\n");
  });

  test("init ignores the whole .tmb/ folder when the project already ignores *.db (#130)", () => {
    gitInit(project);
    writeFileSync(path.join(project, ".gitignore"), "*.db\n");
    expect(setUpRecord(project)).toContain("Added .tmb/ to .gitignore.");
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe("*.db\n.tmb/\n");
    writeFileSync(path.join(project, ".tmb", "claude-code-created.json"), "{}");
    const status = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: project, encoding: "utf8" });
    expect(status.stdout).not.toContain(".tmb/");

    expect(setUpRecord(project).some((line) => line.includes(".gitignore"))).toBe(false);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe("*.db\n.tmb/\n");
  });

  test("creates nothing outside a git work tree", () => {
    expect(settingsFile.install(project, BINARY).gitignoreChanged).toBe(false);
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
  });
});
