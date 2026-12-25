// A person's edit of a mirrored issue meets another value on GitHub, or GitHub does not take it: the dialog that asks which value to keep,
// what each of its buttons sends, and the issue's list of what waits. The page is rendered against a running dashboard; GitHub is a stand-in.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Dashboard, startDashboard } from "../../../src/dashboard/index.ts";
import { type Actor, openProjectStore, type RemoteIssueWriter, type Store, writeSetting } from "../../../src/engine/index.ts";
import type { ConflictRun, ConflictStep } from "./conflict-render.ts";
import { github } from "./github-issue.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
let project: string;
let issueId: string;
let dashboard: Dashboard | undefined;
let remote: ReturnType<typeof github>;

function onRecord<T>(work: (store: Store) => T, create = false): T {
  const opened = openProjectStore(project, { create });
  if (!opened.ok) throw opened.error;
  try {
    return work(opened.store);
  } finally {
    opened.store.close();
  }
}

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-dashboard-conflict-")));
  remote = github();
  onRecord((store) => {
    writeSetting(store, HUMAN, "sync", { issues: { direction: "bidirectional", push: ["fields"] } });
    issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "Mirrored", body: "", remote: "github.com/o/r", remote_id: "I1", remote_url: "https://github.com/o/r/issues/1", remote_updated_at: "2026-11-26T00:00:00Z" });
  }, true);
});

afterEach(async () => {
  await dashboard?.stop();
  dashboard = undefined;
  rmSync(project, { recursive: true, force: true });
});

/** Runs the steps on the issue's page, with `writer` between the dashboard and the stand-in; answers what it showed and sent. */
async function onPage(steps: ConflictStep[], writer: RemoteIssueWriter = remote.writer): Promise<ConflictRun & { last: ConflictRun["views"][number] }> {
  dashboard ??= startDashboard({ projectDir: project, port: 0, remoteIssues: writer });
  const child = Bun.spawn([process.execPath, path.join(import.meta.dir, "conflict-render.ts"), dashboard.url, `#/issues/${issueId}`, JSON.stringify(steps)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(err);
  const run = JSON.parse(out) as ConflictRun;
  return { ...run, last: run.views.at(-1)! };
}

const DIALOG = "[data-dialog]";
const edit = (fields: { title?: string; body?: string }): ConflictStep[] => [
  { press: "[data-edit-issue]" },
  ...(fields.title === undefined ? [] : [{ type: "form label input", text: fields.title }]),
  ...(fields.body === undefined ? [] : [{ type: "form textarea.h-40", text: fields.body }]),
  { press: "form button[type=submit]" },
];
const keep = (side: "mine" | "theirs", field: string): ConflictStep => ({ press: `[data-conflict=${field}] [data-keep=${side}]` });
const retitledOnGitHub = (title: string) => remote.change({ title }, "RenamedTitleEvent");
const changesLeft = () => onRecord((store) => store.pendingChanges.outstanding(issueId));
/** The stand-in's writer, which first tells `before` which call this is, counted from 1. */
const counting = (before: (call: number) => void): RemoteIssueWriter => {
  let calls = 0;
  return async (...asked) => (before(++calls), remote.writer(...asked));
};
const OUT_OF_REACH: RemoteIssueWriter = async () => ({ ok: false, why: "GitHub could not be reached", temporary: true });
const tokensIn = (post: ConflictRun["posts"][number]) => post.body["replace_remote"] as Record<string, string>;

describe("a conflict", () => {
  test("opens a dialog with both values, when GitHub's changed and by whom, on the button that changes nothing there; text from GitHub is text", async () => {
    retitledOnGitHub('<img src="x"> Theirs');
    const { last, posts } = await onPage([...edit({ title: "Mine" }), { shows: DIALOG }]);
    expect(last.dialog).toMatchObject({ name: "Choose which value to keep", keepAll: [], images: 0 });
    const { title } = last.dialog!.fields;
    expect(title!.mine).toBe("Your valueMineKeep mine");
    expect(title!.theirs).toBe(`GitHub's value<img src="x"> TheirsKeep GitHub's`);
    expect(title!.text).toMatch(/^TitleChanged on GitHub \S.* by ann/);
    expect(last.focus).toBe("Keep GitHub's: Title");
    expect(posts).toHaveLength(1);
    expect(last).toMatchObject({ title: "Mirrored", sync: ["Conflict"], form: null });
  });

  test("Keep mine sends the same change with the token shown, which replaces GitHub's value", async () => {
    retitledOnGitHub("Theirs");
    const { last, posts } = await onPage([...edit({ title: "Mine" }), keep("mine", "title"), { gone: DIALOG }]);
    expect(posts.map(({ path: at }) => at.split("/").at(-1))).toEqual(["edit", "edit"]);
    expect(posts[1]!.body).toEqual({ updated_at: expect.any(String), title: "Mine", replace_remote: { title: expect.any(String) } });
    expect(remote.sent).toEqual([{ title: "Mine" }]);
    expect(last).toMatchObject({ title: "Mine", sync: ["Synced"], waiting: {}, dialog: null });
  });

  test("Keep GitHub's takes the edit back and sends GitHub nothing", async () => {
    retitledOnGitHub("Theirs");
    const { last, posts } = await onPage([...edit({ title: "Mine" }), keep("theirs", "title"), { gone: DIALOG }]);
    expect(posts[1]!.body).toEqual({ updated_at: expect.any(String), take_remote: ["title"] });
    expect(remote.sent).toEqual([]);
    expect(changesLeft()).toEqual([]);
    expect(last).toMatchObject({ sync: ["Synced"], waiting: {}, focus: "Edit" });
  });

  test("Escape, the close button and a press outside send nothing; the edit waits on the issue, and Choose asks again", async () => {
    retitledOnGitHub("Theirs");
    const { views, posts } = await onPage([
      ...edit({ title: "Mine" }),
      { shows: DIALOG },
      { key: "Escape" },
      { press: "[data-waiting-change=title] button" },
      { press: "[data-dialog] button[title^=Close]" },
      { press: "[data-waiting-change=title] button" },
      { press: "[data-dialog-backdrop]" },
    ]);
    expect(views[4]).toMatchObject({ dialog: null, form: null, focus: "Choose: Title", sync: ["Conflict"], title: "Mirrored" });
    expect(views[4]!.waiting["title"]).toMatch(/^TitleConflictsince .*Mine/);
    expect(views[5]!.dialog!.fields["title"]).toMatchObject({ mine: "Your valueMineKeep mine", theirs: "GitHub's valueTheirsKeep GitHub's" });
    expect([views[6]!.dialog, views[8]!.dialog]).toEqual([null, null]);
    expect(posts).toHaveLength(1);
    expect(remote.sent).toEqual([]);
  });

  test("a newer value on GitHub is shown and asked about, and only its own token replaces it", async () => {
    retitledOnGitHub("Theirs");
    const writer = counting((call) => call === 2 && retitledOnGitHub("Theirs again"));
    const { views, posts } = await onPage([...edit({ title: "Mine" }), keep("mine", "title"), { shows: "[data-conflict=title]", text: "GitHub's value changed again" }, keep("mine", "title"), { gone: DIALOG }], writer);
    expect(views[4]!.dialog!.fields["title"]!.theirs).toContain("Theirs again");
    expect(views[4]!.focus).toBe("Keep GitHub's: Title");
    expect(tokensIn(posts[1]!)["title"]).not.toBe(tokensIn(posts[2]!)["title"]!);
    expect(remote.sent).toEqual([{ title: "Mine" }]);
  });

  test("of two fields, a choice already made stays while the other is asked again, and goes out with its answer", async () => {
    remote.change({ title: "Theirs", body: "Their body" }, "RenamedTitleEvent");
    const writer = counting((call) => call === 2 && remote.change({ body: "Their newer body" }));
    const { views, posts } = await onPage(
      [...edit({ title: "Mine", body: "My body" }), { shows: DIALOG }, { press: "[data-keep-all=mine]" }, { shows: "[data-conflict=body]", text: "GitHub's value changed again" }, keep("theirs", "body"), { gone: DIALOG }],
      writer,
    );
    expect(views[4]!.dialog!.keepAll).toEqual(["Keep all mine", "Keep all GitHub's"]);
    const { title, body } = views[6]!.dialog!.fields;
    expect(title!.text).toContain("You chose to keep yours");
    expect(title!.text).not.toContain("changed again");
    expect(body!.theirs).toContain("Their newer body");
    const [, all, rest] = posts;
    expect(all!.body).toMatchObject({ title: "Mine", body: "My body", replace_remote: { title: expect.any(String), body: expect.any(String) } });
    expect(rest!.body).toEqual({ updated_at: expect.any(String), title: "Mine", replace_remote: { title: tokensIn(all!)["title"] }, take_remote: ["body"] });
    expect(remote.sent).toEqual([{ title: "Mine" }]);
    expect(remote.issue()).toMatchObject({ title: "Mine", body: "Their newer body" });
  });

  test("one field answered of two leaves the other open, and never sends it", async () => {
    remote.change({ title: "Theirs", body: "Their body" }, "RenamedTitleEvent");
    const { views, posts } = await onPage([...edit({ title: "Mine", body: "My body" }), keep("mine", "title"), { gone: "[data-conflict=title]" }, { key: "Escape" }]);
    expect(Object.keys(views[5]!.dialog!.fields)).toEqual(["body"]);
    expect(Object.keys(posts[1]!.body)).not.toContain("body");
    expect(remote.issue()).toMatchObject({ title: "Mine", body: "Their body" });
    expect(Object.keys(views[6]!.waiting)).toEqual(["body"]);
  });

  test("a body shows both texts with the lines only one has marked by a sign and in words, and names nobody GitHub does not name", async () => {
    remote.change({ body: "One\nTwo of theirs\nThree" });
    const { last } = await onPage([...edit({ body: "One\nTwo of mine\nThree" }), { shows: DIALOG }]);
    expect(last.dialog!.only).toEqual(["+only in yours: Two of mine", "−only in GitHub's: Two of theirs"]);
    const { text, mine } = last.dialog!.fields["body"]!;
    expect(mine).toContain("1 line only in yours, marked +");
    expect(text).not.toContain(" by ");
  });

  test("labels chosen in the sidebar open it, saying what each side added, and the field says its edit is not made", async () => {
    remote.change({ labels: [{ name: "theirs" }] }, "LabeledEvent");
    const { last } = await onPage([{ press: "[data-choice-menu=Labels] button" }, { press: "[data-choice-menu=Labels] [role=menuitemcheckbox]" }, { shows: DIALOG }]);
    const [mine] = changesLeft().map(({ value }) => (value as string[])[0]!);
    expect(last.dialog!.fields["labels"]!.mine).toBe(`Your value${mine}Added: ${mine}Keep mine`);
    expect(last.dialog!.fields["labels"]!.theirs).toBe("GitHub's valuetheirsAdded: theirsKeep GitHub's");
    expect(last.sections["Labels"]).toContain(`GitHub holds another value than yours: ${mine}`);
    expect(last.sections["Labels"]).not.toContain("Not saved");
  });

  test("a choice made while another field's meets a conflict is saved while the dialog asks, and Keep mine takes its turn after it", async () => {
    onRecord((store) => writeSetting(store, HUMAN, "account", "mona"));
    remote.change({ labels: [{ name: "theirs" }] }, "LabeledEvent");
    let running = 0;
    let mostAtOnce = 0;
    const slow: RemoteIssueWriter = async (...asked) => {
      mostAtOnce = Math.max(mostAtOnce, ++running);
      await Bun.sleep(400);
      return remote.writer(...asked).finally(() => (running -= 1));
    };
    const { posts, last } = await onPage(
      [
        { press: "[data-choice-menu=Labels] button" },
        { press: "[data-choice-menu=Labels] [role=menuitemcheckbox]" },
        { press: "[data-choice-menu=Assignees] button" },
        { press: "[data-choice-menu=Assignees] [role=menuitemcheckbox]" },
        { shows: DIALOG },
        keep("mine", "labels"),
        { gone: DIALOG },
      ],
      slow,
    );
    expect(posts.map(({ body: { updated_at: _, replace_remote: __, ...fields } }) => Object.keys(fields))).toEqual([["labels"], ["assignees"], ["labels"]]);
    expect(remote.sent.map((fields) => Object.keys(fields))).toEqual([["assignees"], ["labels"]]);
    expect(mostAtOnce).toBe(1);
    expect(last).toMatchObject({ waiting: {}, sync: ["Synced"], alerts: [] });
    expect(last.sections["Assignees"]).toContain("mona");
    expect(changesLeft()).toEqual([]);
  });

  test("a close that meets a value nobody read opens it too, and Keep mine closes the issue", async () => {
    onRecord((store) => (issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "Old", body: "", remote: "github.com/o/r", remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" })));
    const { views, posts } = await onPage([{ press: "[data-close-issue]" }, { shows: DIALOG }, keep("mine", "state"), { gone: DIALOG }]);
    expect(views[1]!.dialog!.fields["state"]).toMatchObject({ mine: "Your valueClosedKeep mine", theirs: "GitHub's valueOpenKeep GitHub's" });
    expect(posts.map(({ path: at }) => at.split("/").at(-1))).toEqual(["close", "edit"]);
    expect(posts[1]!.body).toEqual({ updated_at: expect.any(String), state: "closed", replace_remote: { state: expect.any(String) } });
    expect(onRecord((store) => store.getIssue(issueId)!.state)).toBe("closed");
  });

  test("a refused edit that was not kept stays in the form as typed, with no dialog", async () => {
    const { last } = await onPage([...edit({ title: "Mine" }), { shows: "form [role=alert]" }], async () => ({ ok: false, why: "GitHub says no" }));
    expect(last).toMatchObject({ dialog: null, waiting: {}, sync: ["Synced"] });
    expect(last.form![0]).toBe("Mine");
  });
});

describe("an edit GitHub has not taken", () => {
  test("is listed on the issue as Pending with why, never as done, and Take back drops it", async () => {
    const { views, posts, last } = await onPage([...edit({ title: "Mine" }), { shows: "[data-waiting-change=title]" }, { press: "[data-waiting-change=title] button" }, { gone: "[data-waiting]" }], OUT_OF_REACH);
    expect(views[3]!.waiting["title"]).toMatch(/^TitlePendingsince .*MineGitHub could not be reachedTake back$/);
    expect(views[3]).toMatchObject({ title: "Mirrored", sync: ["Pending"], form: null, dialog: null, alerts: [] });
    expect(posts[1]!.body).toEqual({ updated_at: expect.any(String), take_remote: ["title"] });
    expect(last.sync).toEqual(["Synced"]);
    expect(changesLeft()).toEqual([]);
  });

  test("says GitHub may already hold it when the answer never came, also once it is taken back", async () => {
    const lost: RemoteIssueWriter = async (...asked) => (await remote.writer(...asked), { ok: false, why: "the connection died", temporary: true, unheard: true });
    const { views, last } = await onPage([...edit({ title: "Mine" }), { shows: "[data-waiting-change=title]" }, { press: "[data-waiting-change=title] button" }, { shows: "[data-waiting] [role=status]", text: "GitHub may already hold it" }], lost);
    expect(views[3]!.waiting["title"]).toContain("GitHub may already hold it");
    expect(last.waiting).toEqual({});
  });
});

test("each read that lists issues gives an issue's waiting state, a conflict before a wait", async () => {
  onRecord((store) => {
    const kept = { issueId, value: "x", base: "y", baseUpdatedAt: null, askedAt: "2026-12-25T00:00:00Z", why: null, theirs: null };
    store.pendingChanges.keep(HUMAN, { ...kept, field: "title", state: "conflict" });
    store.pendingChanges.keep(HUMAN, { ...kept, field: "body", state: "waiting" });
  });
  const [waits, untouched] = onRecord((store) => [store.createIssue(HUMAN, { title: "Waits" }), store.createIssue(HUMAN, { title: "Untouched" })]);
  onRecord((store) => store.pendingChanges.keep(HUMAN, { issueId: waits!, field: "title", value: "x", base: "y", baseUpdatedAt: null, askedAt: "2026-12-25T00:00:00Z", why: null, theirs: null, state: "waiting" }));
  dashboard = startDashboard({ projectDir: project, port: 0 });
  const rows = (await (await fetch(new URL("api/issues", dashboard.url))).json()) as { id: string; pending_change: string | null }[];
  expect(Object.fromEntries(rows.map((row) => [row.id, row.pending_change]))).toEqual({ [issueId]: "conflict", [waits!]: "waiting", [untouched!]: null });
});
