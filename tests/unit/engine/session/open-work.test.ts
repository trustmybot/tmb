// A new session is told the open work in the record, and each extension whose wiring failed, so a
// broken install is never silent (trustmybot/tmb#468, TRAJECTORY.md `extensions` Edge case 1).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openProjectStore } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { OPEN_WORK_MAX, openWork } from "../../../../src/engine/session/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };

let project: string;
let store: Store;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "tmb-open-work-"));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("broken extensions at session start (trustmybot/tmb#468)", () => {
  test("lists each broken extension on its own line with its kind, name and source", () => {
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "tool_server", name: "db", source: "npm:db-mcp@2.1.0", broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    const removed = store.recordExtensionInstall({ kind: "host_plugin", name: "theme", source: null, broken: true }, HUMAN);
    store.markExtensionRemoved(removed.id, HUMAN);

    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toContain("Broken extensions");
    const lines = told.split("\n").filter((line) => /^- (agent|skill|tool_server|host_plugin) /.test(line));
    expect(lines).toEqual(["- agent designer (source written in the project)", "- tool_server db (source npm:db-mcp@2.1.0)"]);
  });

  test("says nothing of extensions when none is broken", () => {
    const none = openWork(store, OPEN_WORK_MAX);
    store.recordExtensionInstall({ kind: "agent", name: "designer", source: null }, HUMAN);
    const fixed = store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null, broken: true }, HUMAN);
    store.recordExtensionInstall({ kind: "skill", name: "lint-fix", source: null }, HUMAN);
    expect(store.getExtension(fixed.id)!.state).toBe("installed");
    const told = openWork(store, OPEN_WORK_MAX);
    expect(told).toBe(none);
    expect(told).not.toContain("xtension");
  });
});
