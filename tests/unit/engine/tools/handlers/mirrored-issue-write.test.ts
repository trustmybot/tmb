// What the record does with a change to a mirrored issue, by what the remote writer answers: the
// writer here is a stand-in, so no remote and no sync.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { type RemoteIssueWriter, type Store, unsetSetting, writeSetting } from "../../../../../src/engine/index.ts";
import type { RemoteIssueConflict, RemoteIssueEdit, RemoteIssueState, RemoteIssueTarget } from "../../../../../src/engine/tools/handlers/common.ts";
import { ConflictError } from "../../../../../src/engine/tools/index.ts";
import { HandlerError, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import type { Actor } from "../../../../../src/engine/record/index.ts";
import { configFilePath, readSettings, type SyncSettings } from "../../../../../src/engine/workspace/index.ts";
import { takeOutsideChanges } from "../../../../lib/outside-changes.ts";
import { openRecord, type TestRecord } from "../../../../lib/record.ts";
import { sendCheck } from "../../../../lib/send-check.ts";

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
const SYNCED = "2026-11-30T00:00:00Z";
const mirrored = () => store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: SYNCED });

/** A writer that takes every change, answering with the issue as it is after it, plus `held`. */
function taking(held: Partial<RemoteIssueState> = {}): { writer: RemoteIssueWriter; edits: RemoteIssueEdit[] } {
  const edits: RemoteIssueEdit[] = [];
  const writer: RemoteIssueWriter = async (target, edit) => {
    edits.push(edit);
    const state = edit.state ?? "open";
    return {
      ok: true,
      remoteUpdatedAtBeforeWrite: target.remoteUpdatedAt ?? undefined,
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
    expect(takeOutsideChanges(store)).toContain(": milestone removed, by the user");
  });

  test.each([
    ["set", null, "Level 2", null, "milestone (it holds none)"],
    ["cleared", "M2", "", "M2", "milestone (it holds Level 2)"],
    ["set to another", "M2", "Level 3", "M2", "milestone (it holds Level 2)"],
  ] as const)("%s and dropped by GitHub is refused with what it holds, and its row says refused", async (_how, before, wanted, held, says) => {
    const rows = { M2: milestone("M2", "Level 2"), M3: milestone("M3", "Level 3") };
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { milestone_id: before === null ? null : rows[before] });
    const error = await refusal(run("issue_update", HUMAN, { id, milestone: wanted }, taking({ milestoneRemoteId: held }).writer));
    expect(error.message).toContain(`did not take the change to its ${says}`);
    expect(store.pendingChanges.list(id)).toMatchObject([{ field: "milestone", state: "refused" }]);
    expect(store.getIssue(id)!.milestone).toBe(held === null ? null : "Level 2");
  });

  test("a milestone the record does not hold for that remote is refused before anything is sent", async () => {
    const id = mirrored();
    const { writer, edits } = taking();
    expect((await refusal(run("issue_update", HUMAN, { id, milestone: "Level 9" }, writer))).message).toContain('no milestone named "Level 9"');
    expect(edits).toEqual([]);
  });
});

describe("a title, a body or a state GitHub answers without taking", () => {
  test.each([
    [{ title: "Mine" }, { title: "Theirs" }, "title (it holds another title)"],
    [{ body: "Mine" }, { body: "Theirs\nand more" }, "body (it holds another description)"],
    [{ state: "closed" }, { state: "open" }, "state (it holds open)"],
  ] as const)("%j is refused with what GitHub holds, which is recorded", async (change, held, says) => {
    const id = mirrored();
    const error = await refusal(run("issue_update", HUMAN, { id, ...change }, taking(held).writer));
    expect(error.message).toContain(`did not take the change to its ${says}; what it holds is recorded`);
    expect(store.pendingChanges.list(id)).toMatchObject([{ state: "refused" }]);
    expect(store.getIssue(id)).toMatchObject(held);
  });

  test("a text GitHub holds with other line endings, white space at its end or the account's attribution line is taken", async () => {
    const id = mirrored();
    const held = { title: "Mine", body: "One\r\nTwo\r\n\r\nPosted by Claude via [Trust My Bot](https://trustmy.bot)\r\n" };
    expect(await run("issue_update", HUMAN, { id, title: "Mine ", body: "One\nTwo\n" }, taking(held).writer)).toMatchObject({ changed: ["title", "body"] });
  });
});

describe("a change to a mirrored issue's priority", () => {
  const FIELDS = { Effort: "5", Priority: "High", projects: { Roadmap: { Priority: "P0" } } };
  /** A mirrored issue whose GitHub gave it these fields, and the priority the record took of them. */
  const prioritized = (fields: Record<string, unknown> | null = FIELDS, priority: string | null = "high") => {
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { priority, ...(fields === null ? {} : { fields }) });
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    return id;
  };
  const row = (id: string) => {
    const { title, priority, fields } = store.mirror.rowOf("issue", id)!;
    return { title, priority, fields: fields === null ? null : (JSON.parse(String(fields)) as unknown) };
  };
  const WHY = "GitHub's issue field Priority of o has no option \"low\", and tmb makes none: its options are High";
  /** A remote that took the call's other fields and not its priority. */
  const leaving = (left: { why: string; temporary?: true }, held: Partial<RemoteIssueState> = {}): RemoteIssueWriter => async (target, edit, beforeSend) => {
    beforeSend?.(sendCheck(target, edit));
    const answer = await taking({ fields: { Effort: "5", Priority: "High" }, ...held }).writer(target, edit);
    return { ...(answer as Extract<typeof answer, { ok: true }>), left: { field: "priority", ...left } };
  };
  const pending = (id: string) => store.pendingChanges.list(id).map(({ field, value, state, why, sendingUntil }) => ({ field, value, state, why, sendingUntil }));

  test("is sent with GitHub's value as its base, and recorded with the fields it stands in, in one event of the Human's", async () => {
    const id = prioritized();
    const targets: RemoteIssueTarget[] = [];
    const { writer, edits } = taking({ fields: { Effort: "8", Priority: "Low" } });
    const answer = await run("issue_update", HUMAN, { id, priority: "low" }, (target, edit) => (targets.push(target), writer(target, edit)));
    expect(answer).toMatchObject({ changed: ["priority"] });
    expect(edits).toEqual([{ priority: "low" } as RemoteIssueEdit]);
    expect(targets[0]!.base).toEqual({ priority: "high" });
    // Effort changed on GitHub too, which is the next sync's to bring in, under the name of whoever did it.
    expect(row(id)).toMatchObject({ priority: "low", fields: { ...FIELDS, Priority: "Low" } });
    expect(store.history(id).at(-1)).toMatchObject({ actor: HUMAN, data: { priority: "low", fields: { ...FIELDS, Priority: "Low" } } });
  });

  test("cleared goes as null, and takes the value alone out of its fields", async () => {
    const id = prioritized();
    const { writer, edits } = taking({ fields: { Effort: "5" } });
    await run("issue_update", HUMAN, { id, priority: "" }, writer);
    expect(edits[0]!.priority).toBeNull();
    const { Priority: _gone, ...others } = FIELDS;
    expect(row(id)).toMatchObject({ priority: null, fields: others });
  });

  test("one set in tmb before the issue was mirrored is not taken for GitHub's", async () => {
    for (const [fields, base] of [[{}, { priority: null }], [null, {}]] as const) {
      const id = prioritized(fields, "urgent");
      const targets: RemoteIssueTarget[] = [];
      await run("issue_update", HUMAN, { id, priority: "low" }, (target, edit) => (targets.push(target), taking({ fields: { Priority: "Low" } }).writer(target, edit)));
      expect(targets[0]!.base).toEqual(base);
      expect(row(id)).toMatchObject({ priority: "low", fields: { Priority: "Low" } });
      record.close();
      record = openRecord();
      store = record.store;
    }
  });

  test("the one set in tmb, set again, is sent where GitHub's was empty at the last read, and one GitHub holds is no change", async () => {
    const id = prioritized({}, "urgent");
    const { writer, edits } = taking({ fields: { Priority: "Urgent" } });
    expect(await run("issue_update", HUMAN, { id, priority: "urgent" }, writer)).toMatchObject({ changed: ["priority"] });
    expect(edits).toEqual([{ priority: "urgent" } as RemoteIssueEdit]);
    expect(row(id)).toMatchObject({ priority: "urgent", fields: { Priority: "Urgent" } });
    expect(await run("issue_update", HUMAN, { id, priority: "urgent" }, writer)).toMatchObject({ changed: [] });
    expect(edits).toHaveLength(1);
  });

  test("emptied is sent where GitHub held one at the last read, though the issue shows none", async () => {
    const id = prioritized(FIELDS, null);
    const { writer, edits } = taking({ fields: { Effort: "5" } });
    expect(await run("issue_update", HUMAN, { id, priority: "" }, writer)).toMatchObject({ changed: ["priority"] });
    expect(edits).toEqual([{ priority: null } as RemoteIssueEdit]);
  });

  test("set again to what the issue shows is refused by no setting, as where tmb sends no fields it is no change", async () => {
    const id = prioritized({}, "urgent");
    writeSetting(store, HUMAN, "sync", { issues: { direction: "pull" } });
    expect(await run("issue_update", HUMAN, { id, priority: "urgent" })).toMatchObject({ changed: [] });
  });

  test("the next sync finds the row as it left it, and the project's required fields count it", async () => {
    const id = prioritized({}, null);
    writeSetting(store, HUMAN, "required", { fields: ["Priority"] });
    expect(((await run("issue_update", HUMAN, { id, title: "T" }, taking().writer)) as { lacks?: string[] }).lacks).toEqual(["Priority"]);
    expect(await run("issue_update", HUMAN, { id, priority: "low" }, taking({ fields: { Priority: "Low" } }).writer)).not.toHaveProperty("lacks");
  });

  test("that could not be sent after the title was waits alone, and the answer says the title changed", async () => {
    const id = prioritized();
    const answer = await run("issue_update", HUMAN, { id, title: "New", priority: "low" }, leaving({ why: "GitHub could not be reached", temporary: true }));
    expect(answer).toMatchObject({ changed: ["title"], pending: [{ field: "priority", value: "low", base: "high", state: "waiting", why: "GitHub could not be reached" }] });
    expect(row(id)).toMatchObject({ title: "New", priority: "high", fields: FIELDS });
    expect(pending(id)).toEqual([{ field: "title", value: "New", state: "applied", why: null, sendingUntil: expect.any(String) }, { field: "priority", value: "low", state: "waiting", why: "GitHub could not be reached", sendingUntil: null }]);
  });

  test("that is refused after the title was made says both, records the title alone and leaves nothing to send", async () => {
    const id = prioritized();
    const other = store.createIssue(HUMAN, { title: "other" });
    const error = await refusal(run("issue_update", HUMAN, { id, title: "New", priority: "low", link: [{ kind: "blocked_by", target: other }] }, leaving({ why: WHY })));
    expect(error.code).toBe("refused");
    expect(error.message).toBe(`issue ${id} is mirrored from ${REMOTE}, and its priority was not changed: ${WHY}. The remote did take its title, which is recorded. Its links were not written.`);
    expect(row(id)).toMatchObject({ title: "New", priority: "high", fields: FIELDS });
    expect(pending(id)).toMatchObject([{ field: "title", state: "applied" }, { field: "priority", value: "low", state: "refused", why: WHY }]);
    expect(store.getIssue(id)!.links).toEqual([]);
  });

  test("an earlier change of it that waits stays when a new one is refused, free to be sent", async () => {
    const id = prioritized();
    await run("issue_update", HUMAN, { id, priority: "medium" }, async () => ({ ok: false, why: "GitHub could not be reached", temporary: true }));
    const error = await refusal(run("issue_update", HUMAN, { id, title: "New", priority: "low" }, leaving({ why: WHY })));
    expect(error.message).toContain("Your earlier change to its priority is kept and still waits.");
    expect(pending(id).filter(({ state }) => state === "waiting")).toEqual([{ field: "priority", value: "medium", state: "waiting", why: "GitHub could not be reached", sendingUntil: null }]);
  });

  test("left beside labels GitHub dropped is told with them, kept or refused", async () => {
    const id = prioritized();
    const dropped = { labels: ["theirs"] };
    const kept = await refusal(run("issue_update", HUMAN, { id, labels: ["area/tests"], priority: "low" }, leaving({ why: "GitHub could not be reached", temporary: true }, dropped)));
    expect(kept.message).toContain("did not take the change to its labels (it holds theirs)");
    expect(kept.message).toContain("Your change to its priority is kept, and the next sync sends it: GitHub could not be reached.");
    expect(pending(id)).toMatchObject([{ field: "labels", state: "refused", why: expect.stringContaining("holds theirs") }, { field: "priority", state: "waiting" }]);
    const refused = await refusal(run("issue_update", HUMAN, { id, labels: ["area/tests"], priority: "low" }, leaving({ why: WHY }, dropped)));
    expect(refused.message).toContain(`Its priority was not changed either: ${WHY}.`);
  });

  test("links refused once the title landed are told apart from the priority that waits", async () => {
    const id = prioritized();
    const other = store.createIssue(HUMAN, { title: "other" });
    const writer: RemoteIssueWriter = async (target, edit, beforeSend) => {
      // While the write was on its way, the opposite link was made.
      store.linkIssues(other, "blocked_by", id, HUMAN);
      return leaving({ why: "GitHub could not be reached", temporary: true })(target, edit, beforeSend);
    };
    const error = await refusal(run("issue_update", HUMAN, { id, title: "New", priority: "low", link: [{ kind: "blocked_by", target: other }] }, writer));
    expect(error.message).toContain(`The change to the title of issue ${id} already landed on ${REMOTE} and is recorded; the change to the priority of issue ${id} waits to be sent to ${REMOTE}; its links were not written.`);
  });

  test("an answer with no fields records no priority, and says so", async () => {
    const id = prioritized();
    const error = await refusal(run("issue_update", HUMAN, { id, priority: "low" }, taking().writer));
    expect(error.message).toContain("priority (its answer leaves it out, so the record keeps what it held)");
    expect(row(id)).toMatchObject({ priority: "high", fields: FIELDS });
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

describe("a change to a mirrored issue's labels, type or assignees", () => {
  const PUSHING = { direction: "bidirectional", push: ["fields"] } satisfies NonNullable<SyncSettings["issues"]>;
  const pushing = () => writeSetting(store, HUMAN, "sync", { issues: PUSHING });
  const CHANGES = [{ labels: ["area/tests"] }, { type: "Bug" }, { assignees: ["octocat"] }, { priority: "high" }] as const;
  /** A writer that takes these as asked, answering each list in the remote's own spelling and order. */
  const remoteTaking = () => taking({ labels: ["kind/bug", "area/billing"], type: "Bug", assignees: ["Octocat"], fields: { Priority: "High" } });

  test("with fields pushed goes to the writer, and the record holds what the remote answered", async () => {
    pushing();
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } }, kind: { labels: { "kind/bug": "A defect." } } } });
    const id = mirrored();
    const { writer, edits } = remoteTaking();
    const result = await run("issue_update", HUMAN, { id, labels: ["area/billing", "kind/bug"], type: "bug", assignees: ["octocat"] }, writer);
    expect(edits).toEqual([{ labels: ["area/billing", "kind/bug"], type: "bug", assignees: ["octocat"] }]);
    expect(store.getIssue(id)).toMatchObject({ labels: ["kind/bug", "area/billing"], type: "Bug", assignees: ["Octocat"] });
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ labels: '["kind/bug","area/billing"]', type: "Bug", assignees: '["Octocat"]', remote_updated_at: "2026-12-01T00:00:00Z" });
    expect((result as { changed: string[] }).changed).toEqual(["type", "labels", "assignees"]);
  });

  test("with fields pushed clears each of them, sending the empty list and no type", async () => {
    pushing();
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { labels: ["bug"], type: "Bug", assignees: ["octocat"] });
    const { writer, edits } = taking({ labels: [], type: null, assignees: [] });
    await run("issue_update", HUMAN, { id, labels: [], type: "", assignees: [] }, writer);
    expect(edits).toEqual([{ labels: [], type: null, assignees: [] }]);
    expect(store.getIssue(id)).toMatchObject({ labels: [], type: null, assignees: [] });
  });

  test("with fields pushed sends only the field that changed", async () => {
    pushing();
    const id = mirrored();
    const { writer, edits } = taking({ assignees: ["octocat"] });
    await run("issue_update", HUMAN, { id, assignees: ["octocat"], labels: [] }, writer);
    expect(edits).toEqual([{ assignees: ["octocat"] }]);
  });

  test("with fields pushed, a write the remote refuses or that fails says why and leaves the record unchanged", async () => {
    pushing();
    const id = mirrored();
    const before = store.history(id).length;
    for (const change of CHANGES) {
      const error = await refusal(run("issue_update", HUMAN, { id, ...change }, async () => ({ ok: false, why: "GitHub could not be reached; check the network and try again" })));
      expect(error.code).toBe("refused");
      expect(error.message).toContain("GitHub could not be reached");
      expect(error.message).toContain("The record is unchanged.");
    }
    expect(store.getIssue(id)).toMatchObject({ labels: [], type: null, assignees: [] });
    expect(store.history(id)).toHaveLength(before);
  });

  test("with fields pushed, a change the remote dropped is told, and the record holds what the remote holds", async () => {
    pushing();
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { labels: ["bug"] });
    const before = store.history(id).length;
    const error = await refusal(run("issue_update", HUMAN, { id, labels: [], assignees: ["octocat"] }, taking({ labels: ["bug"], assignees: [] }).writer));
    expect(error.message).toContain("did not take the change to its labels (it holds bug), assignees (it holds none)");
    expect(error.message).toContain("no push access");
    expect(store.getIssue(id)).toMatchObject({ labels: ["bug"], assignees: [] });
    expect(store.history(id)).toHaveLength(before);
  });

  test("with fields pushed, a dropped change in a call that carried links says the links were not written, and writes none", async () => {
    pushing();
    const id = mirrored();
    const other = store.createIssue(HUMAN, { title: "Mine" });
    const error = await refusal(run("issue_update", HUMAN, { id, assignees: ["octocat"], link: [{ kind: "blocked_by", target: other }] }, taking({ assignees: [] }).writer));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("did not take the change to its assignees (it holds none); what it holds is recorded; its links were not written.");
    expect(store.getIssue(id)!.links).toEqual([]);
    // With no link in the call, nothing is said of links.
    const alone = await refusal(run("issue_update", HUMAN, { id, assignees: ["octocat"] }, taking({ assignees: [] }).writer));
    expect(alone.message).toContain("(it holds none); what it holds is recorded. GitHub drops");
    expect(alone.message).not.toContain("links");
  });

  test("with fields pushed, an answer that leaves a field out claims nothing recorded for it, and the record keeps what it held", async () => {
    pushing();
    const id = mirrored();
    const other = store.createIssue(HUMAN, { title: "Mine" });
    store.mirror.updateMirrored(SYNCER, "issue", id, { labels: ["bug"], type: "Bug" });
    const before = store.history(id).length;
    // The stand-in writer names no labels, type or assignees unless told to.
    const none = await refusal(run("issue_update", HUMAN, { id, assignees: ["octocat"], type: "Feature", link: [{ kind: "blocked_by", target: other }] }, taking().writer));
    expect(none.message).toContain("did not take the change to its assignees (its answer leaves them out, so the record keeps what it held), type (its answer leaves it out, so the record keeps what it held); its links were not written. GitHub drops");
    expect(none.message).not.toContain("is recorded");
    expect(store.getIssue(id)).toMatchObject({ assignees: [], type: "Bug", links: [] });
    // One field answered and one left out: only the answered one is said to be recorded.
    const mixed = await refusal(run("issue_update", HUMAN, { id, type: "Feature", labels: [] }, taking({ labels: ["bug"] }).writer));
    expect(mixed.message).toContain("did not take the change to its labels (it holds bug), type (its answer leaves it out, so the record keeps what it held); what it holds of the labels is recorded. GitHub drops");
    expect(store.getIssue(id)).toMatchObject({ labels: ["bug"], type: "Bug" });
    expect(store.history(id)).toHaveLength(before);
  });

  test("with fields pushed, a label off the list in force is refused before anything is sent, and one the remote gave stays", async () => {
    pushing();
    writeSetting(store, HUMAN, "labels", { groups: { area: { labels: { "area/billing": "Billing." } } } });
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { labels: ["from-github"] });
    const { writer, edits } = taking({ labels: ["from-github", "area/billing"] });
    const error = await refusal(run("issue_update", HUMAN, { id, labels: ["from-github", "theme/regression"] }, writer));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("theme/regression");
    expect(edits).toEqual([]);
    expect(store.getIssue(id)!.labels).toEqual(["from-github"]);
    await run("issue_update", HUMAN, { id, labels: ["from-github", "area/billing"] }, writer);
    expect(edits).toEqual([{ labels: ["from-github", "area/billing"] }]);
  });

  test("under pull, set or left out, is refused naming both settings that allow it; nothing is sent and the record is unchanged", async () => {
    const id = mirrored();
    const before = store.history(id).length;
    const { writer, edits } = remoteTaking();
    const refusedEach = async () => {
      for (const change of [...CHANGES, { title: "Renamed", labels: ["bug"] }]) {
        const error = await refusal(run("issue_update", HUMAN, { id, ...change }, writer));
        expect(error.code).toBe("refused");
        expect(error.message).toContain('under sync.issues.direction = "pull"');
        expect(error.message).toContain('or set sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"] to change them from here');
        expect(error.message).toContain("The record is unchanged.");
      }
    };
    await refusedEach();
    writeSetting(store, HUMAN, "sync", { issues: { direction: "pull" } });
    await refusedEach();
    expect(edits).toEqual([]);
    expect(store.getIssue(id)).toMatchObject({ title: "From the remote", labels: [], type: null, assignees: [] });
    expect(store.history(id)).toHaveLength(before);
  });

  test("while sync is off, is refused naming sync.enabled, and what else is needed once it is on; nothing is sent", async () => {
    const id = mirrored();
    const { writer, edits } = remoteTaking();
    const cases = [
      [{ direction: "bidirectional", push: ["fields"] }, "set sync.enabled = true to change"],
      [{ direction: "bidirectional" }, 'set sync.enabled = true and sync.issues.push = ["fields"] to change'],
      [{}, 'set sync.enabled = true, sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"] to change'],
    ] as const;
    for (const [issues, needs] of cases) {
      writeSetting(store, HUMAN, "sync", { enabled: false, issues } as never);
      for (const change of CHANGES) {
        const error = await refusal(run("issue_update", HUMAN, { id, ...change }, writer));
        expect(error.code).toBe("refused");
        expect(error.message).toContain("while sync.enabled is false tmb does not write its");
        expect(error.message).toContain(needs);
      }
    }
    expect(edits).toEqual([]);
  });

  test("under bidirectional with push empty or left out, is refused naming push alone; nothing is sent and the record is unchanged", async () => {
    const id = mirrored();
    const before = store.history(id).length;
    const { writer, edits } = remoteTaking();
    for (const issues of [{ direction: "bidirectional" }, { direction: "bidirectional", push: [] }] as const) {
      writeSetting(store, HUMAN, "sync", { issues });
      for (const change of [...CHANGES, { title: "Renamed", labels: ["bug"] }]) {
        const error = await refusal(run("issue_update", HUMAN, { id, ...change }, writer));
        expect(error.code).toBe("refused");
        expect(error.message).toContain('while sync.issues.push does not hold "fields"');
        expect(error.message).toContain('or set sync.issues.push = ["fields"] to change them from here. The record is unchanged.');
        expect(error.message).not.toContain("sync.issues.direction");
      }
    }
    expect(edits).toEqual([]);
    expect(store.getIssue(id)).toMatchObject({ title: "From the remote", labels: [], type: null, assignees: [] });
    expect(store.history(id)).toHaveLength(before);
  });

  test("an agent's change is refused under both directions, fields pushed or not, and nothing is sent", async () => {
    const id = mirrored();
    const { writer, edits } = remoteTaking();
    for (const issues of [{ direction: "pull" }, { direction: "bidirectional" }, PUSHING] as const) {
      writeSetting(store, HUMAN, "sync", { issues });
      for (const change of [...CHANGES, { title: "Renamed" }]) {
        const error = await refusal(run("issue_update", PLANNER, { id, ...change }, writer));
        expect(error.message).toContain(`lives on ${REMOTE}`);
        expect(error.message).toContain("nothing was written");
      }
    }
    expect(edits).toEqual([]);
  });

  test("a title, a state and a milestone are sent the same under both directions, fields pushed or not", async () => {
    milestone("M2", "Level 2");
    const sent: RemoteIssueEdit[][] = [];
    for (const issues of [{ direction: "pull" }, { direction: "bidirectional" }, PUSHING] as const) {
      writeSetting(store, HUMAN, "sync", { issues });
      const id = store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: `I-${sent.length}`, remote_url: `https://github.com/o/r/issues/${sent.length}` });
      const { writer, edits } = taking();
      await run("issue_update", HUMAN, { id, title: "Renamed", body: "New text", state: "closed", milestone: "Level 2" }, writer);
      expect(store.getIssue(id)).toMatchObject({ title: "Renamed", body: "New text", state: "closed", milestone: "Level 2" });
      sent.push(edits);
    }
    expect(sent[1]).toEqual(sent[0]!);
    expect(sent[2]).toEqual(sent[0]!);
    expect(sent[0]).toHaveLength(1);
  });

  test("with fields pushed, a note, a decision and a local issue are still not sent", async () => {
    pushing();
    const id = mirrored();
    const local = store.createIssue(HUMAN, { title: "Mine" });
    const { writer, edits } = taking();
    await run("issue_note", HUMAN, { issue_id: id, kind: "note", body: "kept here" }, writer);
    await run("issue_note", PLANNER, { issue_id: id, kind: "decision", body: "kept here too" }, writer);
    await run("issue_update", HUMAN, { id: local, assignees: ["octocat"], type: "bug" }, writer);
    expect(edits).toEqual([]);
    expect(store.getIssue(local)).toMatchObject({ assignees: ["octocat"], type: "bug" });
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

  test("with attribution false sends no line, the row's or its own, and the record keeps the row's", async () => {
    writeSetting(store, HUMAN, "attribution", false);
    const id = signed();
    const { writer, edits } = own();
    await run("issue_update", HUMAN, { id, body: "A new goal" }, writer);
    await run("issue_update", HUMAN, { id, body: `Another goal\n\n${HUMAN_LINE}` }, writer);
    expect(edits.map(({ body }) => body)).toEqual(["A new goal", "Another goal"]);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "Another goal", decided_by: "planner", agent_family: "Claude" });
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

describe("a change to a mirrored issue compared with the remote", () => {
  const LINE = "Posted by Claude via [Trust My Bot](https://trustmy.bot)";
  const conflict = (field: RemoteIssueConflict["field"], theirs: RemoteIssueConflict["theirs"], more: Partial<RemoteIssueConflict> = {}): RemoteIssueConflict => ({ field, theirs, changedAt: "2026-12-01T10:00:00Z", changedBy: null, token: `token-${field}`, ...more });
  const conflicting = (...conflicts: RemoteIssueConflict[]): RemoteIssueWriter => async () => ({ ok: false, why: "not shown", conflicts });

  /** The target the writer is given for a change. */
  async function targetOf(id: string, change: Record<string, unknown>): Promise<RemoteIssueTarget> {
    let given: RemoteIssueTarget | undefined;
    await refusal(run("issue_update", HUMAN, { id, ...change }, async (target) => ((given = target), { ok: false, why: "only asked" })));
    return given!;
  }

  test("gives the writer what the record holds of each edited field and no other, and the tokens", async () => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    writeSetting(store, HUMAN, "account", "Some-Account");
    milestone("M2", "Level 2");
    const id = mirrored();
    store.mirror.updateMirrored(SYNCER, "issue", id, { body: "Goal", decided_by: "planner", agent_family: "Claude", status: "Building", labels: ["bug"], assignees: ["ann"], type: "Bug", milestone_id: store.mirror.findMirrored("milestone", "M2")!.id });
    const target = await targetOf(id, { title: "New", body: "New", status: "todo", milestone: "", labels: [], assignees: [], type: "", replace_remote: { title: "t" } });
    expect(target).toMatchObject({ remoteUpdatedAt: SYNCED, base: { title: "From the remote", body: "Goal", state: { state: "open", status: "Building" }, milestone: "M2", labels: ["bug"], assignees: ["ann"], type: "Bug" }, shown: { title: "t" } });
    expect([...target.logins!]).toEqual(["some-account"]);
    expect((await targetOf(id, { title: "New" })).base).toEqual({ title: "From the remote" });
  });

  test("gives nothing for a row whose remote time was never read, and none for a field an older sync did not store", async () => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    const id = mirrored();
    expect((await targetOf(id, { labels: ["area/tests"], type: "Bug", status: "todo" })).base).toEqual({ labels: [], type: null, state: { state: "open", status: null } });
    const never = store.mirror.createMirrored(SYNCER, "issue", { title: "Old", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, "."), remote: REMOTE, remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" });
    expect(await targetOf(never, { title: "New" })).toMatchObject({ remoteUpdatedAt: null, base: {} });
  });

  test("a conflict is refused naming both values, when and by whom, and how to keep one's own, as text and as data; the issue's row is unchanged, links neither", async () => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    const id = mirrored();
    const other = store.createIssue(HUMAN, { title: "Mine" });
    const before = store.history(id).length;
    const long = `First line\nsecond line`;
    const error = await refusal(
      run(
        "issue_update",
        HUMAN,
        { id, title: "Mine", body: long, assignees: ["ann", "bo"], link: [{ kind: "parent", target: other }] },
        conflicting(conflict("title", "Theirs", { changedBy: "cy" }), conflict("body", "x".repeat(300)), conflict("assignees", [])),
      ),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe("refused");
    expect(error.message).toBe(
      [
        `issue ${id} is mirrored from github.com/o/r and was not changed: it would replace a value on GitHub that the record had not read, so nothing was sent. The issue in the record is unchanged, and your change is kept as pending until you answer.`,
        `- title: yours is "Mine"; GitHub's is "Theirs", changed at 2026-12-01T10:00:00Z by cy.`,
        `- body: yours is "First line"... (22 characters); GitHub's is "${"x".repeat(100)}"... (300 characters), changed at 2026-12-01T10:00:00Z or before, GitHub does not say by whom.`,
        `- assignees: yours is "ann", "bo"; GitHub's is none, changed at 2026-12-01T10:00:00Z or before, GitHub does not say by whom.`,
        "Its links were not written.",
        `To keep GitHub's, pass take_remote ["title","body","assignees"]: your change is dropped, and the next sync brings GitHub's in. To keep yours, make the same change again with replace_remote {"title":"token-title","body":"token-body","assignees":"token-assignees"}: it replaces the value shown here, and asks again if GitHub's changed since.`,
      ].join("\n"),
    );
    expect((error as ConflictError).conflicts[0]).toEqual({ field: "title", mine: "Mine", theirs: "Theirs", changedAt: "2026-12-01T10:00:00Z", changedBy: "cy", token: "token-title" });
    expect((error as ConflictError).conflicts[1]).toMatchObject({ mine: long, theirs: "x".repeat(300) });
    expect(store.history(id)).toHaveLength(before);
    expect(store.getIssue(id)!.links).toEqual([]);
  });

  test("a new conflict beside a token already given names both tokens, so the next try carries them", async () => {
    const id = mirrored();
    const { message } = await refusal(run("issue_update", HUMAN, { id, title: "Mine", body: "Mine", replace_remote: { title: "kept" } }, conflicting(conflict("body", "Theirs"))));
    expect(message).toContain('replace_remote {"title":"kept","body":"token-body"}');
  });

  test("a status and a milestone are named as the person asked for them", async () => {
    milestone("M2", "Level 2");
    const id = mirrored();
    const error = await refusal(run("issue_update", HUMAN, { id, status: "todo", milestone: "Level 2" }, conflicting(conflict("state", { state: "open", status: "Building" }), conflict("milestone", null))));
    expect((error as ConflictError).conflicts.map(({ mine, theirs }) => [mine, theirs])).toEqual([[{ state: "open", status: "todo" }, { state: "open", status: "Building" }], ["Level 2", null]]);
  });

  test("the row's remote time moves only when nothing on the remote was unread before the write", async () => {
    const id = mirrored();
    const answering = (before: string): RemoteIssueWriter => async (target, edit) => ({ ...(await taking().writer(target, edit)), remoteUpdatedAtBeforeWrite: before }) as never;
    await run("issue_update", HUMAN, { id, title: "One" }, answering("2026-11-30T12:00:00Z"));
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ title: "One", remote_updated_at: SYNCED });
    await run("issue_update", HUMAN, { id, title: "Two" }, answering(SYNCED));
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ title: "Two", remote_updated_at: "2026-12-01T00:00:00Z" });
  });

  test("an agent's change is refused with or without replace_remote, and nothing is asked of the remote", async () => {
    const id = mirrored();
    const { writer, edits } = taking();
    for (const more of [{}, { replace_remote: { title: "token-title" } }]) {
      expect((await refusal(run("issue_update", PLANNER, { id, title: "Mine", ...more }, writer))).message).toContain(`lives on ${REMOTE}`);
    }
    expect((await refusal(run("issue_update", PLANNER, { id, replace_remote: { title: "token-title" } }, writer))).code).toBe("invalid_input");
    expect(edits).toEqual([]);
    expect(store.getIssue(id)!.title).toBe("From the remote");
  });

  test("a body the remote already held as asked is recorded as a sync would, without its attribution line", async () => {
    writeSetting(store, HUMAN, "account", "some-account");
    const id = mirrored();
    await run("issue_update", HUMAN, { id, body: "Theirs too" }, taking({ author: "some-account", body: `Theirs too\n\n${LINE}` }).writer);
    expect(store.mirror.rowOf("issue", id)).toMatchObject({ body: "Theirs too", decided_by: "planner" });
  });
});

test("a change to a local issue is recorded only: nothing is sent", async () => {
  const id = store.createIssue(HUMAN, { title: "Mine" });
  const { writer, edits } = taking();
  await run("issue_update", HUMAN, { id, state: "closed", title: "Still mine" }, writer);
  expect(edits).toEqual([]);
  expect(store.getIssue(id)).toMatchObject({ state: "closed", title: "Still mine" });
});

test("a single-repo project whose repository was renamed on GitHub sends a field by its own settings, as before", async () => {
  spawnSync("git", ["init", "-q", record.dir]);
  spawnSync("git", ["-C", record.dir, "remote", "add", "origin", "https://github.com/o/oldname.git"]);
  writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
  const id = mirrored();
  const { writer, edits } = taking({ assignees: ["octocat"] });
  await run("issue_update", HUMAN, { id, assignees: ["octocat"] }, writer);
  expect(edits).toEqual([{ assignees: ["octocat"] }]);
  writeSetting(store, HUMAN, "sync", { issues: { direction: "pull" } });
  expect((await refusal(run("issue_update", HUMAN, { id, assignees: [] }, writer))).message).toContain('changed: under sync.issues.direction = "pull" tmb does not');
  expect(edits).toHaveLength(1);
});

describe("a mirrored issue in a workspace follows its own repo's settings (trustmybot/tmb#1048)", () => {
  const FIELDS: SyncSettings = { issues: { direction: "bidirectional", push: ["fields"] } };
  const repos = (web: Record<string, unknown>, api: Record<string, unknown> = {}) => writeSetting(store, HUMAN, "repos", { web: { base_branch: "main", ...web }, api: { base_branch: "main", ...api } });
  const issueIn = (repo: string, data: Record<string, unknown> = {}) => store.mirror.createMirrored(SYNCER, "issue", { title: "From the remote", body: "", state: "open", repo_id: store.mirror.repoId(SYNCER, repo), remote: `github.com/o/${repo}`, remote_id: `I_${repo}`, remote_url: `https://github.com/o/${repo}/issues/1`, ...data });
  const assign = (id: string, writer: RemoteIssueWriter) => run("issue_update", HUMAN, { id, assignees: ["octocat"] }, writer);
  const advice = async (id: string) => /changed: (.*?) tmb does not.*?, or (set .*?) to change them/.exec((await refusal(assign(id, taking().writer))).message)!.slice(1);

  test("its direction and push decide whether a field is sent, whatever the workspace or another repo says", async () => {
    for (const repo of ["web", "api"]) {
      spawnSync("git", ["init", "-q", `${record.dir}/${repo}`]);
      spawnSync("git", ["-C", `${record.dir}/${repo}`, "remote", "add", "origin", `https://github.com/o/${repo}.git`]);
    }
    repos({ sync: FIELDS });
    const { writer, edits } = taking({ assignees: ["octocat"] });
    await assign(issueIn("web"), writer);
    expect(edits).toEqual([{ assignees: ["octocat"] }]);
    const api = issueIn("api");
    expect(await advice(api)).toEqual(['under sync.issues.direction = "pull"', 'set sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"]']);
    expect(store.getIssue(api)!.assignees).toEqual([]);
  });

  test("a refusal names the repo whose own value holds the write back, and what to set there", async () => {
    writeSetting(store, HUMAN, "sync", FIELDS);
    repos({ sync: { issues: { direction: "pull" } } });
    const web = issueIn("web");
    expect(await advice(web)).toEqual([`under the repo web's sync.issues.direction = "pull"`, 'set sync.issues.direction = "bidirectional" for the repo web']);
    repos({ sync: { issues: { push: [] } } });
    expect(await advice(web)).toEqual([`while the repo web's sync.issues.push does not hold "fields"`, 'set sync.issues.push = ["fields"] for the repo web']);
    repos({ sync: { enabled: false } });
    expect(await advice(web)).toEqual(["while the repo web's sync.enabled is false", "set sync.enabled = true for the repo web"]);
    const { writer, edits } = taking({ assignees: ["octocat"] });
    await assign(issueIn("api"), writer);
    expect(edits).toHaveLength(1);
  });

  test("what a refusal says to set has the write sent", async () => {
    writeSetting(store, HUMAN, "sync", { enabled: false });
    repos({ sync: { issues: { state: "all" } } });
    const web = issueIn("web");
    expect(await advice(web)).toEqual(["while sync.enabled is false", 'set sync.enabled = true, sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"]']);
    repos({ sync: { enabled: true, ...FIELDS } });
    await assign(web, taking({ assignees: ["octocat"] }).writer);
    expect(store.getIssue(web)!.assignees).toEqual(["octocat"]);
  });

  describe("on one remote, where api decides, being the first by path", () => {
    const PULL: SyncSettings = { issues: { direction: "pull" } };
    const SIDES = {
      "bidirectional with fields": { sync: FIELDS, says: null },
      "bidirectional without fields": { sync: { issues: { direction: "bidirectional", push: [] } }, says: 'sync.issues.push does not hold "fields"' },
      pull: { sync: PULL, says: 'sync.issues.direction = "pull"' },
      off: { sync: { enabled: false, ...FIELDS }, says: "sync.enabled is false" },
    } satisfies Record<string, { sync: SyncSettings; says: string | null }>;
    type Side = keyof typeof SIDES;
    const sides = Object.keys(SIDES) as Side[];

    beforeEach(() => {
      for (const repo of ["web", "api"]) {
        spawnSync("git", ["init", "-q", `${record.dir}/${repo}`]);
        spawnSync("git", ["-C", `${record.dir}/${repo}`, "remote", "add", "origin", "https://github.com/o/web.git"]);
      }
    });

    test.each(sides.flatMap((web) => sides.map((api): [Side, Side] => [web, api])))("web %s, api %s: a field of web's issue is sent only when both allow it", async (web, api) => {
      repos({ sync: SIDES[web].sync }, { sync: SIDES[api].sync });
      const id = issueIn("web");
      // A repo whose sync is off decides nothing, so then web decides for itself.
      const apiDecides = web !== "off" && api !== "off";
      const stops = [...(SIDES[web].says === null ? [] : [`the repo web's ${SIDES[web].says}`]), ...(!apiDecides || SIDES[api].says === null ? [] : [`the repo api's ${SIDES[api].says}`])];
      for (const change of [{ labels: ["area/tests"] }, { type: "Bug" }, { assignees: ["octocat"] }]) {
        const { writer, edits } = taking(change);
        if (stops.length === 0) {
          await run("issue_update", HUMAN, { id, ...change }, writer);
          expect(edits).toEqual([change]);
          continue;
        }
        const before = store.getIssue(id);
        const { code, message } = await refusal(run("issue_update", HUMAN, { id, ...change }, writer));
        expect(code).toBe("refused");
        for (const stop of stops) expect(message).toContain(stop);
        expect(message.match(/the repo \w+'s/g)).toHaveLength(stops.length);
        expect(edits).toEqual([]);
        expect(store.getIssue(id)).toEqual(before);
      }
    });

    test.each(sides)("a field of the deciding repo's own issue goes by its own settings alone, with web %s", async (web) => {
      const id = issueIn("api", { remote: "github.com/o/web" });
      repos({ sync: SIDES[web].sync }, { sync: FIELDS });
      const { writer, edits } = taking({ assignees: ["octocat"] });
      await assign(id, writer);
      expect(edits).toHaveLength(1);
      repos({ sync: SIDES[web].sync }, { sync: PULL });
      const { message } = await refusal(run("issue_update", HUMAN, { id, assignees: [] }, writer));
      expect(message).toContain(`under the repo api's sync.issues.direction = "pull" tmb does not`);
      expect(edits).toHaveLength(1);
    });

    test("a refusal names the repo and the setting that stops it, the workspace's value too, and all there is to set", async () => {
      const web = issueIn("web");
      const both = 'sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"]';
      repos({ sync: FIELDS }, { sync: PULL });
      expect(await advice(web)).toEqual([`under the repo api's sync.issues.direction = "pull", as api decides for the remote,`, `set ${both} for the repo api`]);
      repos({ sync: FIELDS });
      expect(await advice(web)).toEqual([`under sync.issues.direction = "pull" in the repo api, as api decides for the remote,`, `set ${both}`]);
      repos({}, { sync: FIELDS });
      expect(await advice(web)).toEqual([`under sync.issues.direction = "pull" in the repo web`, `set ${both}`]);
      repos({ sync: PULL }, { sync: PULL });
      expect(await advice(web)).toEqual([
        `under the repo web's sync.issues.direction = "pull", and under the repo api's sync.issues.direction = "pull", as api decides for the remote,`,
        `set ${both} for the repo web, and ${both} for the repo api`,
      ]);
      repos({}, { sync: { issues: { state: "all" } } });
      // The workspace's value holds both repos, so it is said once and no repo is listed.
      expect(await advice(web)).toEqual([`under sync.issues.direction = "pull"`, `set ${both}`]);
      repos({ sync: FIELDS }, { sync: FIELDS });
      const { writer, edits } = taking({ assignees: ["octocat"] });
      await assign(web, writer);
      expect(edits).toHaveLength(1);
    });
  });

  describe("on a remote whose deciding repo is not found through the issue's own repo", () => {
    const PULL: SyncSettings = { issues: { direction: "pull" } };
    const SHARED = "github.com/o/shared";
    const both = 'sync.issues.direction = "bidirectional" and sync.issues.push = ["fields"]';
    const policies = (value: Record<string, Record<string, unknown>>) => writeSetting(store, HUMAN, "repos", Object.fromEntries(Object.entries(value).map(([repo, policy]) => [repo, { base_branch: "main", ...policy }])));
    const originOf = (repo: string, name: string) => spawnSync("git", ["-C", `${record.dir}/${repo}`, "remote", "set-url", "origin", `https://github.com/o/${name}.git`]);
    const sharedIssue = (repo: string, remote = SHARED) => issueIn(repo, { remote });

    beforeEach(() => {
      for (const repo of ["web", "api", "shop"]) {
        spawnSync("git", ["init", "-q", `${record.dir}/${repo}`]);
        spawnSync("git", ["-C", `${record.dir}/${repo}`, "remote", "add", "origin", "https://github.com/o/shared.git"]);
      }
      writeSetting(store, HUMAN, "sync", FIELDS);
    });

    /** Refused with nothing sent and the record as it was; what stops it and what to set. */
    async function held(id: string): Promise<string[]> {
      const before = store.getIssue(id);
      const { writer, edits } = taking({ assignees: ["hubot"] });
      const { code, message } = await refusal(run("issue_update", HUMAN, { id, assignees: ["hubot"] }, writer));
      expect(code).toBe("refused");
      expect(edits).toEqual([]);
      expect(store.getIssue(id)).toEqual(before);
      return /changed: (.*?) tmb does not.*?, or (set .*?) to change them/.exec(message)!.slice(1);
    }
    async function sentOnce(id: string): Promise<void> {
      const { writer, edits } = taking({ assignees: ["octocat"] });
      await assign(id, writer);
      expect(edits).toEqual([{ assignees: ["octocat"] }]);
      expect(store.getIssue(id)!.assignees).toEqual(["octocat"]);
    }
    const stoppedBy = (repo: string) => [`under the repo ${repo}'s sync.issues.direction = "pull", as ${repo} decides for the remote,`, `set sync.issues.direction = "bidirectional" for the repo ${repo}`];

    test("an exempt repo's issue is held by the pull of the repo that decides, and sent once when that one sends", async () => {
      const id = sharedIssue("api");
      policies({ api: { exempt: true }, web: { sync: PULL } });
      expect(await held(id)).toEqual(stoppedBy("web"));
      policies({ api: { exempt: true }, web: {} });
      await sentOnce(id);
    });

    test("the issue of a repo taken out of repos is held by the pull of the repo that decides, and sent once when that one sends", async () => {
      const id = sharedIssue("web");
      policies({ api: { sync: PULL } });
      expect(await held(id)).toEqual(stoppedBy("api"));
      policies({ api: {} });
      await sentOnce(id);
    });

    test("the issue of a repo renamed in config.toml is held by the pull of the first repo on its remote, and sent once when that one sends", async () => {
      policies({ web: { sync: PULL }, api: { sync: PULL } });
      const id = sharedIssue("web");
      const file = configFilePath(store.folder);
      const text = readFileSync(file, "utf8");
      const renamed = text.replaceAll("repos.web", "repos.shop");
      expect(renamed).not.toBe(text);
      writeFileSync(file, renamed);
      expect(Object.keys(readSettings(store).repos!).sort()).toEqual(["api", "shop"]);
      expect(await held(id)).toEqual(stoppedBy("api"));
      policies({ shop: { sync: PULL }, api: {} });
      await sentOnce(id);
    });

    test("an older issue of a repo whose origin moved is held by the pull of the repo on the issue's remote, and sent once when that one sends", async () => {
      const id = sharedIssue("web");
      originOf("web", "elsewhere");
      policies({ api: { sync: PULL }, web: { sync: FIELDS } });
      expect(await held(id)).toEqual(stoppedBy("api"));
      // An issue on the remote web moved to is web's alone to decide.
      await sentOnce(issueIn("web", { remote: "github.com/o/elsewhere", remote_id: "I_moved", remote_url: "https://github.com/o/elsewhere/issues/1" }));
      policies({ api: {}, web: { sync: FIELDS } });
      await sentOnce(id);
    });

    test("the workspace's own pull holds an exempt or a missing repo's issue, though the deciding repo sends, and the refusal says why it is in force", async () => {
      writeSetting(store, HUMAN, "sync", PULL);
      const web = sharedIssue("web");
      const why = (reason: string) => `under the workspace's sync.issues.direction = "pull", in force for the repo web as it ${reason},`;
      policies({ api: { sync: FIELDS }, web: { exempt: true, sync: FIELDS } });
      expect(await held(web)).toEqual([why("is exempt"), `set ${both}`]);
      policies({ api: { sync: FIELDS } });
      expect(await held(web)).toEqual([why("is not in repos"), `set ${both}`]);
      policies({ api: { sync: PULL } });
      expect(await held(web)).toEqual([
        `${why("is not in repos")} and under the repo api's sync.issues.direction = "pull", as api decides for the remote,`,
        `set ${both}, and ${both} for the repo api`,
      ]);
    });

    test("an issue recorded under the project folder of a workspace is held by the deciding repo, and by the workspace's own pull", async () => {
      const id = sharedIssue(".");
      policies({ api: { sync: PULL } });
      expect(await held(id)).toEqual(stoppedBy("api"));
      writeSetting(store, HUMAN, "sync", PULL);
      policies({ api: { sync: FIELDS } });
      expect(await held(id)).toEqual([`under the workspace's sync.issues.direction = "pull", in force for the project folder,`, `set ${both}`]);
    });

    test("the issue's remote and a repo's are compared without letter case, as the sync does", async () => {
      policies({ api: { sync: PULL }, web: { exempt: true } });
      expect(await held(sharedIssue("web", "github.com/O/Shared"))).toEqual(stoppedBy("api"));
    });

    describe("when no repo that syncs has the issue's remote, as after a rename on GitHub", () => {
      const RENAMED = "github.com/o/renamed";
      const unknown = (stops: string) => `no repo whose sync is on takes its issues from ${RENAMED}, so tmb cannot tell which repo decides for it, and ${stops},`;
      const pullOf = (repo: string) => `under the repo ${repo}'s sync.issues.direction = "pull"`;
      const setFor = (repo: string) => `sync.issues.direction = "bidirectional" for the repo ${repo}`;

      test("a change is sent once when the issue's own repo and every repo that syncs allow it", async () => {
        policies({ api: {}, shop: {}, web: {} });
        await sentOnce(sharedIssue("web", RENAMED));
      });

      test("one of three repos that stops it holds it, whichever it is, and is the only one named", async () => {
        const id = sharedIssue("web", RENAMED);
        for (const repo of ["api", "shop"]) {
          policies({ api: {}, shop: {}, web: {}, [repo]: { sync: PULL } });
          expect(await held(id)).toEqual([unknown(pullOf(repo)), `set ${setFor(repo)}`]);
        }
        policies({ api: {}, shop: { sync: { issues: { push: [] } } }, web: {} });
        expect(await held(id)).toEqual([unknown(`while the repo shop's sync.issues.push does not hold "fields"`), 'set sync.issues.push = ["fields"] for the repo shop']);
        // The issue's own repo holds it whoever decides, so an origin at the new name would not help and is not offered.
        policies({ api: {}, shop: {}, web: { sync: PULL } });
        const { message } = await refusal(assign(id, taking().writer));
        expect(message).toContain(pullOf("web"));
        expect(message).not.toContain("set-url");
      });

      test("the refusal names every repo that stops it and both ways out, word for word", async () => {
        const id = sharedIssue("web", RENAMED);
        policies({ api: { sync: PULL }, shop: { sync: PULL }, web: {} });
        expect((await refusal(assign(id, taking().writer))).message).toBe(
          `issue ${id} is mirrored from ${RENAMED} and was not changed: ${unknown(`${pullOf("api")}, and ${pullOf("shop")}`)} tmb does not write its assignees to the remote. ` +
            `Change them on the remote, or if the repository was renamed or moved, point each repo that takes its issues from it at the new name (\`git remote set-url origin <address>\` in its clone), or set ${setFor("api")}, and ${setFor("shop")} to change them from here. The record is unchanged.`,
        );
      });

      test("either way out has the change sent: the origin at the new name, or the named setting", async () => {
        originOf("api", "elsewhere");
        policies({ api: { sync: PULL }, web: {} });
        const id = sharedIssue("web", RENAMED);
        expect(await held(id)).toEqual([unknown(pullOf("api")), `set ${setFor("api")}`]);
        originOf("web", "renamed");
        await sentOnce(id);
        originOf("web", "shared");
        await held(id);
        policies({ api: { sync: { issues: { direction: "bidirectional" } } }, web: {} });
        const { writer, edits } = taking({ assignees: ["hubot"] });
        await run("issue_update", HUMAN, { id, assignees: ["hubot"] }, writer);
        expect(edits).toHaveLength(1);
      });

      test("when the issue's own repo stops it too, the origin alone is not said to be enough, and origin with its setting is", async () => {
        originOf("api", "elsewhere");
        policies({ api: { sync: PULL }, web: { sync: PULL } });
        const id = sharedIssue("web", RENAMED);
        const { message } = await refusal(assign(id, taking().writer));
        expect(message).toContain(unknown(`${pullOf("web")}, and ${pullOf("api")}`));
        expect(message).toContain(
          `or set ${setFor("web")}, and then either, if the repository was renamed or moved, point each repo that takes its issues from it at the new name (\`git remote set-url origin <address>\` in its clone), or set ${setFor("api")} to change`,
        );
        expect(message.split(setFor("web"))).toHaveLength(2);
        originOf("web", "renamed");
        policies({ api: { sync: PULL }, web: {} });
        await sentOnce(id);
      });

      describe("the way out for a renamed repository goes by where each repo's issues come from", () => {
        const LONE = { sync: { issues: { direction: "bidirectional", push: ["fields"] } } };
        const git = (repo: string, ...args: string[]) => expect(spawnSync("git", ["-C", `${record.dir}/${repo}`, ...args]).status).toBe(0);
        const NEW = "https://github.com/o/renamed.git";
        const decided = `under the repo api's sync.issues.direction = "pull", as api decides for the remote,`;
        /** The steps the refusal gives for a renamed repository, and the whole of it. */
        async function steps(id: string): Promise<{ steps: string[]; message: string }> {
          const { message } = await refusal(assign(id, taking().writer));
          return { steps: /at the new name \((.*?)\), or set /.exec(message)![1]!.split("; "), message };
        }
        /** Runs the git command a step gives, as it is written, in a clone. */
        function follow(step: string, repo: string): void {
          const command = /`git (.*?)`/.exec(step)![1]!.replace("<address>", NEW);
          git(repo, ...command.split(" "));
        }

        test("a fork whose issue_remote names the issue's repository decides, so a pull repo on another one is not asked", async () => {
          const id = sharedIssue("web", RENAMED);
          originOf("web", "fork-of-web");
          policies({ api: { sync: PULL }, web: { ...LONE, issue_remote: "o/renamed" } });
          await sentOnce(id);
        });

        test("no issue_remote: origin, in the clones", async () => {
          const id = sharedIssue("web", RENAMED);
          policies({ api: { sync: PULL }, web: LONE });
          const said = await steps(id);
          expect(said.steps).toEqual(["`git remote set-url origin <address>` in its clone"]);
          for (const repo of ["api", "web"]) follow(said.steps[0]!, repo);
          expect((await held(id))[0]).toBe(decided);
        });

        test("issue_remote as a git remote's name: that remote, in the clones, never origin", async () => {
          const id = sharedIssue("web", RENAMED);
          for (const repo of ["api", "web"]) {
            originOf(repo, `fork-of-${repo}`);
            git(repo, "remote", "add", "upstream", "https://github.com/o/shared.git");
          }
          for (const level of ["workspace", "repo"]) {
            const own = level === "repo" ? { issue_remote: "upstream" } : {};
            if (level === "workspace") writeSetting(store, HUMAN, "issue_remote", "upstream");
            else unsetSetting(store, HUMAN, "issue_remote");
            for (const repo of ["api", "web"]) git(repo, "remote", "set-url", "upstream", "https://github.com/o/shared.git");
            policies({ api: { sync: PULL, ...own }, web: { ...LONE, ...own } });
            const said = await steps(id);
            expect(said.steps).toEqual(["`git remote set-url upstream <address>` in its clone"]);
            expect(said.message).not.toContain("origin");
            for (const repo of ["api", "web"]) follow(said.steps[0]!, repo);
            expect((await held(id))[0]).toBe(decided);
          }
        });

        test("issue_remote as an owner/name of the repos' own: the setting for those repos, never origin", async () => {
          const id = sharedIssue("web", RENAMED);
          for (const repo of ["api", "web"]) originOf(repo, `fork-of-${repo}`);
          policies({ api: { sync: PULL, issue_remote: "o/shared" }, web: { ...LONE, issue_remote: "o/shared" } });
          const said = await steps(id);
          expect(said.steps).toEqual(['set issue_remote = "o/renamed" in place of "o/shared" for the repos api and web']);
          expect(said.message).not.toContain("origin");
          policies({ api: { sync: PULL, issue_remote: "o/renamed" }, web: { ...LONE, issue_remote: "o/renamed" } });
          expect((await held(id))[0]).toBe(decided);
        });

        test("issue_remote as an owner/name of the workspace's: the setting there, once, with no repo listed", async () => {
          const id = sharedIssue("web", RENAMED);
          writeSetting(store, HUMAN, "issue_remote", "o/shared");
          policies({ api: { sync: PULL }, shop: {}, web: LONE });
          const said = await steps(id);
          expect(said.steps).toEqual(['set the workspace\'s issue_remote = "o/renamed" in place of "o/shared"']);
          expect(said.message).not.toContain("origin");
          writeSetting(store, HUMAN, "issue_remote", "o/renamed");
          expect((await held(id))[0]).toBe(decided);
        });

        test("a mix of the three: each step says which repos it is for, and any one followed leaves a repo that decides", async () => {
          const id = sharedIssue("web", RENAMED);
          git("shop", "remote", "add", "upstream", "https://github.com/o/shared.git");
          const mix = { api: { sync: PULL }, shop: { sync: PULL, issue_remote: "upstream" }, web: { ...LONE, issue_remote: "o/shared" } };
          policies(mix);
          const said = await steps(id);
          expect(said.steps).toEqual([
            "`git remote set-url origin <address>` in the clone of a repo with no issue_remote",
            '`git remote set-url upstream <address>` in the clone of a repo with issue_remote = "upstream"',
            'set issue_remote = "o/renamed" in place of "o/shared" for the repo web',
          ]);
          follow(said.steps[1]!, "shop");
          expect((await held(id))[0]).toContain("as shop decides for the remote");
          follow(said.steps[0]!, "api");
          expect((await held(id))[0]).toBe(decided);
          originOf("api", "shared");
          git("shop", "remote", "set-url", "upstream", "https://github.com/o/shared.git");
          policies({ ...mix, web: { ...LONE, issue_remote: "o/renamed" } });
          await sentOnce(id);
        });

        test("a repo no step would help is given none: with no such remote, or an owner/name on another host", async () => {
          const id = sharedIssue("web", RENAMED);
          policies({ api: { sync: PULL, issue_remote: "upstream" }, web: LONE });
          expect((await steps(id)).steps).toEqual(["`git remote set-url origin <address>` in the clone of a repo with no issue_remote"]);
          git("web", "remote", "set-url", "origin", "https://git.example.com/o/fork.git");
          policies({ api: { sync: PULL, issue_remote: "upstream" }, web: { ...LONE, issue_remote: "o/shared" } });
          const { message } = await refusal(assign(id, taking().writer));
          expect(message).not.toContain("renamed or moved");
          expect(message).toContain(`Change them on the remote, or set ${both.replace(/ and .*/, "")} for the repo api to change`);
        });
      });

      describe("in a workspace of five repos on the default pull, with nothing set per repo", () => {
        const five = { api: {}, docs: {}, lib: {}, shop: {}, web: {} };
        beforeEach(() => {
          for (const repo of ["docs", "lib"]) spawnSync("git", ["init", "-q", `${record.dir}/${repo}`]);
          unsetSetting(store, HUMAN, "sync");
        });

        test("the refusal names the setting once and lists no repo, and setting it has the change sent", async () => {
          const id = sharedIssue("web", RENAMED);
          policies(five);
          expect((await refusal(assign(id, taking().writer))).message).toBe(
            `issue ${id} is mirrored from ${RENAMED} and was not changed: under sync.issues.direction = "pull" tmb does not write its assignees to the remote. ` +
              `Change them on the remote, or set ${both} to change them from here. The record is unchanged.`,
          );
          writeSetting(store, HUMAN, "sync", FIELDS);
          await sentOnce(id);
        });

        test("with the issue's own repo sending, the workspace's value that stops the other four is said once", async () => {
          const id = sharedIssue("web", RENAMED);
          policies({ ...five, web: { sync: FIELDS } });
          expect(await held(id)).toEqual([unknown('under sync.issues.direction = "pull"'), `set ${both}`]);
        });
      });

      test("with one repo that syncs, that repo and the issue's own must allow it", async () => {
        const id = sharedIssue("web", RENAMED);
        const off = { sync: { enabled: false } };
        policies({ api: off, shop: off, web: {} });
        await sentOnce(id);
        policies({ api: off, shop: off, web: { sync: PULL } });
        expect(await held(id)).toEqual([pullOf("web"), `set ${setFor("web")}`]);
        policies({ api: { sync: PULL }, shop: off, web: { exempt: true } });
        expect(await held(id)).toEqual([unknown(pullOf("api")), `set ${setFor("api")}`]);
        policies({ api: {}, shop: off, web: { exempt: true } });
        const { writer, edits } = taking({ assignees: ["hubot"] });
        await run("issue_update", HUMAN, { id, assignees: ["hubot"] }, writer);
        expect(edits).toHaveLength(1);
      });

      test("a repo on the remote with its sync off does not decide, so the repos that sync elsewhere must allow it", async () => {
        const id = sharedIssue("web");
        originOf("api", "elsewhere");
        policies({ api: { sync: PULL }, shop: { sync: { enabled: false } } });
        expect((await held(id))[1]).toBe(`set ${setFor("api")}`);
        policies({ api: {}, shop: { sync: { enabled: false } } });
        await sentOnce(id);
      });

      test("with no repo that syncs, the issue's own settings decide alone", async () => {
        const exempt = { exempt: true };
        policies({ api: exempt, shop: exempt, web: exempt });
        await sentOnce(sharedIssue("web", RENAMED));
        const off = { sync: { enabled: false, issues: { direction: "pull" } } };
        policies({ api: off, shop: off, web: exempt });
        await sentOnce(issueIn("web", { remote: RENAMED, remote_id: "I_two", remote_url: "https://github.com/o/renamed/issues/2" }));
      });
    });

    test("a single repo on its remote goes by its own settings alone", async () => {
      originOf("api", "elsewhere");
      const id = sharedIssue("web");
      policies({ api: { sync: PULL }, web: {} });
      await sentOnce(id);
      policies({ api: {}, web: { sync: PULL } });
      expect(await held(id)).toEqual([`under the repo web's sync.issues.direction = "pull"`, 'set sync.issues.direction = "bidirectional" for the repo web']);
    });
  });

  test("a new body carries its attribution line, and the answer's line is read, by the account of its repo", async () => {
    repos({ account: "ann" });
    const { writer, edits } = taking();
    const line = { remote_author: "ann", author_association: "NONE", decided_by: "planner", agent_family: "Claude" };
    for (const repo of ["web", "api"]) await run("issue_update", HUMAN, { id: issueIn(repo, line), body: "New words" }, writer);
    expect(edits[0]!.body).toStartWith("New words\n");
    expect(edits[0]!.body).toContain("Posted by Claude via");
    expect(edits[1]!.body).toBe("New words");
  });
});
