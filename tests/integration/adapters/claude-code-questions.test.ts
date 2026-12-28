// Integration: the shared folders and joined answers of onboarding on Claude Code, from the tool server to its
// settings file, through the adapter's own question UI and worktree links.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { adapter } from "../../../src/adapters/claude-code/index.ts";
import { readSettings } from "../../../src/engine/index.ts";
import { ToolSession } from "../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../lib/record.ts";

setDefaultTimeout(30_000);

let project: string;
const settingsPath = () => path.join(project, ".claude", "settings.local.json");
const read = () => JSON.parse(readFileSync(settingsPath(), "utf8")) as Record<string, unknown>;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-claude-questions-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

describe("shared folders stored through a tool", () => {
  test("reach Claude Code's settings by either settings tool, and a call that stores none writes nothing", async () => {
    const opened = openCopiedProjectStore(project);
    if (!opened.ok) throw opened.error;
    const told: (readonly string[])[] = [];
    const none = undefined;
    const session = new ToolSession(project, "claude-code", false, none, (dir, folders) => (told.push(folders), adapter.shareFolders(dir, folders)), none, none, none, adapter.askHuman);
    const call = async (tool: string, input: Record<string, unknown>) => {
      const { isError, content } = await session.call(tool, { ...input, role: "planner" });
      const { text } = content[0] as { text: string };
      if (isError) throw new Error(text);
      return JSON.parse(text) as Record<string, unknown>;
    };
    try {
      await call("settings_answer", { answers: { checks: "make verify" } });
      expect(existsSync(settingsPath())).toBe(false);
      await call("settings_answer", { answers: { shared_folders: "node_modules" } });
      expect(read()).toEqual({ worktree: { symlinkDirectories: ["node_modules"] } });
      const refused = await call("settings_answer", { answers: { shared_folders: "a, node_modules, b", checks: "make verify (stored now), make lint" } });
      expect(refused).toMatchObject({ stored: ["Checks"], refused: [{ id: "shared_folders", why: expect.stringContaining("cannot be told apart") }] });
      expect(readSettings(opened.store)).toMatchObject({ checks: ["make verify", "make lint"], shared_folders: ["node_modules"] });
      await call("settings_answer", { answers: { shared_folders: "node_modules" } });
      expect(told).toEqual([["node_modules"]]);
      await call("settings_answer", { answers: { shared_folders: "node_modules (stored now), .venv" } });
      expect(read()).toEqual({ worktree: { symlinkDirectories: ["node_modules", ".venv"] } });
      await call("settings_set", { shared_folders: ["vendor"] });
      expect(read()).toEqual({ worktree: { symlinkDirectories: ["vendor"] } });
      await call("settings_answer", { answers: { shared_folders: "No shared folders" } });
      expect(told.at(-1)).toEqual([]);
      expect(existsSync(settingsPath())).toBe(false);
    } finally {
      session.close();
      opened.store.close();
    }
  });
});
