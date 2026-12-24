// A role the project creates through the tool server is signed in the record as an agent extension
// (trustmybot/tmb#437): created as installed, kept as removed when the role is deleted, and marked
// broken when its agent file could not be written.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Store } from "../../../../src/engine/index.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { writeSettings } from "../../../lib/config.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let project: string;
let store: Store;
let session: ToolSession;
/** The error the agent-file listener throws, or null for a write that succeeds. */
let writeError: Error | null;
/** The lines the agent-file listener answers with, one for each host it could not write. */
let unwritten: string[];
/** How many times the server told the listener to rewrite the agent files. */
let rewrites: number;

const DESIGNER = { name: "designer", purpose: "Draws screens.", prompt: "You draw screens.", permissions: [] as string[] };

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-role-extensions-")));
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeError = null;
  unwritten = [];
  rewrites = 0;
  session = new ToolSession(project, "claude-code", false, undefined, undefined, () => {
    rewrites += 1;
    if (writeError !== null) throw writeError;
    return unwritten;
  });
});

afterEach(() => {
  session.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const agents = () => store.listExtensions({ kind: "agent" });

describe("team_role_create signs its agent", () => {
  test("writes one installed agent row with the role's name and a null source, signed by the caller", async () => {
    const created = await session.call("team_role_create", DESIGNER);
    expect(created.isError).toBeFalsy();
    const rows = agents();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "agent", name: "designer", source: null, state: "installed", attachments: [{ role: "designer" }] });
    expect(rows[0]!.createdBy).toMatchObject({ kind: "agent", role: "planner", host: "claude-code" });
  });

  test("a run whose runner names the created agent gets its extension id", async () => {
    await session.call("team_role_create", DESIGNER);
    const agent = store.findExtension("agent", "designer", null)!;
    const run = store.appendRun({ kind: "agent", role: "worker", host: "claude-code" }, { role: "worker", runner: "designer" });
    expect(store.getRun(run)!.extensionId).toBe(agent.id);
  });

  test.each([
    ["a reserved name", { ...DESIGNER, name: "worker" }],
    ["a bad name", { ...DESIGNER, name: "Designer!" }],
    ["a permission the planner does not hold", { ...DESIGNER, permissions: ["review.record"] }],
    ["a permission no role is granted", { ...DESIGNER, permissions: ["project.purge"] }],
  ])("a create refused for %s writes no row", async (_why, input) => {
    const refused = await session.call("team_role_create", input);
    expect(refused.isError).toBe(true);
    expect(agents()).toEqual([]);
  });

  test("a create refused for an existing role writes no second row", async () => {
    await session.call("team_role_create", DESIGNER);
    const before = agents();
    const refused = await session.call("team_role_create", DESIGNER);
    expect(refused.isError).toBe(true);
    expect(agents()).toEqual(before);
  });
});

describe("team_role_delete keeps its agent's row", () => {
  test("marks the row removed, and creating the role again sets that same row back to installed", async () => {
    await session.call("team_role_create", DESIGNER);
    const { id } = agents()[0]!;

    const deleted = await session.call("team_role_delete", { name: "designer" });
    expect(deleted.isError).toBeFalsy();
    expect(agents()).toEqual([expect.objectContaining({ id, state: "removed" })]);

    await session.call("team_role_create", DESIGNER);
    expect(agents()).toEqual([expect.objectContaining({ id, state: "installed" })]);
  });
});

describe("a failed agent-file write", () => {
  test("after team_role_create, the tool still succeeds and the agent row is broken with the error as detail", async () => {
    writeError = new Error("disk full");
    const created = await session.call("team_role_create", DESIGNER);
    expect(created.isError).toBeFalsy();
    const row = agents()[0]!;
    expect(row.state).toBe("broken");
    expect(store.history(row.id).at(-1)!.data).toEqual({ detail: "disk full", state: "broken" });
  });

  test("after team_role_change, the tool still succeeds and the changed role's agent row is broken", async () => {
    await session.call("team_role_create", DESIGNER);
    writeError = new Error("permission denied");
    const changed = await session.call("team_role_change", { for_role: "designer", permission: "issue.note", change: "grant" });
    expect(changed.isError).toBeFalsy();
    expect(agents()[0]).toMatchObject({ name: "designer", state: "broken" });
  });

  test("after team_role_change on a shipped role, nothing is marked", async () => {
    await session.call("team_role_create", DESIGNER);
    writeError = new Error("permission denied");
    const changed = await session.call("team_role_change", { for_role: "worker", permission: "task.abandon", change: "grant" });
    expect(changed.isError).toBeFalsy();
    expect(agents()[0]!.state).toBe("installed");
  });

  test("after team_role_delete, the row stays removed", async () => {
    await session.call("team_role_create", DESIGNER);
    writeError = new Error("disk full");
    const deleted = await session.call("team_role_delete", { name: "designer" });
    expect(deleted.isError).toBeFalsy();
    expect(agents()[0]!.state).toBe("removed");
  });
});

describe("a host whose agent files could not be written", () => {
  const OTHER_HOST = "the change is recorded, but Other Host's agent files were not rewritten: disk full.";
  const answerOf = (result: Awaited<ReturnType<ToolSession["call"]>>) => JSON.parse((result.content[0] as { text: string }).text) as { notes?: string[] };

  test("is named in the answer of a tool that still succeeds, and the created agent's row is broken with it", async () => {
    unwritten = [OTHER_HOST];
    const created = await session.call("team_role_create", DESIGNER);
    expect(created.isError).toBeFalsy();
    expect(answerOf(created).notes).toEqual([OTHER_HOST]);
    const row = agents()[0]!;
    expect(row.state).toBe("broken");
    expect(store.history(row.id).at(-1)!.data).toEqual({ detail: OTHER_HOST, state: "broken" });
  });

  test("a listener that throws is told in the answer too", async () => {
    writeError = new Error("disk full");
    const created = await session.call("team_role_create", DESIGNER);
    expect(created.isError).toBeFalsy();
    expect(answerOf(created).notes).toEqual(["the change is recorded, but the agent files were not rewritten: disk full"]);
  });

  test("every host written leaves the answer without notes", async () => {
    expect(answerOf(await session.call("team_role_create", DESIGNER)).notes).toBeUndefined();
  });
});

describe("a change of the settings that say where and on what a role runs", () => {
  beforeEach(() => writeSettings(project, { host_roles: { "claude-code": "planner", "host-b": "planner" } }));

  test("role_models for another host than the caller's rewrites the agent files", async () => {
    const set = await session.call("settings_set", { role_models: { "host-b": { worker: { model: "model-b" } } } });
    expect(set.isError).toBeFalsy();
    expect(rewrites).toBe(1);
    await session.call("settings_set", { role_models: { "host-b": { worker: { model: "model-b" } } } });
    expect(rewrites).toBe(1);
  });

  test("role_hosts rewrites the agent files, and a setting that names neither does not", async () => {
    const set = await session.call("settings_set", { role_hosts: { worker: "host-b" } });
    expect(set.isError).toBeFalsy();
    expect(rewrites).toBe(1);
    await session.call("settings_set", { shared_folders: ["node_modules"] });
    expect(rewrites).toBe(1);
  });
});
