// The edits somebody else made on GitHub of the user's own texts, through a running dashboard: what the reads of an issue and of a pull
// request give of them, and what the two write routes do with the user's answers. GitHub is a stand-in: no network.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dashboard } from "../../../src/dashboard/index.ts";
import type { AnsweredRemoteEdit } from "../../../src/dashboard/web/api/index.ts";
import { type Actor, type ShownRemoteEdit, type Store, writeSetting } from "../../../src/engine/index.ts";
import { github } from "./github-issue.ts";
import { onRecordAt } from "./record.ts";
import { startDashboard } from "./start-dashboard.ts";

setDefaultTimeout(30_000);

// A non-literal path keeps the pages, which the dashboard's own tsconfig checks, out of the root typecheck.
const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { refusedWords } = (await import(path.join(WEB, "views", "issues", "refusedWords.ts"))) as { refusedWords(answer: AnsweredRemoteEdit, token: string): string };

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
const REMOTE = "github.com/o/r";
const ann = { login: "ann", at: "2026-12-20T10:00:00Z", yours: false };
const BODY = "## Required outcomes\n\n- [ ] It works";
const TICKED = BODY.replace("[ ]", "[x]");
const ANSWER = "remote-edits/answer";

type Owner = { issueId: string } | { commentId: string };
let project: string;
let dashboard: Dashboard;
let polls: number;
let ids: { issue: string; note: string; pull: string; comment: string };

const onRecord = <T>(work: (store: Store) => T, create = false): T => onRecordAt(project, work, create);

/** Ann's edit of a text as the syncer notes and judges it. */
function edited(owner: Owner, field: "title" | "body", theirs: string, { inForce = "Mine", state = "open" as "open" | "ticked" } = {}): string {
  return onRecord((store) => {
    store.remoteEdits.arrive(SYNCER, owner, { field, inForce, theirs, attribution: { decided_by: null, agent_family: null }, address: `https://${REMOTE}/issues/1`, remoteUpdatedAt: null });
    const { id, token } = store.remoteEdits.liveOf(owner, field)!;
    store.remoteEdits.judge(SYNCER, { id, token }, { state, editors: [ann], sure: true, tickers: new Map([["It works", ann]]) });
    return id;
  });
}

const setDirection = (direction: "pull" | "bidirectional") => onRecord((store) => writeSetting(store, HUMAN, "sync", { issues: { direction, push: direction === "pull" ? [] : ["fields"] } }));

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-others-")));
  onRecord((store) => {
    const repo_id = store.registerRepo(HUMAN, null);
    const issue = store.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: BODY, repo_id, remote: REMOTE, remote_id: "I1", remote_url: `https://${REMOTE}/issues/1`, remote_updated_at: "2026-11-26T00:00:00Z" });
    const note = store.appendComment(HUMAN, { issueId: issue, kind: "note", body: "Mine" });
    const pull = store.mirror.createMirrored(SYNCER, "pull_request", { url: `https://${REMOTE}/pull/7`, repo_id, state: "open", remote: REMOTE, remote_id: "P7" });
    const comment = store.mirror.createMirrored(SYNCER, "comment", { pull_request_id: pull, kind: "comment", body: "Mine", remote: REMOTE, remote_id: "C1", remote_url: `https://${REMOTE}/pull/7#issuecomment-1` });
    ids = { issue, note, pull, comment };
  }, true);
  setDirection("bidirectional");
  polls = 0;
  const remote = github();
  remote.change({ title: "Theirs", body: BODY });
  dashboard = startDashboard({ projectDir: project, port: 0, remoteIssues: remote.writer, onRecordRead: async () => void (polls += 1) });
});

afterEach(async () => {
  await dashboard.stop();
  rmSync(project, { recursive: true, force: true });
});

const api = async (at: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
  const res = await fetch(new URL(`api/${at}`, dashboard.url), init);
  return { status: res.status, body: await res.json() };
};
async function post(at: string, body: unknown, headers: Record<string, string> = {}) {
  const { token } = (await api("token")).body;
  return api(at, { method: "POST", headers: { "content-type": "application/json", "x-tmb-token": token, ...headers }, body: JSON.stringify(body) });
}
const issueEdits = async (): Promise<ShownRemoteEdit[]> => (await api(`issues/${ids.issue}`)).body.remote_edits;
const pullEdits = async (): Promise<ShownRemoteEdit[]> => (await api(`pull-requests/${ids.pull}`)).body.remote_edits;
const newestActor = (id: string) => onRecord((store) => store.history(id).at(-1)!.actor);

describe("the reads", () => {
  test("give each waiting and kept edit of the issue's texts and of the pull request's comments, each on its own page", async () => {
    expect([await issueEdits(), await pullEdits()]).toEqual([[], []]);
    const title = edited({ issueId: ids.issue }, "title", "Theirs");
    const note = edited({ commentId: ids.note }, "body", "Their note");
    const comment = edited({ commentId: ids.comment }, "body", "Their comment");
    onRecord((store) => store.remoteEdits.answer(HUMAN, note, "mine"));
    expect(await issueEdits()).toEqual([
      { id: title, target: { kind: "issue", id: ids.issue }, field: "title", mine: "Mine", theirs: "Theirs", editors: [ann], sure: true, token: expect.any(String), state: "open", why: null },
      expect.objectContaining({ id: note, target: { kind: "note", id: ids.note }, field: "body", theirs: "Their note", state: "kept" }),
    ]);
    expect(await pullEdits()).toEqual([expect.objectContaining({ id: comment, target: { kind: "comment", id: ids.comment }, mine: "Mine", theirs: "Their comment", state: "open" })]);
  });

  test("say why a kept text would stay in tmb alone", async () => {
    setDirection("pull");
    edited({ issueId: ids.issue }, "title", "Theirs");
    expect((await issueEdits())[0]!.why).toContain("tmb does not put your text back on GitHub");
  });

  test("leave an edit out that a change of the user's own waits on, whose conflict names the editors", async () => {
    edited({ issueId: ids.issue }, "title", "Theirs");
    const { issue } = (await api(`issues/${ids.issue}`)).body;
    expect((await post(`issues/${ids.issue}/edit`, { updated_at: issue.updated_at, title: "Mine, newer" })).status).toBe(409);
    const { remote_edits, pending } = (await api(`issues/${ids.issue}`)).body;
    expect(remote_edits).toEqual([]);
    expect(pending).toMatchObject([{ field: "title", state: "conflict", theirs: "Theirs", theirsEditors: [ann], theirsSure: true }]);
  });
});

describe("the edited titles", () => {
  const titles = async (query = ""): Promise<any> => (await api(`remote-edits${query}`)).body;

  test("are the open ones alone, each with its issue: no other text, and none answered", async () => {
    expect(await titles()).toEqual([]);
    const [kept, another] = onRecord((store) => ["I2", "I3"].map((remote_id) => store.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: "", repo_id: store.registerRepo(HUMAN, null), remote: REMOTE, remote_id, remote_url: `https://${REMOTE}/issues/${remote_id.slice(1)}`, remote_updated_at: "2026-11-26T00:00:00Z" }))) as [string, string];
    const id = edited({ issueId: ids.issue }, "title", "Theirs");
    edited({ issueId: ids.issue }, "body", "Their body", { inForce: BODY });
    edited({ commentId: ids.comment }, "body", "Their comment");
    const answered = edited({ issueId: kept }, "title", "Theirs");
    onRecord((store) => store.remoteEdits.answer(HUMAN, answered, "mine"));
    expect(await titles()).toEqual([
      { on: { kind: "issue", id: ids.issue, title: "Mine", url: `https://${REMOTE}/issues/1`, repo: null }, edit: { id, target: { kind: "issue", id: ids.issue }, field: "title", mine: "Mine", theirs: "Theirs", editors: [ann], sure: true, token: expect.any(String), state: "open", why: null } },
    ]);
    edited({ issueId: another }, "title", "Theirs");
    expect(await titles()).toHaveLength(2);
  });

  test("are those of the chosen repo in a workspace, and of every repo with none chosen", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-titles-")));
    const repos = ["api", "web"];
    for (const name of repos) {
      mkdirSync(path.join(root, name));
      Bun.spawnSync(["git", "init", "-q"], { cwd: path.join(root, name) });
    }
    const alone = project;
    project = root;
    let workspace: Dashboard | undefined;
    try {
      const issues = onRecord((store) => {
        writeSetting(store, HUMAN, "repos", { api: { base_branch: "main" }, web: { base_branch: "main" } });
        return repos.map((name, at) => store.mirror.createMirrored(SYNCER, "issue", { title: "Mine", body: "", repo_id: store.registerRepo(HUMAN, name), remote: REMOTE, remote_id: `W${at}`, remote_url: `https://${REMOTE}/issues/${at + 1}` }));
      }, true);
      for (const issueId of issues) edited({ issueId }, "title", "Theirs");
      workspace = startDashboard({ projectDir: root, port: 0, remoteIssues: github().writer });
      const reposOf = async (query: string) => ((await (await fetch(new URL(`api/remote-edits${query}`, workspace!.url))).json()) as { on: { repo: string } }[]).map(({ on }) => on.repo);
      expect(await reposOf("")).toEqual(repos);
      expect(await reposOf("?repo=web")).toEqual(["web"]);
    } finally {
      await workspace?.stop();
      project = alone;
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("an answer", () => {
  test("for GitHub's text takes it, as the user, and starts a due poll", async () => {
    const id = edited({ issueId: ids.issue }, "title", "Theirs");
    const [{ token }] = (await issueEdits()) as [ShownRemoteEdit];
    const before = polls;
    expect(await post(ANSWER, { answers: [{ id, token, keep: "remote" }] })).toEqual({ status: 200, body: { answers: [{ id, result: "taken" }] } });
    expect(polls).toBe(before + 1);
    expect(newestActor(id)).toEqual(HUMAN);
    const { issue, remote_edits } = (await api(`issues/${ids.issue}`)).body;
    expect([issue.title, remote_edits]).toEqual(["Theirs", []]);
  });

  test("for the user's own keeps it, and the edit shows as kept", async () => {
    const id = edited({ commentId: ids.comment }, "body", "Their comment");
    const [{ token }] = (await pullEdits()) as [ShownRemoteEdit];
    expect((await post(ANSWER, { answers: [{ id, token, keep: "mine" }] })).body.answers).toMatchObject([{ id, result: "kept", edit: { state: "kept" } }]);
    expect(await pullEdits()).toMatchObject([{ id, mine: "Mine", state: "kept" }]);
  });

  test("to an older text is refused with the newer one, and holds back no other of the call", async () => {
    const title = edited({ issueId: ids.issue }, "title", "Theirs");
    const text = edited({ issueId: ids.issue }, "body", "Their body", { inForce: BODY });
    const shown = await issueEdits();
    const tokenOf = (id: string) => shown.find((edit) => edit.id === id)!.token;
    edited({ issueId: ids.issue }, "title", "Theirs, again");
    const { status, body } = await post(ANSWER, { answers: [{ id: title, token: tokenOf(title), keep: "remote" }, { id: text, token: tokenOf(text), keep: "remote" }] });
    expect(status).toBe(200);
    expect(body.answers).toEqual([{ id: title, result: "refused", why: expect.any(String), edit: expect.objectContaining({ theirs: "Theirs, again", state: "open" }) }, { id: text, result: "taken" }]);
    expect(body.answers[0].edit.token).not.toBe(tokenOf(title));
    const { issue, remote_edits } = (await api(`issues/${ids.issue}`)).body;
    expect([issue.title, issue.body, remote_edits.length]).toEqual(["Mine", "Their body", 1]);
  });
});

test("each refusal the engine words for the user is shown in the page's own words", async () => {
  const over = edited({ issueId: ids.issue }, "body", "Their body", { inForce: BODY });
  const title = edited({ issueId: ids.issue }, "title", "Theirs");
  const blank = edited({ commentId: ids.comment }, "body", "");
  const note = edited({ commentId: ids.note }, "body", "Their note");
  const tokens = new Map([...(await issueEdits()), ...(await pullEdits())].map(({ id, token }) => [id, token]));
  const later = new Date(Date.now() + 60_000).toISOString();
  onRecord((store) => {
    store.remoteEdits.end(SYNCER, { issueId: ids.issue }, "body");
    store.remoteEdits.answer(HUMAN, note, "mine");
    store.remoteEdits.beginSend(SYNCER, note, later);
    store.pendingChanges.keep(HUMAN, { issueId: ids.issue, field: "title", value: "Mine, newer", base: "Mine", baseUpdatedAt: null, askedAt: "2026-12-25T00:00:00Z", why: null, theirs: null, state: "waiting" });
  });
  const answers = [over, title, blank, note].map((id) => ({ id, token: tokens.get(id)!, keep: "remote" }));
  const refused = (await post(ANSWER, { answers })).body.answers as AnsweredRemoteEdit[];
  expect(refused.every(({ why }) => why!.includes("the user"))).toBe(true);
  expect(refused.map((each) => refusedWords(each, tokens.get(each.id)!))).toEqual([
    "It is over: GitHub shows your text again.",
    "A change of your own to this title waits on this same text, so nothing was done. Answer both at once with that change, on the issue's page.",
    "The comment has no text on GitHub, and tmb keeps no comment without one, so nothing was done. You can only keep your own.",
    "Your text is being put back on GitHub now, so nothing was done. Answer once that is over.",
  ]);
});

test("a tick by somebody else is shown with who made it, and confirmed as the user", async () => {
  const id = edited({ issueId: ids.issue }, "body", TICKED, { inForce: BODY, state: "ticked" });
  onRecord((store) => store.mirror.updateMirrored(SYNCER, "issue", ids.issue, { body: TICKED }));
  const ticks = async () => (await api(`issues/${ids.issue}`)).body.ticks_to_confirm;
  expect(await ticks()).toEqual([{ id, outcomes: [{ outcome: "It works", tickedBy: ann }] }]);
  const before = polls;
  expect(await post("ticks/confirm", { ids: [id] })).toEqual({ status: 200, body: { confirmed: [{ id, result: "confirmed" }] } });
  expect(polls).toBe(before + 1);
  expect(newestActor(id)).toEqual(HUMAN);
  expect(await ticks()).toEqual([]);
  expect((await post("ticks/confirm", { ids: [id] })).body.confirmed).toEqual([{ id, result: "refused", why: expect.any(String) }]);
});

test("both routes take their one key alone, and only with the page's token", async () => {
  const id = edited({ issueId: ids.issue }, "title", "Theirs");
  const [{ token }] = (await issueEdits()) as [ShownRemoteEdit];
  const answers = [{ id, token, keep: "remote" }];
  for (const [at, body] of [[ANSWER, { answers, said: "Yes" }], ["ticks/confirm", { ids: [id], actor: "planner" }], [ANSWER, {}], [ANSWER, { answers: [{ ...answers[0], said: "Yes" }] }]] as const) {
    expect(await post(at, body)).toMatchObject({ status: 400, body: { error: "invalid_input" } });
  }
  expect((await post(ANSWER, { answers }, { "x-tmb-token": "another" })).status).toBe(403);
  expect(await issueEdits()).toMatchObject([{ id, state: "open" }]);
});
