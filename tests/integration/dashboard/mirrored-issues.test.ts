// The Human closes a mirrored issue or picks its milestone on the dashboard: the remote takes it first, or the change is
// refused with the reason and the record is unchanged. The remote here is a stand-in: no network.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { writeIssue } from "../../../src/syncer/index.ts";
import { openProjectStore, type RemoteIssueAnswer, type RemoteIssueWriter } from "../../../src/engine/index.ts";
import type { Actor } from "../../../src/engine/record/index.ts";
import type { NewIssueView } from "./new-issue-render.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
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

async function close(answer: RemoteIssueAnswer | RemoteIssueWriter): Promise<{ status: number; body: any; sent: unknown[] }> {
  const sent: unknown[] = [];
  const remoteIssues: RemoteIssueWriter = typeof answer === "function" ? answer : async (target, edit) => (sent.push({ target, edit }), answer);
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues });
  const api = (route: string, init?: RequestInit) => fetch(new URL(`api/${route}`, dashboard!.url), init);
  const token = ((await (await api("token")).json()) as any).token as string;
  const issue = ((await (await api(`issues/${issueId}`)).json()) as any).issue;
  const res = await api(`issues/${issueId}/close`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-tmb-token": token },
    body: JSON.stringify({ updated_at: issue.updated_at }),
  });
  return { status: res.status, body: await res.json(), sent };
}

function recorded(): { state: string; actor: Actor; events: number } {
  const opened = openProjectStore(project, { create: false });
  if (!opened.ok) throw opened.error;
  try {
    const events = opened.store.history(issueId);
    return { state: opened.store.getIssue(issueId)!.state, actor: events.at(-1)!.actor, events: events.length };
  } finally {
    opened.store.close();
  }
}

test("a close the remote took is recorded as the Human's", async () => {
  const answer: RemoteIssueAnswer = {
    ok: true,
    issue: { title: "Mirrored", body: "", state: "closed", stateReason: "completed", status: null, statusCategory: null, milestoneRemoteId: null, remoteUpdatedAt: "2026-11-28T00:00:00Z" },
  };
  const { status, sent } = await close(answer);
  expect(status).toBe(200);
  expect(sent).toEqual([{ target: { remote: "github.com/o/r", url: "https://github.com/o/r/issues/1", remoteUpdatedAt: "2026-11-26T00:00:00Z" }, edit: { state: "closed" } }]);
  expect(recorded()).toMatchObject({ state: "closed", actor: { kind: "human" }, events: 2 });
});

test("a close the remote did not take is refused with the reason, and the record is unchanged", async () => {
  const { status, body } = await close({ ok: false, why: "GitHub could not be reached; check the network and try again" });
  expect(status).not.toBe(200);
  expect(body.message).toContain("GitHub could not be reached");
  expect(recorded()).toMatchObject({ state: "open", events: 1 });
});

test("a save over a teammate's newer edit on GitHub answers 409 and sends nothing to the remote", async () => {
  const patched: unknown[] = [];
  const remoteNow = { node_id: "I1", number: 1, title: "Mirrored", body: "", state: "open", updated_at: "2026-11-27T00:00:00Z" };
  const writer: RemoteIssueWriter = (target, edit) =>
    writeIssue({
      target,
      edit,
      ask: async () => ({ sent: true, status: 200, headers: {}, body: JSON.stringify(remoteNow) }),
      send: async (change) => (patched.push(change), { sent: true, status: 200, headers: {}, body: JSON.stringify(remoteNow) }),
    });
  const { status, body } = await close(writer);
  expect(status).toBe(409);
  expect(body.message).toContain("changed on GitHub since the last sync");
  expect(patched).toEqual([]);
  expect(recorded()).toMatchObject({ state: "open", events: 1 });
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
