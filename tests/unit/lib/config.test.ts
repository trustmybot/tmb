// The tests' helper that puts a project's settings in place writes `.tmb/config.toml` as tmb's own
// writer does, so tmb reads back every setting it was given and keeps the ones already there.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CONFIG_FILE_HEADER, configFilePath } from "../../../src/engine/workspace/index.ts";
import { readConfigFile } from "../../../src/engine/workspace/config-file.ts";
import { writeSettings } from "../../lib/config.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let projectDir: string;
let tmbDir: string;

beforeEach(() => {
  projectDir = mkdtempSync(path.join(tmpdir(), "tmb-test-config-"));
  tmbDir = path.join(projectDir, ".tmb");
});

afterEach(() => {
  rmSync(projectDir, { recursive: true, force: true });
});

describe("writeSettings", () => {
  test("writes every kind of setting, and readConfigFile reads each one back", () => {
    writeSettings(projectDir, {
      base_branch: "main",
      branching_strategy: "github-flow",
      checks: ["bun test", "bun run lint"],
      shared_folders: ["node_modules"],
      issue_sync: "off",
      repos: { app: { base_branch: "trunk", checks: ["make"], branching_strategy: "feature-branch" }, docs: { exempt: true } },
      role_models: { worker: { model: "sonnet", effort: "high" } },
    });
    const settings = readConfigFile(tmbDir);
    expect(settings.base_branch).toBe("main");
    expect(settings.branching_strategy).toBe("github-flow");
    expect(settings.checks).toEqual(["bun test", "bun run lint"]);
    expect(settings.shared_folders).toEqual(["node_modules"]);
    expect(settings.issue_sync).toBe("off");
    expect(settings.repos).toEqual({ app: { base_branch: "trunk", checks: ["make"], branching_strategy: "feature-branch" }, docs: { exempt: true } });
    expect(settings.role_models).toEqual({ worker: { model: "sonnet", effort: "high" } });
    expect(settings.host).toBeNull();
  });

  test("creates the record folder and starts the file with tmb's header line", () => {
    expect(existsSync(tmbDir)).toBe(false);
    writeSettings(projectDir, { branching_strategy: "feature-branch" });
    expect(readFileSync(configFilePath(tmbDir), "utf8").split("\n")[0]).toBe(CONFIG_FILE_HEADER);
  });

  test("keeps the settings already in the file, changes the given ones and takes out one given as null", () => {
    writeSettings(projectDir, { host: "claude-code", host_roles: { "claude-code": "planner" }, base_branch: "main", checks: ["true"] });
    writeSettings(projectDir, { base_branch: "release", checks: null });
    const settings = readConfigFile(tmbDir);
    expect(settings.host).toBe("claude-code");
    expect(settings.host_roles).toEqual({ "claude-code": "planner" });
    expect(settings.base_branch).toBe("release");
    expect(settings.checks).toBeNull();
  });

  test("an empty request leaves the settings as they are", () => {
    writeSettings(projectDir, { base_branch: "main" });
    writeSettings(projectDir, {});
    expect(readConfigFile(tmbDir).base_branch).toBe("main");
  });
});
