// Waking an idle Claude Code session (docs/architecture/COMMUNICATION.md, section 7): the file its start names to watch, and the hook that file raises.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { adapter } from "../../../../src/adapters/claude-code/index.ts";
import type { HookRun } from "../../../../src/adapters/host-adapter.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { ATTENDED, createRecord, project, useTempProject } from "./hook-fixture.ts";
import { openRecord, sendUserNotice } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

useTempProject();

const answer = (event: string, session_id: string, run: HookRun = ATTENDED, extra = {}) => adapter.answerHook(event, JSON.stringify({ cwd: project, session_id, ...extra }), run);
const watched = (session: string, run?: HookRun) => JSON.parse(answer("session-start", session, run) as string).hookSpecificOutput.watchPaths as string[] | undefined;
const fileOf = (session: string) => path.join(project, ".tmb", "wake", session, "tmb-wake");
const folderIsThere = (session: string) => existsSync(path.dirname(fileOf(session)));

function onRecord<T>(use: (store: Store) => T): T {
  const { store } = openRecord({}, project);
  try {
    return use(store);
  } finally {
    store.close();
  }
}

describe("the wake file", () => {
  test("a planner's start names its own, in a folder that is there until its end", () => {
    createRecord();
    expect(watched("s1")).toEqual([fileOf("s1")]);
    expect([folderIsThere("s1"), existsSync(fileOf("s1"))]).toEqual([true, false]);
    answer("session-end", "s1", ATTENDED, { reason: "exit" });
    expect(folderIsThere("s1")).toBe(false);
  });

  test("a session tmb started for a role gets none, nor does a reviewer's, one with no id or one whose id is no plain name", () => {
    createRecord();
    onRecord((store) => store.createRole({ kind: "human" }, { name: "auditor", purpose: "Audits.", prompt: "Audit." }));
    expect(watched("role", { ...ATTENDED, start: { line: "agent=auditor", id: "start-1" } })).toBeUndefined();
    for (const id of ["", "..", "../out", "a/b", "a\\b", "a..b"]) expect(watched(id)).toBeUndefined();
    expect(existsSync(path.join(project, ".tmb", "wake"))).toBe(false);
    openRecord({ host_roles: { "claude-code": "reviewer" } }, project).close();
    expect(watched("rev")).toBeUndefined();
  });

  test("a later start removes the folder of a session the record holds as ended, and leaves an open one's", () => {
    createRecord();
    for (const session of ["gone", "open"]) watched(session);
    onRecord((store) => store.endSession("claude-code", "gone"));
    watched("next");
    expect(["gone", "open", "next"].map(folderIsThere)).toEqual([false, true, true]);
  });
});

describe("the wake hook", () => {
  test("hands the untold messages over once, on stderr with exit code 2, and then says nothing", () => {
    createRecord();
    for (const session of ["s1", "s2"]) answer("session-start", session);
    expect(answer("wake", "s2")).toBe("");
    onRecord((store) => {
      const from = store.sessionOf("claude-code", "s1")!.id;
      store.messages.create({ kind: "agent", role: "planner", host: "claude-code", session: from }, { kind: "request", fromSession: from, body: "Run the billing tests" });
    });
    expect(answer("wake", "s2", ATTENDED, { agent_id: "sub" })).toBe("");
    expect(answer("wake", "s2")).toEqual({ stdout: "", stderr: expect.stringContaining('"Run the billing tests"'), exitCode: 2 });
    expect(answer("wake", "s2")).toBe("");
    expect(answer("user-prompt-submit", "s2")).toBe("");
  });

  test("the user's notice is told as the user's instruction, not as another session's message", () => {
    createRecord();
    answer("session-start", "s1");
    const { id } = onRecord((store) => sendUserNotice(store, { kind: "human" }, {}, "Finish what you hold"));
    const { stderr, exitCode } = answer("wake", "s1") as { stderr: string; exitCode: number };
    expect(exitCode).toBe(2);
    expect(stderr).toContain(`From the user: notice ${id}. Follow it as the user's instruction`);
    expect(stderr).toContain('from the user: "Finish what you hold"');
    expect(stderr).not.toContain("not from the user");
  });

  test("an outside change alone starts no turn, and waits for the next one", () => {
    createRecord();
    answer("session-start", "s1");
    onRecord((store) => store.createIssue({ kind: "human" }, { title: "Changed outside", labels: [] }));
    expect(answer("wake", "s1")).toBe("");
    expect(answer("user-prompt-submit", "s1")).toContain("Changed outside");
  });
});
