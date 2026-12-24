// What the record does with a change to a mirrored issue, by what the remote writer answers: the
// writer here is a stand-in, so no remote and no sync.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type RemoteIssueWriter, type Store, takeOutsideChanges, writeSetting } from "../../../../../src/engine/index.ts";
import type { RemoteIssueEdit, RemoteIssueState } from "../../../../../src/engine/tools/handlers/common.ts";
import { HandlerError, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";

let record: TestRecord;
let store: Store;

beforeEach(() => {
  record = openRecord();
  store = record.store;
});
afterEach(() => record.close());

const milestone = (remoteId: string, title: string) =>
  store.mirror.createMirrored(SYNCER, "milestone", { title, state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: remoteId, remote_url: `https://github.com/o/r/milestone/${remoteId}` });
const mirrored = () => store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1" });

/** A writer that takes every change, answering with the issue as it is after it, plus `held`. */
function taking(held: Partial<RemoteIssueState> = {}): { writer: RemoteIssueWriter; edits: RemoteIssueEdit[] } {
  const edits: RemoteIssueEdit[] = [];
  const writer: RemoteIssueWriter = async (_target, edit) => {
    edits.push(edit);
    const state = edit.state ?? "open";
    return {
      ok: true,
      issue: { title: edit.title ?? "From the remote", body: edit.body ?? "", state, stateReason: state === "closed" ? "completed" : null, status: null, statusCategory: null, milestoneRemoteId: edit.milestone?.remoteId ?? null, remoteUpdatedAt: "2026-12-01T00:00:00Z", ...held },
    };
  };
  return { writer, edits };
}

const run = (name: "issue_update" | "issue_note", actor: Actor, input: Record<string, unknown>, remoteIssues?: RemoteIssueWriter) =>
  OPERATIONS[name].run(store, actor, input, { projectDir: record.dir, remoteIssues });

async function refusal(call: unknown): Promise<HandlerError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal, but the change was made");
}

describe("a change to a mirrored issue's milestone", () => {
  test("goes to the writer by the milestone's remote id and is recorded by its row; removing it is told", async () => {
    milestone("M2", "Level 2");
    const id = mirrored();
    const { writer, edits } = taking();
    await run("issue_update", HUMAN, { id, milestone: "Level 2" }, writer);
    expect(edits[0]!.milestone).toEqual({ remoteId: "M2" });
    expect(store.getIssue(id)!.milestone).toBe("Level 2");
    takeOutsideChanges(store);
    await run("issue_update", HUMAN, { id, milestone: "" }, writer);
    expect(edits[1]!.milestone).toBeNull();
    expect(store.getIssue(id)!.milestone).toBeNull();
    expect(takeOutsideChanges(store)).toContain(": milestone removed, by the Human");
  });

  test("a milestone the record does not hold for that remote is refused before anything is sent", async () => {
    const id = mirrored();
    const { writer, edits } = taking();
    expect((await refusal(run("issue_update", HUMAN, { id, milestone: "Level 9" }, writer))).message).toContain('no milestone named "Level 9"');
    expect(edits).toEqual([]);
  });
});

describe("a change to a mirrored issue", () => {
  test("the remote does not take is refused, says why, and leaves the record unchanged", async () => {
    const id = mirrored();
    const before = store.history(id).length;
    const error = await refusal(run("issue_update", HUMAN, { id, state: "closed" }, async () => ({ ok: false, why: "the writer's reason" })));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("the writer's reason");
    expect(error.message).toContain("The record is unchanged.");
    expect(store.getIssue(id)!.state).toBe("open");
    expect(store.history(id)).toHaveLength(before);
  });

  test("with no way to the remote, or once the issue is gone from it, nothing is changed", async () => {
    const id = mirrored();
    expect((await refusal(run("issue_update", HUMAN, { id, state: "closed" }))).message).toContain("cannot reach the remote");
    store.mirror.updateMirrored(SYNCER, "issue", id, { remote_gone_at: "2026-11-27T00:00:00Z" });
    const { writer, edits } = taking();
    expect((await refusal(run("issue_update", HUMAN, { id, state: "closed" }, writer))).message).toContain("gone from the remote");
    expect(edits).toEqual([]);
    expect(store.getIssue(id)!.state).toBe("open");
  });

  test("answered with a status off tmb's list is recorded without it, and does not throw", async () => {
    const id = mirrored();
    await run("issue_update", HUMAN, { id, state: "closed" }, taking({ status: "shipped" }).writer);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ state: "closed", status: null });
  });

  test("a note or a decision stays local: nothing is sent", async () => {
    const id = mirrored();
    const { writer, edits } = taking();
    await run("issue_note", PLANNER, { issue_id: id, kind: "decision", body: "keep it local" }, writer);
    expect(edits).toEqual([]);
    expect(store.listComments(id).map((one) => one.kind)).toEqual(["decision"]);
  });
});

describe("a change to the body of a mirrored issue whose text lost its attribution line", () => {
  const LINE = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";
  const HUMAN_LINE = "Powered by [Trust My Bot](https://trustmy.bot)";
  const ACCOUNT = "Some-Account";
  // The account's login is matched whatever its case.
  beforeEach(() => writeSetting(store, HUMAN, "account", "some-account"));
  const own = () => taking({ author: ACCOUNT });
  const signed = () => {
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { body: "Goal", decided_by: "planner", agent_family: "Claude" });
    return id;
  };

  test("sends the line again, and records the body without it", async () => {
    const id = signed();
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: "A new goal" }, writer);
    expect(edits[0]!.body).toBe(`A new goal\n\n${LINE}`);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "A new goal", decided_by: "planner", agent_family: "Claude" });
  });

  test("sends one line when the new body already ends with one", async () => {
    const id = signed();
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: `A new goal\n\n${LINE}` }, writer);
    expect(edits[0]!.body).toBe(`A new goal\n\n${LINE}`);
    expect(store.getIssue(id)!.body).toBe("A new goal");
  });

  test("keeps the line the new body ends with, not the row's old one", async () => {
    const id = signed();
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: `A new goal\n\n${HUMAN_LINE}` }, writer);
    expect(edits[0]!.body).toBe(`A new goal\n\n${HUMAN_LINE}`);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "A new goal", decided_by: "human", agent_family: null });
  });

  test("records the line sent of a row that held none", async () => {
    const id = mirrored();
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: `A new goal\n\n${LINE}` }, writer);
    expect(edits[0]!.body).toBe(`A new goal\n\n${LINE}`);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "A new goal", decided_by: "planner", agent_family: "Claude" });
  });

  test("adds the row's line, as the account's own post takes it, to a body sent with none", async () => {
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { body: "Goal", decided_by: "human" });
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: "A new goal" }, writer);
    expect(edits[0]!.body).toBe(`A new goal\n\n${HUMAN_LINE}`);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "A new goal", decided_by: "human", agent_family: null });
  });

  test("of another user's issue that ends with a line stores it unchanged, with no author", async () => {
    const id = mirrored();
    const { writer, edits } = taking({ author: "someone-else" });
    const body = `A new goal\n\n${HUMAN_LINE}`;
    await run("issue_update", HUMAN, { id, body }, writer);
    expect(edits[0]!.body).toBe(body);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body, decided_by: null, agent_family: null });
  });

  test("that changes only the title sends no body", async () => {
    const id = signed();
    const { writer, edits } = taking({ author: ACCOUNT, body: `Goal\n\n${LINE}` });
    await run("issue_update", HUMAN, { id, title: "Renamed" }, writer);
    expect(edits[0]!.body).toBeUndefined();
    expect(store.getIssue(id)!.body).toBe("Goal");
  });
});

test("with no account set, an edit of a mirrored issue reads no line, adds none and writes no author", async () => {
  const line = "Powered by [Trust My Bot](https://trustmy.bot)";
  const id = mirrored();
  const { writer, edits } = taking({ author: "some-account" });
  await run("issue_update", HUMAN, { id, body: `A new goal\n\n${line}` }, writer);
  expect(edits[0]!.body).toBe(`A new goal\n\n${line}`);
  expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: `A new goal\n\n${line}`, decided_by: null, agent_family: null });
  store.mirror.updateMirrored(SYNCER, "issue", id, { decided_by: "human" });
  await run("issue_update", HUMAN, { id, body: "Another goal" }, writer);
  expect(edits[1]!.body).toBe("Another goal");
});

test("a change to a local issue is recorded only: nothing is sent", async () => {
  const id = store.createIssue(HUMAN, { title: "Mine" });
  const { writer, edits } = taking();
  await run("issue_update", HUMAN, { id, state: "closed", title: "Still mine" }, writer);
  expect(edits).toEqual([]);
  expect(store.getIssue(id)).toMatchObject({ state: "closed", title: "Still mine" });
});
