// The Human closes a mirrored issue or picks its milestone on the dashboard: the remote takes it first, or the change is
// refused with the reason and the record is unchanged. The remote here is a stand-in: no network.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { Folder, writeIssue } from "../../../src/syncer/index.ts";
import { toIssue } from "../../../src/syncer/github.ts";
import { openProjectStore, type RemoteIssueAnswer, type RemoteIssueWriter, runningName, sendPendingChanges, type Store, writeSetting } from "../../../src/engine/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import type { NewIssueView } from "./new-issue-render.ts";

setDefaultTimeout(30_000);

const SYNCER: Actor = { kind: "tmb", source: "syncer" };
let project: string;
let dashboard: Dashboard | undefined;
let issueId: string;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-mirror-")));
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  issueId = opened.store.mirror.createMirrored(SYNCER, "issue", {
    title: "Mirrored",
    body: "",
    remote: "github.com/o/r",
    remote_id: "I1",
    remote_url: "https://github.com/o/r/issues/1",
    remote_updated_at: "2026-11-26T00:00:00Z",
  });
  opened.store.close();
});

afterEach(async () => {
  await dashboard?.stop();
  dashboard = undefined;
  rmSync(project, { recursive: true, force: true });
});

async function close(answer: RemoteIssueAnswer): Promise<{ status: number; body: any; sent: unknown[] }> {
  const sent: unknown[] = [];
  const remoteIssues: RemoteIssueWriter = async (target, edit) => (sent.push({ target, edit }), answer);
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues });
  return { ...(await save("close", {})), sent };
}

function recorded(): { state: string; actor: Actor; events: number } {
  return onRecord((store) => {
    const events = store.history(issueId);
    return { state: store.getIssue(issueId)!.state, actor: events.at(-1)!.actor, events: events.length };
  });
}

test("a close the remote took is recorded as the Human's", async () => {
  const answer: RemoteIssueAnswer = {
    ok: true,
    issue: { title: "Mirrored", body: "", state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-11-28T00:00:00Z" },
  };
  const { status, sent } = await close(answer);
  expect(status).toBe(200);
  expect(sent).toEqual([{ target: { remote: "github.com/o/r", url: "https://github.com/o/r/issues/1", remoteUpdatedAt: "2026-11-26T00:00:00Z", base: { state: { state: "open", status: null } }, logins: null }, edit: { state: "closed" } }]);
  expect(recorded()).toMatchObject({ state: "closed", actor: { kind: "human" }, events: 2 });
});

test("a close the remote did not take is refused with the reason, and the record is unchanged", async () => {
  const { status, body } = await close({ ok: false, why: "GitHub could not be reached; check the network and try again" });
  expect(status).not.toBe(200);
  expect(body.message).toContain("GitHub could not be reached");
  expect(recorded()).toMatchObject({ state: "open", events: 1 });
});

/** GitHub's issue, changed there by `change` and by what the dashboard sends, with the timeline it gives. */
function github() {
  let issue: Record<string, any> = { node_id: "I1", number: 1, html_url: "https://github.com/o/r/issues/1", title: "Mirrored", body: "", state: "open", labels: [], assignees: [], milestone: null, user: { login: "ann" }, created_at: "2026-11-26T00:00:00Z", updated_at: "2026-11-26T00:00:00Z" };
  let minutes = 0;
  const sent: Record<string, unknown>[] = [];
  const timeline: { __typename: string; createdAt: string; actor: { login: string } }[] = [];
  const answer = (body: unknown) => ({ sent: true as const, status: 200, headers: {}, body: JSON.stringify(body) });
  const change = (fields: Record<string, unknown>, event?: string) => {
    const at = `2026-11-27T00:${String(++minutes).padStart(2, "0")}:00Z`;
    issue = { ...issue, ...fields, updated_at: at };
    if (event !== undefined) timeline.push({ __typename: event, createdAt: at, actor: { login: "ann" } });
  };
  const writer: RemoteIssueWriter = (target, edit, beforeSend) =>
    writeIssue({
      target,
      edit,
      beforeSend,
      ask: async (request) => answer(request.graphql === undefined ? issue : { data: { nodes: [{ id: "I1", state: "OPEN", timelineItems: { nodes: [] }, timeline: { nodes: timeline } }] } }),
      send: async ({ fields }) => {
        sent.push(fields);
        change({ ...fields, ...(Array.isArray(fields.labels) ? { labels: fields.labels.map((name) => ({ name })) } : {}) });
        return answer(issue);
      },
    });
  return { writer, sent, change, issue: () => issue };
}

/** Works on the project's record beside the dashboard. */
function onRecord<T>(work: (store: Store) => T): T {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

/** The next sync: folds the issue as GitHub holds it, read just after what came before. */
const sync = (remote: ReturnType<typeof github>, began = new Date(Date.now() + 1).toISOString()) => onRecord((store) => void new Folder(store, ".", false, null, () => began).fold({ issues: [toIssue(remote.issue(), "github.com/o/r")], comments: [], pullRequests: [], milestones: [] }));
const held = () => onRecord((store) => ({ issue: store.getIssue(issueId)!, remoteUpdatedAt: store.mirror.rowOf("issue", issueId)!.remote_updated_at }));

/** Sends the issue page's change to `route` as the Human makes it, over the issue as the page reads it now. */
async function save(route: "edit" | "close" | "reopen", change: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const api = (path: string, init?: RequestInit) => fetch(new URL(`api/${path}`, dashboard!.url), init);
  const token = ((await (await api("token")).json()) as any).token as string;
  const issue = ((await (await api(`issues/${issueId}`)).json()) as any).issue;
  const res = await api(`issues/${issueId}/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token }, body: JSON.stringify({ ...change, updated_at: issue.updated_at }) });
  return { status: res.status, body: await res.json() };
}

test("an edit to the labels is not a conflict with a new title on GitHub, and the next sync brings the title in", async () => {
  onRecord((store) => writeSetting(store, { kind: "human" }, "sync", { issues: { direction: "bidirectional", push: ["fields"] } }));
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  remote.change({ title: "Theirs" }, "RenamedTitleEvent");
  expect((await save("edit", { labels: ["area/tests"] })).status).toBe(200);
  expect(remote.sent).toEqual([{ labels: ["area/tests"] }]);
  expect(held()).toMatchObject({ issue: { title: "Mirrored", labels: ["area/tests"] }, remoteUpdatedAt: "2026-11-26T00:00:00Z" });
  sync(remote);
  expect(held()).toMatchObject({ issue: { title: "Theirs", labels: ["area/tests"] }, remoteUpdatedAt: remote.issue().updated_at });
});

test("a close goes through after a comment on GitHub, which moves only the issue's update time", async () => {
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  remote.change({});
  expect((await save("close", {})).status).toBe(200);
  expect(remote.sent).toEqual([{ state: "closed" }]);
  expect(held().issue.state).toBe("closed");
});

test("a title changed on both sides answers 409 with the conflict as data; its token replaces the value shown, never a newer one", async () => {
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  remote.change({ title: "Theirs" }, "RenamedTitleEvent");
  const first = await save("edit", { title: "Mine" });
  expect(first.status).toBe(409);
  expect(first.body).toEqual({
    error: "refused",
    message: expect.stringContaining(`- title: yours is "Mine"; GitHub's is "Theirs", changed at 2026-11-27T00:01:00Z by ann.`),
    conflicts: [{ field: "title", mine: "Mine", theirs: "Theirs", changedAt: "2026-11-27T00:01:00Z", changedBy: "ann", token: expect.any(String) }],
    pending: [expect.objectContaining({ field: "title", value: "Mine", state: "conflict", theirs: "Theirs" })],
  });
  expect(remote.sent).toEqual([]);
  expect(recorded()).toMatchObject({ state: "open", events: 1 });

  remote.change({ title: "Theirs again" }, "RenamedTitleEvent");
  const second = await save("edit", { title: "Mine", replace_remote: { title: first.body.conflicts[0].token } });
  expect(second.status).toBe(409);
  expect(second.body.conflicts).toMatchObject([{ theirs: "Theirs again", changedAt: "2026-11-27T00:02:00Z" }]);
  expect(remote.sent).toEqual([]);

  const token = { title: second.body.conflicts[0].token };
  expect((await save("edit", { title: "Mine", replace_remote: token })).status).toBe(200);
  expect(remote.sent).toEqual([{ title: "Mine" }]);
  expect(held().issue.title).toBe("Mine");

  // The token used again lets nothing else through.
  sync(remote);
  remote.change({ title: "Theirs once more" }, "RenamedTitleEvent");
  expect((await save("edit", { title: "Mine too", replace_remote: token })).status).toBe(409);
  expect(remote.sent).toHaveLength(1);
});

test("a sync between the conflict shown and its answer sends nothing over the newer value, which the page then shows", async () => {
  onRecord((store) => writeSetting(store, { kind: "human" }, "sync", { issues: { direction: "bidirectional", push: ["fields"] } }));
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  const names = (...labels: string[]) => ({ labels: labels.map((name) => ({ name })) });
  remote.change(names("a", "z1"), "LabeledEvent");
  const first = await save("edit", { labels: ["area/tests"] });
  remote.change(names("a", "z1", "z2"), "LabeledEvent");
  sync(remote);
  const [now] = (await pageOf()).pending;
  expect(now).toMatchObject({ state: "conflict", theirs: ["a", "z1", "z2"] });
  expect((await save("edit", { labels: ["area/tests"] })).status).toBe(409);
  const second = await save("edit", { labels: ["area/tests"], replace_remote: { labels: first.body.conflicts[0].token } });
  expect(second).toMatchObject({ status: 409, body: { conflicts: [{ theirs: ["a", "z1", "z2"], token: now.token }] } });
  expect(remote.sent).toEqual([]);
  expect((await save("edit", { labels: ["area/tests"], replace_remote: { labels: now.token } })).status).toBe(200);
  expect(remote.sent).toEqual([{ labels: ["area/tests"] }]);
});

test("a title GitHub already holds is recorded with no write", async () => {
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  remote.change({ title: "Agreed" }, "RenamedTitleEvent");
  expect((await save("edit", { title: "Agreed" })).status).toBe(200);
  expect(remote.sent).toEqual([]);
  expect(held().issue.title).toBe("Agreed");
});

test("a close of an issue whose update time was never read is a conflict, and the close route takes its token", async () => {
  onRecord((store) => {
    issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "Old", body: "", remote: "github.com/o/r", remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" });
  });
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  const first = await save("close", {});
  expect(first).toMatchObject({ status: 409, body: { conflicts: [{ field: "state", mine: { state: "closed" }, theirs: { state: "open", status: null } }] } });
  expect(remote.sent).toEqual([]);
  expect((await save("close", { replace_remote: { state: first.body.conflicts[0].token } })).status).toBe(200);
  expect(held()).toMatchObject({ issue: { state: "closed" }, remoteUpdatedAt: null });
});

const pageOf = async () => (await fetch(new URL(`api/issues/${issueId}`, dashboard!.url)).then((res) => res.json())) as any;
/** The part of a sync that sends what waits, run on the project's record. */
async function sendWaiting(writer: RemoteIssueWriter): Promise<void> {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    await sendPendingChanges(opened.store, "github.com/o/r", writer);
  } finally {
    opened.store.close();
  }
}

test("a title edited while GitHub is out of reach is shown as waiting, and the next sync sends it once", async () => {
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: async () => ({ ok: false, why: "GitHub could not be reached", temporary: true }) });
  expect(await save("edit", { title: "Mine" })).toEqual({
    status: 409,
    body: {
      error: "refused",
      message: "Your change to the issue's title is kept, but not made: GitHub could not be reached. The issue shows GitHub's value until GitHub takes yours. `tmb-dev sync pending` lists what waits, and takes it back.".replace("tmb-dev", runningName()),
      pending: [expect.objectContaining({ field: "title", value: "Mine", state: "waiting", why: "GitHub could not be reached" })],
    },
  });
  expect(await pageOf()).toMatchObject({ issue: { title: "Mirrored" }, pending: [{ field: "title", value: "Mine", base: "Mirrored", state: "waiting", why: "GitHub could not be reached" }] });
  await sendWaiting(remote.writer);
  await sendWaiting(remote.writer);
  expect(remote.sent).toEqual([{ title: "Mine" }]);
  expect(await pageOf()).toMatchObject({ issue: { title: "Mine" }, pending: [] });
});

test("the page answers a conflict by keeping GitHub's value, with nothing sent", async () => {
  const remote = github();
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer });
  remote.change({ title: "Theirs" }, "RenamedTitleEvent");
  expect((await save("edit", { title: "Mine" })).status).toBe(409);
  expect((await pageOf()).pending).toMatchObject([{ state: "conflict", theirs: "Theirs", theirsChangedBy: "ann", token: expect.any(String) }]);
  expect((await save("edit", { take_remote: ["title"] })).status).toBe(200);
  expect((await pageOf()).pending).toEqual([]);
  expect(remote.sent).toEqual([]);
  sync(remote);
  expect(held().issue.title).toBe("Theirs");
});

test("an edit repeated on the page after a lost answer is not sent over a change GitHub got since, and one taken back says GitHub may hold it", async () => {
  const remote = github();
  let isLost = true;
  // GitHub takes the write, and its answer never comes.
  const losing: RemoteIssueWriter = async (target, edit, beforeSend) => {
    const answer = await remote.writer(target, edit, beforeSend);
    return isLost ? { ok: false, why: "gh failed: the connection died", temporary: true, unheard: true } : answer;
  };
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: losing });
  expect((await save("edit", { title: "Mine" })).body.pending).toMatchObject([{ state: "waiting", inDoubt: true }]);
  isLost = false;
  remote.change({ title: "Mirrored" }, "RenamedTitleEvent");
  for (const title of ["Mine", "Mine too"]) {
    const { status, body } = await save("edit", { title });
    expect({ status, conflicts: body.conflicts }).toMatchObject({ status: 409, conflicts: [{ field: "title", mine: title, theirs: "Mirrored", changedBy: "ann" }] });
    expect(remote.sent).toEqual([{ title: "Mine" }]);
    // The second value is asked for while the first send is in doubt again.
    onRecord((store) => store.remoteGuards.set(issueId, "title", { setAt: new Date().toISOString(), sent: true, read: false }));
  }
  expect(await save("edit", { take_remote: ["title"] })).toMatchObject({ status: 200, body: { dropped: expect.stringContaining("GitHub may already hold it") } });
});

test("a close and a reopen kept while GitHub is out of reach answer 409 too, and one that also wrote links or dropped a change says both", async () => {
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: async () => ({ ok: false, why: "GitHub could not be reached", temporary: true }) });
  expect(await save("close", {})).toMatchObject({ status: 409, body: { message: expect.stringContaining("Your change to the issue's state is kept, but not made"), pending: [{ field: "state", value: { state: "closed" } }] } });
  const parent = onRecord((store) => store.createIssue({ kind: "human" }, { title: "Parent" }));
  const both = await save("edit", { title: "Mine", link: [{ kind: "parent", target: parent }], take_remote: ["state"] });
  expect(both.status).toBe(409);
  expect(both.body.message).toContain("Its links did change. Your earlier change to its state is dropped, as you asked.");
  expect(both.body.pending).toMatchObject([{ field: "title" }]);
  expect(held().issue.links).toHaveLength(1);

  onRecord((store) => store.mirror.updateMirrored(SYNCER, "issue", issueId, { state: "closed" }));
  expect(await save("reopen", {})).toMatchObject({ status: 409, body: { pending: [{ field: "state", value: { state: "open" }, state: "waiting" }] } });
});

test("an edit GitHub took answers 200 while an older change to another field still waits", async () => {
  const remote = github();
  let down = true;
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: async (...asked) => (down ? { ok: false, why: "GitHub could not be reached", temporary: true } : remote.writer(...asked)) });
  expect((await save("edit", { title: "Mine" })).status).toBe(409);
  down = false;
  expect(await save("edit", { body: "New" })).toMatchObject({ status: 200, body: { changed: ["body"], pending: [{ field: "title" }] } });
});

test("a priority is refused naming the setting, and once it is sent, one GitHub could not take after the title answers 409 with both told", async () => {
  dashboard = startDashboard({
    projectDir: project,
    port: 0,
    remoteIssues: async (target, edit) => ({
      ok: true,
      issue: { title: edit.title ?? "Mirrored", body: "", state: "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: target.remoteUpdatedAt! },
      left: { field: "priority", why: "GitHub could not be reached", temporary: true },
    }),
  });
  const refused = await save("edit", { title: "Mine", priority: "high" });
  expect(refused).toMatchObject({ status: 409, body: { message: expect.stringContaining('under sync.issues.direction = "pull" tmb does not write its priority to the remote') } });
  expect(held().issue.title).toBe("Mirrored");
  expect((await pageOf()).changed_on_remote).toContain("priority");

  onRecord((store) => writeSetting(store, { kind: "human" }, "sync", { issues: { direction: "bidirectional", push: ["fields"] } }));
  expect((await pageOf()).changed_on_remote).not.toContain("priority");
  const kept = await save("edit", { title: "Mine", priority: "high" });
  expect(kept).toMatchObject({ status: 409, body: { message: expect.stringMatching(/^Your change to the issue's priority is kept, but not made: GitHub could not be reached\..* Its title did change\./), pending: [{ field: "priority", value: "high" }] } });
  expect(held().issue).toMatchObject({ title: "Mine", priority: null });
});

test("a milestone chosen in its sidebar is sent to the remote and saved, and a refusal says why there", async () => {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  const repo_id = opened.store.getIssue(issueId)!.repoId ?? opened.store.registerRepo({ kind: "human" }, null);
  const milestoneId = opened.store.mirror.createMirrored(SYNCER, "milestone", { title: "v2", state: "open", repo_id, remote: "github.com/o/r", remote_id: "M2" });
  opened.store.close();
  const edits: unknown[] = [];
  const held = { title: "Mirrored", body: "", state: "open", stateReason: null, status: null, statusCategory: null, milestoneRemoteId: "M2", remoteUpdatedAt: "2026-11-28T00:00:00Z" } as const;
  const remoteIssues: RemoteIssueWriter = async (_, edit) => (edits.push(edit), edits.length === 1 ? { ok: true, issue: held } : { ok: false, why: "GitHub could not be reached" });
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues });
  const actions = [{ menu: "Milestone", pick: "v2" }, { wait: "Milestone saved" }, { menu: "Milestone", pick: "None" }, { wait: "GitHub could not be reached" }];
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "new-issue-render.ts"), dashboard.url, `#/issues/${issueId}`, JSON.stringify(actions)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  const views = JSON.parse(out) as NewIssueView[];
  expect(views[1]!.sections["Milestone"]).toContain("Milestone: v2");
  expect(views.at(-1)!.sections["Milestone"]).toContain("Not saved: None.");
  expect(edits).toEqual([{ milestone: { remoteId: "M2" } }, { milestone: null }]);
  const after = (await (await fetch(new URL(`api/issues/${issueId}`, dashboard.url))).json()) as { issue: Record<string, unknown> };
  expect(after.issue).toMatchObject({ milestone_id: milestoneId, milestone: "v2" });
});
