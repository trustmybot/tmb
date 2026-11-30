// The .mcp.json file tmb registers its tool server in, and takes it out of again.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { toolServer } from "../../../../src/adapters/claude-code/index.ts";
import { serverEntry } from "../../../../src/adapters/claude-code/mcp-json.ts";
import { BINARY, BUN, EXE, gitInit, project, readJson, SOURCE, useTempProject } from "./adapter-fixture.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

useTempProject();

describe(".mcp.json", () => {
  test("a fresh project gets a file with the tmb server, which remove deletes again", () => {
    const result = toolServer.register(project, BINARY);
    expect(result).toMatchObject({ changed: true, created: true });
    expect(readJson(toolServer.path(project))).toEqual({ mcpServers: { tmb: { command: EXE, args: ["mcp", "--host", "claude-code"] } } });

    expect(toolServer.unregister(project)).toMatchObject({ removed: true, fileDeleted: true });
    expect(existsSync(toolServer.path(project))).toBe(false);
  });

  test("a source run registers Bun with the entry file before the arguments", () => {
    expect(serverEntry(SOURCE)).toEqual({ command: BUN, args: [SOURCE[1], "mcp", "--host", "claude-code"] });
  });

  test("merges into an existing file and never drops other servers; remove keeps the file", () => {
    const prior = { mcpServers: { other: { command: "other-server", args: ["--x"] } } };
    writeFileSync(toolServer.path(project), JSON.stringify(prior));

    expect(toolServer.register(project, BINARY)).toMatchObject({ changed: true, created: false });
    expect(readJson(toolServer.path(project))).toEqual({ mcpServers: { ...prior.mcpServers, tmb: serverEntry(BINARY) } });
    expect(toolServer.register(project, BINARY).changed).toBe(false);

    expect(toolServer.unregister(project)).toMatchObject({ removed: true, fileDeleted: false });
    expect(readJson(toolServer.path(project))).toEqual(prior);
  });

  test("keeps a file the Human made even when tmb's entry was its only server", () => {
    writeFileSync(toolServer.path(project), JSON.stringify({ mcpServers: {} }));
    toolServer.register(project, BINARY);
    expect(toolServer.unregister(project)).toMatchObject({ removed: true, fileDeleted: false });
    expect(readJson(toolServer.path(project))).toEqual({ mcpServers: {} });
  });

  test("ignores the file in git only when tmb created it", () => {
    gitInit(project);
    expect(toolServer.register(project, BINARY).gitignoreChanged).toBe(true);
    expect(readFileSync(path.join(project, ".gitignore"), "utf8")).toBe(".mcp.json\n");
    expect(toolServer.register(project, BINARY).gitignoreChanged).toBe(false);

    const other = mkdtempSync(path.join(project, "other-"));
    gitInit(other);
    writeFileSync(toolServer.path(other), "{}");
    expect(toolServer.register(other, BINARY).gitignoreChanged).toBe(false);
    expect(existsSync(path.join(other, ".gitignore"))).toBe(false);
  });

  test("refuses a file that is not a JSON object", () => {
    writeFileSync(toolServer.path(project), "[1]");
    expect(() => toolServer.register(project, BINARY)).toThrow();
    expect(readFileSync(toolServer.path(project), "utf8")).toBe("[1]");
  });
});
