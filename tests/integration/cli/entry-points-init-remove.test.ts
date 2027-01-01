// The first entry point: init registers the tool server and is idempotent, and remove
// undoes it, keeping the record and every file the Human wrote. Run as separate processes.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { excludeLines } from "../../lib/git.ts";
import { privateTmbEntry, userConfigFile } from "../../lib/fake-host.ts";
import { CLI, human, newGitProject, openScratch, readJson, removeScratch, tmb, writeBaseBranch } from "./entry-points-harness.ts";

setDefaultTimeout(30_000);

beforeAll(openScratch);
afterAll(removeScratch);

describe("init and remove", () => {
  test("init creates the record, registers the tool server, and is idempotent; remove undoes it and keeps the rest", () => {
    const project = newGitProject();
    const mcpFile = path.join(project, ".mcp.json");
    const settingsFile = path.join(project, ".claude", "settings.local.json");
    const otherServer = { command: "other-server", args: ["--stdio"] };
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { other: otherServer } }, null, 2) + "\n");
    mkdirSync(path.dirname(settingsFile));
    const originalSettings = { permissions: { allow: ["Bash(ls:*)"] }, enabledMcpjsonServers: ["other"] };
    writeFileSync(settingsFile, JSON.stringify(originalSettings, null, 2) + "\n");

    tmb(["init"], project);
    writeBaseBranch(project);
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
    expect(readJson(mcpFile).mcpServers).toEqual({ other: otherServer });
    expect(privateTmbEntry(project)).toMatchObject({ command: process.execPath, args: [CLI, "mcp", "--host", "claude-code"] });
    const settings = readJson(settingsFile);
    expect(settings.permissions).toEqual(originalSettings.permissions);
    expect(settings.enabledMcpjsonServers).toEqual(["other"]);
    expect(settings.hooks.SessionStart).toEqual([["session-start-role"], ["session-start"], ["botob-enroll", 5]].map(([name, timeout]) =>
      ({ hooks: [{ type: "command", command: `"${process.execPath}" "${CLI}" hook ${name}`, ...(timeout === undefined ? {} : { timeout }) }] })));
    expect(settings.hooks.UserPromptSubmit).toEqual([["user-prompt-submit"], ["botob-enroll-prompt", 5], ["botob-posts", 12]].map(([name, timeout]) =>
      ({ hooks: [{ type: "command", command: `"${process.execPath}" "${CLI}" hook ${name}`, ...(timeout === undefined ? {} : { timeout }) }] })));
    // The Human made .mcp.json, so it stays tracked and gets no line; tmb's own files are kept out of git, with no .gitignore.
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
    expect(excludeLines(project)).toContain("/.claude/settings.local.json");
    expect(excludeLines(project)).not.toContain("/.mcp.json");

    const files = [userConfigFile(), mcpFile, settingsFile, path.join(project, ".git", "info", "exclude")];
    const before = files.map((file) => readFileSync(file, "utf8"));
    tmb(["init"], project);
    writeBaseBranch(project);
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);

    const removed = human(["remove", path.basename(project)], project);
    expect(readJson(mcpFile)).toEqual({ mcpServers: { other: otherServer } });
    expect(readJson(settingsFile)).toEqual(originalSettings);
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
    expect(removed.split("\n").filter((line) => line.startsWith("Kept the record"))).toHaveLength(1);
  });

  test("on a fresh project, remove deletes the files init created", () => {
    const project = newGitProject();
    tmb(["init"], project);
    writeBaseBranch(project);
    expect(existsSync(path.join(project, ".gitignore"))).toBe(false);
    expect(excludeLines(project)).toEqual(expect.arrayContaining(["/.tmb/", "/.claude/settings.local.json"]));
    human(["remove", path.basename(project)], project);
    expect(existsSync(path.join(project, ".mcp.json"))).toBe(false);
    expect(privateTmbEntry(project)).toBeUndefined();
    expect(existsSync(path.join(project, ".claude"))).toBe(false);
    expect(existsSync(path.join(project, ".tmb", "trajectory.db"))).toBe(true);
  });
});
