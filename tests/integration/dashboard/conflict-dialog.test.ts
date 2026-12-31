// A person's edit of a mirrored issue meets another value on GitHub, or GitHub does not take it: the dialog that asks which value to keep,
// what each of its buttons sends, and the issue's list of what waits. The page is rendered against a running dashboard; GitHub is a stand-in.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Dashboard } from "../../../src/dashboard/index.ts";
import { type Actor, openProjectStore, type RemoteIssueWriter, sendPendingChanges, type Store, writeSetting } from "../../../src/engine/index.ts";
import type { ConflictRun, ConflictStep } from "./conflict-render.ts";
import { github } from "./github-issue.ts";
import { onRecordAt } from "./record.ts";
import { startDashboard } from "./start-dashboard.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const SYNCER: Actor = { kind: "tmb", source: "syncer" };
let project: string;
let issueId: string;
let dashboard: Dashboard | undefined;
let remote: ReturnType<typeof github>;

const onRecord = <T>(work: (store: Store) => T, create = false): T => onRecordAt(project, work, create);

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
/** Guards the labels as a conflict shown before does: a list merges, so it is asked about only then. */
const guardLabels = () => onRecord((store) => store.remoteGuards.set(issueId, "labels", { setAt: "2026-11-26T00:00:00Z", sent: false, read: false }));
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
      { focused: "Keep GitHub's: Title" },
      { key: "Escape" },
      { gone: DIALOG },
      { focused: "Choose: Title" },
      { press: "[data-waiting-change=title] button" },
      { shows: DIALOG },
      { press: "[data-dialog] button[title^=Close]" },
      { gone: DIALOG },
      { press: "[data-waiting-change=title] button" },
      { shows: DIALOG },
      { press: "[data-dialog-backdrop]" },
      { gone: DIALOG },
    ]);
    expect(views[6]).toMatchObject({ dialog: null, form: null, focus: "Choose: Title", sync: ["Conflict"], title: "Mirrored" });
    expect(views[6]!.waiting["title"]).toMatch(/^TitleConflictsince .*Mine/);
    expect(views[8]!.dialog!.fields["title"]).toMatchObject({ mine: "Your valueMineKeep mine", theirs: "GitHub's valueTheirsKeep GitHub's" });
    expect([views[10]!.dialog, views[14]!.dialog]).toEqual([null, null]);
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

  test("says to pick a value or ask the agent, with a question that names the fields still open and is copied as shown", async () => {
    remote.change({ title: "Theirs", body: "Their body" }, "RenamedTitleEvent");
    const copy: ConflictStep = { press: `${DIALOG} button[aria-label="Copy the question"]` };
    const { views, copied } = await onPage([...edit({ title: "Mine", body: "My body" }), { shows: DIALOG }, copy, keep("theirs", "title"), { gone: "[data-conflict=title]" }, copy, { key: "Escape" }]);
    const both = '@bro What is the conflict on the title and the body of "Mirrored" (o/r#1)?';
    const one = '@bro What is the conflict on the body of "Mirrored" (o/r#1)?';
    expect(views[4]!.dialog).toMatchObject({ agentQuestion: both, help: expect.stringContaining("Pick one value for each, or ask the agent:") });
    expect(views[4]!.focus).toBe("Keep GitHub's: Title");
    expect(views[7]!.dialog).toMatchObject({ agentQuestion: one, help: expect.stringContaining("Pick one value, or ask the agent:") });
    expect(copied).toEqual([both, one]);
    expect(views.at(-1)!.dialog).toBeNull();
  });

  test("a body shows both texts with the lines only one has marked by a sign and in words, and names nobody GitHub does not name", async () => {
    remote.change({ body: "One\nTwo of theirs\nThree" });
    const { last } = await onPage([...edit({ body: "One\nTwo of mine\nThree" }), { shows: DIALOG }]);
    expect(last.dialog!.only).toEqual(["+only in yours: Two of mine", "−only in GitHub's: Two of theirs"]);
    const { text, mine } = last.dialog!.fields["body"]!;
    expect(mine).toContain("1 line only in yours, marked +");
    expect(text).not.toContain(" by ");
  });

  describe("of a body", () => {
    const REPLACES = "Keep mine replaces GitHub's whole text with this one.";
    const CHECK_FIRST = "First check the lines marked − on GitHub's side.";
    const SAVED = "One\nTwo\nThree\nFour\nFive";
    const THEIRS = "One\nTwo of theirs\nThree\nFour\nFive of theirs";
    const MINE = "One\nTwo of mine\nThree\nFour\nFive";
    const saveBody = () => {
      remote.change({ body: SAVED });
      onRecord((store) => store.mirror.updateMirrored(SYNCER, "issue", issueId, { body: SAVED }));
    };

    test("merged with GitHub's says that Keep mine replaces the whole text, and which lines to check first", async () => {
      saveBody();
      remote.change({ body: THEIRS });
      const { last } = await onPage([...edit({ body: MINE }), { shows: DIALOG }]);
      const { mine, theirs } = last.dialog!.fields["body"]!;
      expect(mine).toContain(`${REPLACES} ${CHECK_FIRST}`);
      expect(mine).toContain("Five of theirs");
      expect(theirs).not.toContain(REPLACES);
      expect(last.dialog!.only).toEqual(["+only in yours: Two of mine", "−only in GitHub's: Two of theirs"]);
    });

    test("left unmerged after a lost answer says the same, and never that it holds GitHub's edits", async () => {
      saveBody();
      let isFirst = true;
      const lostOnce: RemoteIssueWriter = async (...asked) => {
        if (!isFirst) return remote.writer(...asked);
        isFirst = false;
        await remote.writer(...asked);
        remote.change({ body: THEIRS });
        return { ok: false, why: "the connection died", temporary: true, unheard: true };
      };
      const { last } = await onPage([...edit({ body: "One\nTwo at first\nThree\nFour\nFive" }), { shows: "[data-waiting-change=body]" }, ...edit({ body: MINE }), { shows: DIALOG }], lostOnce);
      const { mine } = last.dialog!.fields["body"]!;
      expect(mine).not.toContain("Five of theirs");
      expect(last.dialog!.only).toContain("−only in GitHub's: Five of theirs");
      expect(mine).toContain(`${REPLACES} ${CHECK_FIRST}`);
      expect(last.dialog!.help).not.toContain("already has");
    });

    test("with no known base says the same, and points to no line when GitHub's side has none of its own", async () => {
      onRecord((store) => (issueId = store.mirror.createMirrored(SYNCER, "issue", { title: "Never read", body: "", remote: "github.com/o/r", remote_id: "I2", remote_url: "https://github.com/o/r/issues/2" })));
      remote.change({ body: "One" });
      const { last } = await onPage([...edit({ body: "One\nMine" }), { shows: DIALOG }]);
      expect(changesLeft()[0]!.base).toBeUndefined();
      expect(last.dialog!.only).toEqual(["+only in yours: Mine"]);
      expect(last.dialog!.fields["body"]!.mine).toContain(REPLACES);
      expect(last.dialog!.help).not.toContain("First check");
    });
  });

  test("labels chosen in the sidebar open it, saying what each side added, and the field says its edit is not made", async () => {
    guardLabels();
    remote.change({ labels: [{ name: "theirs" }] }, "LabeledEvent");
    const { last } = await onPage([{ press: "[data-choice-menu=Labels] button" }, { press: "[data-choice-menu=Labels] [role=menuitemcheckbox]" }, { shows: DIALOG }]);
    const [mine] = changesLeft().map(({ value }) => (value as string[]).at(-1)!);
    expect(last.dialog!.fields["labels"]!.mine).toBe(`Your valuetheirs${mine}Added: ${mine}Keep mine`);
    expect(last.dialog!.fields["labels"]!.theirs).toBe("GitHub's valuetheirsNothing added or removedKeep GitHub's");
    expect(last.sections["Labels"]).toContain(`GitHub holds another value than yours: theirs, ${mine}`);
    expect(last.sections["Labels"]).not.toContain("Not saved");
  });

  test("a choice made while another field's meets a conflict is saved while the dialog asks, and Keep mine takes its turn after it", async () => {
    onRecord((store) => writeSetting(store, HUMAN, "account", "mona"));
    guardLabels();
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

describe("a value changed elsewhere while another field is being saved", () => {
  const pickAssignee: ConflictStep[] = [{ press: "[data-choice-menu=Assignees] button" }, { press: "[data-choice-menu=Assignees] [role=menuitemcheckbox]" }];
  /** Ann changes the issue on GitHub and the sync brings it in, both while the page's first write is on its way there. */
  const annChanges = (fields: Record<string, unknown>, columns = fields): RemoteIssueWriter => {
    let isFirst = true;
    return async (...asked) => {
      if (isFirst) {
        isFirst = false;
        await Bun.sleep(500);
        remote.change(fields);
        onRecord((store) => store.mirror.updateMirrored(SYNCER, "issue", issueId, columns));
      }
      return remote.writer(...asked);
    };
  };
  const sentFields = (posts: ConflictRun["posts"]) => posts.map(({ path: at, body: { updated_at: _, ...fields } }) => [at.split("/").at(-1), Object.keys(fields)]);

  beforeEach(() => onRecord((store) => writeSetting(store, HUMAN, "account", "mona")));

  for (const [field, typed, theirs] of [["title", { title: "Mine" }, "Ann's title"], ["title", { title: "Mine", body: "My body" }, "Ann's title"]] as const) {
    test(`a ${Object.keys(typed).join(" with a ")} typed in the editor is not sent over it: the page says so and keeps what was typed`, async () => {
      const steps = edit(typed);
      const { last, posts } = await onPage([...steps.slice(0, -1), ...pickAssignee, steps.at(-1)!, { shows: "form [role=alert]", text: field }], annChanges({ [field]: theirs }));
      expect(sentFields(posts)).toEqual([["edit", ["assignees"]]]);
      expect(last.form).toContain("Mine");
      expect(last.alerts.join()).toContain(`Changed elsewhere since you were shown it (${field}), so nothing was sent.`);
      expect(remote.issue()[field]).toBe(theirs);
      expect(onRecord((store) => store.getIssue(issueId)![field])).toBe(theirs);
    });
  }

  test("a title typed in the editor goes out over a change of another field, with nothing said", async () => {
    const [open, type, save] = edit({ title: "Mine" });
    const { last, posts } = await onPage([open!, type!, ...pickAssignee, save!, { gone: "form textarea.h-40" }], annChanges({ body: "Ann's body" }));
    expect(sentFields(posts)).toEqual([["edit", ["assignees"]], ["edit", ["title"]]]);
    expect(last).toMatchObject({ title: "Mine", alerts: [] });
    expect(remote.issue()).toMatchObject({ title: "Mine", body: "Ann's body" });
  });

  const pickLabel: ConflictStep[] = [{ press: "[data-choice-menu=Labels] button" }, { press: "[data-choice-menu=Labels] [role=menuitemcheckbox]", text: "area/tests" }];
  for (const { title, field, steps, before, picked, there, theirs } of [
    { title: "Labels", field: "labels", steps: pickLabel, before: pickAssignee, picked: "area/tests", there: { labels: [{ name: "theirs" }] }, theirs: "theirs" },
    { title: "Assignees", field: "assignees", steps: pickAssignee, before: pickLabel, picked: "mona", there: { assignees: [{ login: "ann" }] }, theirs: "ann" },
  ]) {
    test(`${field} picked in the sidebar are saved beside those Ann added`, async () => {
      const { last, posts } = await onPage([...before, ...steps, { shows: `[data-sidebar-section=${title}] [role=status]`, text: `${title} saved` }], annChanges(there, { [field]: [theirs] }));
      expect(sentFields(posts).at(-1)).toEqual(["edit", [field]]);
      expect(posts).toHaveLength(2);
      expect(remote.sent.at(-1)).toEqual({ [field]: [theirs, picked] });
      expect(onRecord((store) => store.getIssue(issueId)![field as "labels" | "assignees"])).toEqual([theirs, picked]);
      expect(last).toMatchObject({ waiting: {}, alerts: [] });
    });
  }

  test("a priority picked in the sidebar is not sent, and its field says so", async () => {
    const pickPriority: ConflictStep[] = [{ press: "[data-choice-menu=Priority] button" }, { press: "[data-choice-menu=Priority] [role=option]", text: "High" }, { press: "[data-choice-menu=Priority] button" }];
    const { last, posts } = await onPage([...pickAssignee, ...pickPriority, { shows: "[data-sidebar-section=Priority]", text: "changed elsewhere" }], annChanges({}, { priority: "urgent" }));
    expect(sentFields(posts)).toEqual([["edit", ["assignees"]]]);
    expect(last.sections["Priority"]).toContain("Priority: Urgent");
  });

  test("Close Issue is not sent over a status changed there, and a comment, which replaces nothing, is", async () => {
    const { last, posts } = await onPage(
      [...pickAssignee, { press: "[data-close-issue]" }, { type: "form textarea.min-h-24", text: "Seen" }, { press: "form.tmb-card button[type=submit]" }, { shows: "[role=alert]", text: "status" }, { shows: "main", text: "2 entries" }],
      annChanges({}, { status: "in_progress", status_category: "started" }),
    );
    expect(sentFields(posts)).toEqual([["edit", ["assignees"]], ["comment", ["body", "kind"]]]);
    expect(last.alerts.join()).toContain("Changed elsewhere since you were shown it (status)");
    expect(onRecord((store) => store.getIssue(issueId)!.state)).toBe("open");
  });
});

describe("a body edited in a form that stays open while the issue changes", () => {
  const TEXT = "One\nTwo\nThree";
  const MINE = "Mine\nTwo\nThree";
  const [open, ...typeAndSave] = edit({ body: MINE }) as [ConflictStep, ...ConflictStep[]];
  const FORM_GONE = { gone: "form textarea.h-40" };
  let servers: { stop: (force: boolean) => Promise<void> }[] = [];

  afterEach(async () => {
    await Promise.all(servers.map((server) => server.stop(true)));
    servers = [];
  });
  /** A step at which the test does `work` while the page waits. */
  const meanwhile = (work: () => unknown): { asksTest: string } => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        // The page's browser first asks by OPTIONS whether it may ask.
        if (request.method === "GET") await work();
        return new Response("ok", { headers: { "access-control-allow-origin": "*" } });
      },
    });
    servers.push(server);
    return { asksTest: String(server.url) };
  };
  /** Presses `answer` and closes the dialog while that answer is being sent, does `before`, and lets the answer go. */
  const escapeDuring = (answer: ConflictStep, ...before: ConflictStep[]): ConflictStep[] => {
    const { promise, resolve } = Promise.withResolvers<void>();
    return [{ ...meanwhile(() => promise), beforeNextSend: true }, answer, { shows: `${DIALOG} [role=status]`, text: "Sending your choice" }, { key: "Escape" }, { gone: DIALOG }, ...before, meanwhile(resolve), { answered: true }];
  };
  const SAVING = { shows: "form [role=status]", text: "Saving…" };
  /** Presses Save, does `before` while that save is being sent, and lets it go. */
  const duringSave = (...before: ConflictStep[]): ConflictStep[] => {
    const { promise, resolve } = Promise.withResolvers<void>();
    return [{ ...meanwhile(() => promise), beforeNextSend: true }, { press: "form button[type=submit]" }, SAVING, ...before, meanwhile(resolve), { answered: true }];
  };
  const TYPE_LATE: ConflictStep = { type: "form label input", text: "Typed late" };
  const HELD = { readOnly: [true, true, true], saveDisabled: true, status: expect.arrayContaining(["Saving…"]) };
  const FREE = { readOnly: [false, false, false], saveDisabled: false, status: expect.not.arrayContaining(["Saving…"]) };
  const recorded = () => onRecord((store) => store.getIssue(issueId)!);
  const syncIn = (fields: Record<string, unknown>) => onRecord((store) => store.mirror.updateMirrored(SYNCER, "issue", issueId, fields));
  const mirrored = () => {
    remote.change({ body: TEXT });
    syncIn({ body: TEXT });
  };
  const local = () => onRecord((store) => (issueId = store.createIssue(HUMAN, { title: "Local", body: TEXT })));
  const fieldsOf = (post: ConflictRun["posts"][number]) => {
    const { updated_at: _, ...fields } = post.body;
    return fields;
  };

  test("is merged with another line changed on a mirrored issue meanwhile", async () => {
    mirrored();
    const theirs = "One\nTwo\nAnn's";
    const annChanges = () => (remote.change({ body: theirs }), syncIn({ body: theirs }));
    const { last, posts } = await onPage([open, meanwhile(annChanges), { shows: "form [role=status]", text: "nothing you typed is lost" }, ...typeAndSave, FORM_GONE]);
    expect(posts.map(fieldsOf)).toEqual([{ body: MINE, base: { body: TEXT } }]);
    expect(remote.issue()["body"]).toBe("Mine\nTwo\nAnn's");
    expect(recorded().body).toBe("Mine\nTwo\nAnn's");
    expect(last).toMatchObject({ dialog: null, waiting: {}, alerts: [] });
  });

  test("is merged with another line changed on a local issue meanwhile", async () => {
    local();
    const { posts } = await onPage([open, { otherTabEdits: { body: "One\nTwo\nTheirs" } }, ...typeAndSave, FORM_GONE]);
    expect(posts.map(fieldsOf)).toEqual([{ body: MINE, base: { body: TEXT } }]);
    expect(recorded().body).toBe("Mine\nTwo\nTheirs");
  });

  for (const [field, theirs, selector] of [["title", "Theirs", "form label input"], ["milestone", "v1", "form input[list]"]] as const) {
    test(`is not sent with a ${field} that changed elsewhere, and the form keeps both`, async () => {
      local();
      if (field === "milestone") onRecord((store) => store.milestones.createMilestone(HUMAN, { title: "v1", repoId: store.registerRepo(HUMAN, null) }));
      const typed = field === "title" ? "Mine" : "v2";
      const { last, posts } = await onPage([open, { otherTabEdits: { [field]: theirs } }, { shows: "form [role=status]", text: `(${field})` }, { type: selector, text: typed }, ...typeAndSave, { shows: "form [role=alert]", text: `(${field})` }]);
      expect(posts).toEqual([]);
      expect(last.form).toEqual(expect.arrayContaining([typed, MINE]));
      expect(recorded()).toMatchObject({ [field]: theirs, body: TEXT });
    });
  }

  describe("that opened on the user's own waiting edit", () => {
    const FIRST = "First\nTwo\nThree";
    const BOTH = "First\nTwo\nSecond";
    const saveBoth = edit({ body: BOTH }).slice(1);
    const waitFirst = [...edit({ title: "First title", body: FIRST }), { shows: "[data-waiting-change=body]" }, open];
    let isOffline = true;
    const writer: RemoteIssueWriter = (...asked) => (isOffline ? OUT_OF_REACH(...asked) : remote.writer(...asked));
    const sync = async () => {
      isOffline = false;
      const opened = openProjectStore(project, { create: false });
      if (!opened.ok) throw opened.error;
      try {
        await sendPendingChanges(opened.store, "github.com/o/r", remote.writer);
      } finally {
        opened.store.close();
      }
    };

    beforeEach(() => {
      isOffline = true;
      mirrored();
    });

    test("shows that value, says so, and a second save keeps the first", async () => {
      const { views, posts } = await onPage([...waitFirst, { shows: "[data-opened-on-waiting]", text: "(title, body)" }, ...saveBoth, FORM_GONE], writer);
      expect(views[5]!.form).toEqual(["First title", FIRST, ""]);
      expect(fieldsOf(posts[1]!)).toEqual({ body: BOTH, base: { body: FIRST } });
      expect(changesLeft().map(({ field, value }) => [field, value])).toEqual(expect.arrayContaining([["title", "First title"], ["body", BOTH]]));
      await sync();
      expect(remote.issue()).toMatchObject({ title: "First title", body: BOTH });
    });

    test("keeps the first when a sync lands it while the form is open, and a new title goes over the landed one", async () => {
      const { posts, last } = await onPage([...waitFirst, meanwhile(sync), { gone: "[data-waiting]" }, { type: "form label input", text: "Second title" }, ...saveBoth, FORM_GONE], writer);
      expect(fieldsOf(posts[1]!)).toEqual({ title: "Second title", body: BOTH, base: { body: FIRST } });
      expect(remote.issue()).toMatchObject({ title: "Second title", body: BOTH });
      expect(recorded()).toMatchObject({ title: "Second title", body: BOTH });
      expect(last).toMatchObject({ waiting: {}, alerts: [] });
    });

    test("keeps the first and Ann's line when a sync merges them while the form is open", async () => {
      const annAndSync = async () => (remote.change({ body: "One\nTwo\nThree\nFour\nAnn's" }), sync());
      const { posts } = await onPage([...waitFirst, meanwhile(annAndSync), { gone: "[data-waiting]" }, ...edit({ body: "First\nTwo of mine\nThree" }).slice(1), FORM_GONE], writer);
      expect(fieldsOf(posts[1]!)).toEqual({ body: "First\nTwo of mine\nThree", base: { body: FIRST } });
      expect(remote.issue()["body"]).toBe("First\nTwo of mine\nThree\nFour\nAnn's");
    });

    test("does not replace a title of theirs that a sync read under the waiting one", async () => {
      const { posts, last } = await onPage([...waitFirst, meanwhile(() => syncIn({ title: "Ann's" })), { shows: "form [role=status]", text: "(title)" }, { type: "form label input", text: "Second title" }, ...saveBoth, { shows: "form [role=alert]", text: "(title)" }], writer);
      expect(posts).toHaveLength(1);
      expect(last.form).toEqual(["Second title", BOTH, ""]);
    });

    test("does not replace a newer title of the user's own from another tab", async () => {
      const { posts } = await onPage([...waitFirst, { otherTabEdits: { title: "Newer" } }, { shows: "form [role=status]", text: "(title)" }, { type: "form label input", text: "Second title" }, ...saveBoth, { shows: "form [role=alert]", text: "(title)" }], writer);
      expect(posts).toHaveLength(1);
      expect(changesLeft().find(({ field }) => field === "title")!.value).toBe("Newer");
    });
  });

  describe("that opened before the user's own newer edit from another tab, which waits", () => {
    const OTHER = "One\nTwo\nOther tab";
    const RETITLE: ConflictStep = { type: "form label input", text: "Retitled" };
    const clash = (...typed: ConflictStep[]): ConflictStep[] => [open, { otherTabEdits: { body: OTHER } }, { shows: "[data-waiting-change=body]" }, ...typed, ...typeAndSave, { shows: DIALOG }];
    const waits = () => Object.fromEntries(changesLeft().map(({ field, value }) => [field, value]));
    beforeEach(mirrored);

    test("asks with both texts before anything is sent, and suggests no agent, which cannot read the form", async () => {
      const { last, posts } = await onPage(clash(), OUT_OF_REACH);
      expect(posts).toEqual([]);
      expect(last.dialog).toMatchObject({ only: ["+only in yours: Mine", "+only in yours: Three", "−only in the saved text: One", "−only in the saved text: Other tab"], agentQuestion: "" });
      expect(last.dialog!.help).not.toContain("agent");
      expect(last.focus).toBe("Keep the saved text: Body");
      expect(waits()).toEqual({ body: OTHER });
    });

    test("Keep mine sends that text over the waiting one, with the title of the same save", async () => {
      const { posts } = await onPage([...clash(RETITLE), keep("mine", "body"), { gone: DIALOG }, FORM_GONE], OUT_OF_REACH);
      expect(posts.map(fieldsOf)).toEqual([{ title: "Retitled", body: MINE, base: { body: OTHER } }]);
      expect(waits()).toEqual({ title: "Retitled", body: MINE });
    });

    test("keeping the saved text leaves it waiting, and sends the title of the same save", async () => {
      const { posts } = await onPage([...clash(RETITLE), keep("theirs", "body"), { gone: DIALOG }, FORM_GONE], OUT_OF_REACH);
      expect(posts.map(fieldsOf)).toEqual([{ title: "Retitled" }]);
      expect(waits()).toEqual({ title: "Retitled", body: OTHER });
    });

    test("closed without an answer, the other edit waits, the form keeps what was typed and has the focus, and a new save asks again", async () => {
      const { views, posts } = await onPage([...clash(), { key: "Escape" }, { gone: DIALOG }, { press: "form button[type=submit]" }, { shows: DIALOG }], OUT_OF_REACH);
      const closed = views.at(-3)!;
      expect(closed.form).toEqual(["Mirrored", MINE, ""]);
      expect(closed.focus).not.toContain("Take back");
      expect(closed.alerts.join()).toContain("Nothing was saved");
      expect(posts).toEqual([]);
      expect(waits()).toEqual({ body: OTHER });
    });

    test("a third edit made while the dialog asks is asked about too", async () => {
      const { views, posts } = await onPage([...clash(), { otherTabEdits: { body: "Third" } }, keep("mine", "body"), { shows: DIALOG, text: "The saved text changed again" }, keep("mine", "body"), { gone: DIALOG }, FORM_GONE], OUT_OF_REACH);
      expect(views.at(-4)!.dialog!.fields["body"]!.theirs).toContain("Third");
      expect(posts.map(fieldsOf)).toEqual([{ body: MINE, base: { body: "Third" } }]);
    });

    test("the same text in both is sent without a question", async () => {
      const { posts } = await onPage([open, { otherTabEdits: { body: MINE } }, { shows: "[data-waiting-change=body]" }, ...typeAndSave, FORM_GONE], OUT_OF_REACH);
      expect(posts).toHaveLength(1);
      expect(waits()).toEqual({ body: MINE });
    });

    test("one that comes to wait between the page's read and its send is asked about when the send is refused as stale", async () => {
      const otherTab = () => {
        syncIn({ labels: ["area/tests"] });
        onRecord((store) => store.pendingChanges.keep(HUMAN, { issueId, field: "body", value: OTHER, base: TEXT, baseUpdatedAt: null, askedAt: "2026-12-25T00:00:00Z", why: null, theirs: null, state: "waiting" }));
      };
      const { posts, last } = await onPage([open, RETITLE, { ...meanwhile(otherTab), beforeNextSend: true }, ...typeAndSave, { shows: DIALOG }], OUT_OF_REACH);
      expect(posts).toHaveLength(1);
      expect(last.dialog!.fields["body"]!.theirs).toContain("Other tab");
      expect(waits()).toEqual({ body: OTHER });
    });

    /** Keep mine over the text saved here, which then meets Ann's on GitHub: the dialog asks again. */
    const keepMineMeetsAnn = () => {
      let isOffline = true;
      const writer: RemoteIssueWriter = (...asked) => (isOffline ? OUT_OF_REACH(...asked) : remote.writer(...asked));
      const annChanges = () => {
        isOffline = false;
        remote.change({ body: "Ann's\nTwo\nThree" });
      };
      return { writer, steps: [...clash(RETITLE), meanwhile(annChanges), keep("mine", "body"), { shows: DIALOG, text: "GitHub's value" }] };
    };

    test("Keep mine that then meets another text on GitHub asks about that one, and its answer sends the whole save", async () => {
      const { writer, steps } = keepMineMeetsAnn();
      const { posts } = await onPage([...steps, keep("mine", "body"), { gone: DIALOG }, FORM_GONE], writer);
      expect(fieldsOf(posts[1]!)).toEqual({ title: "Retitled", body: MINE, replace_remote: { body: expect.any(String) } });
      expect(remote.issue()).toMatchObject({ title: "Retitled", body: MINE });
      expect(changesLeft()).toEqual([]);
    });

    test("Keep mine that then meets another text on GitHub was kept, so closed there the form is gone and the issue lists what waits", async () => {
      const { writer, steps } = keepMineMeetsAnn();
      const { views, last } = await onPage([...steps, { key: "Escape" }, { gone: DIALOG }], writer);
      expect(views.at(-3)!.form).toBeNull();
      expect(last).toMatchObject({ dialog: null, form: null });
      expect(last.alerts.join()).not.toContain("Nothing was saved");
      expect(Object.keys(last.waiting).sort()).toEqual(["body", "title"]);
      expect(last.waiting["title"]).toStartWith("TitlePending");
      expect(last.waiting["body"]).toStartWith("BodyConflict");
      expect(last.focus).toMatch(/^(Take back: Title|Choose: Body)$/);
    });

    test("Escape while Keep mine is being sent, which then meets another text on GitHub: the form closes and the issue lists what waits", async () => {
      const { writer, steps } = keepMineMeetsAnn();
      const { last } = await onPage([...steps.slice(0, -2), ...escapeDuring(keep("mine", "body")), FORM_GONE], writer);
      expect(last).toMatchObject({ dialog: null, form: null });
      expect(last.alerts.join()).not.toContain("Nothing was saved");
      expect(last.waiting["title"]).toStartWith("TitlePending");
      expect(last.waiting["body"]).toStartWith("BodyConflict");
    });
  });

  describe("on a local issue where both changed the same line", () => {
    const THEIRS = "Theirs\nTwo\nThree";
    const clash = (title?: string): ConflictStep[] => [open, { otherTabEdits: { body: THEIRS } }, { shows: "form [role=status]" }, ...(title === undefined ? [] : [{ type: "form label input", text: title }]), ...typeAndSave, { shows: DIALOG }];
    beforeEach(local);

    test("asks without naming GitHub, and names both texts", async () => {
      const { last } = await onPage(clash());
      const { help, only, fields, agentQuestion } = last.dialog!;
      expect(help).not.toContain("GitHub");
      expect(help).not.toContain("agent");
      expect(agentQuestion).toBe("");
      expect(help).toContain("the form keeps what you typed");
      expect(only).toEqual(["+only in yours: Mine", "−only in the saved text: Theirs"]);
      expect(fields["body"]!.theirs).toStartWith("The text saved here meanwhile");
      expect(last.focus).toBe("Keep the saved text: Body");
      expect(recorded().body).toBe(THEIRS);
    });

    test("Keep mine stores that text and the title of the same save", async () => {
      const { posts, last } = await onPage([...clash("Retitled"), keep("mine", "body"), { gone: DIALOG }, FORM_GONE]);
      expect(fieldsOf(posts[1]!)).toEqual({ title: "Retitled", body: MINE, base: { body: THEIRS } });
      expect(recorded()).toMatchObject({ title: "Retitled", body: MINE });
      expect(last).toMatchObject({ title: "Retitled", focus: "Edit" });
    });

    test("keeping the saved text sends the title of the same save and no body", async () => {
      const { posts } = await onPage([...clash("Retitled"), keep("theirs", "body"), { gone: DIALOG }, FORM_GONE]);
      expect(fieldsOf(posts[1]!)).toEqual({ title: "Retitled" });
      expect(recorded()).toMatchObject({ title: "Retitled", body: THEIRS });
    });

    test("a milestone of the same save is stored with either answer", async () => {
      onRecord((store) => store.milestones.createMilestone(HUMAN, { title: "v1", repoId: store.registerRepo(HUMAN, null) }));
      for (const side of ["mine", "theirs"] as const) {
        local();
        const [first, ...rest] = clash();
        await onPage([first!, { type: "form input[list]", text: "v1" }, ...rest, keep(side, "body"), { gone: DIALOG }, FORM_GONE]);
        expect(recorded()).toMatchObject({ milestone: "v1", body: side === "mine" ? MINE : THEIRS });
      }
    });

    test("keeping the saved text sends nothing where only the body was changed", async () => {
      const { posts } = await onPage([...clash(), keep("theirs", "body"), { gone: DIALOG }, FORM_GONE]);
      expect(posts).toHaveLength(1);
      expect(recorded().body).toBe(THEIRS);
    });

    test("closed without an answer, the form keeps what was typed, and a new save asks again", async () => {
      const { views, posts } = await onPage([...clash("Retitled"), { key: "Escape" }, { gone: DIALOG }, { press: "form button[type=submit]" }, { shows: DIALOG }]);
      const closed = views.at(-3)!;
      expect(closed.form).toEqual(["Retitled", MINE, ""]);
      expect(closed.alerts.join()).toContain("Nothing was saved");
      expect(fieldsOf(posts[1]!)).toEqual(fieldsOf(posts[0]!));
      expect(recorded()).toMatchObject({ title: "Local", body: THEIRS });
    });

    test("Escape while Keep mine is being sent, which is then stored: the form closes", async () => {
      const { last } = await onPage([...clash("Retitled"), ...escapeDuring(keep("mine", "body")), FORM_GONE]);
      expect(last).toMatchObject({ title: "Retitled", dialog: null, form: null });
      expect(last.alerts.join()).not.toContain("Nothing was saved");
      expect(recorded()).toMatchObject({ title: "Retitled", body: MINE });
    });

    test("the form is held while its own save is being sent, and takes no word that the save would lose", async () => {
      const { views, last } = await onPage([open, { type: "form label input", text: "Retitled" }, ...duringSave(TYPE_LATE), FORM_GONE]);
      expect(views[5]).toMatchObject({ form: ["Retitled", TEXT, ""], formHold: HELD });
      expect(last).toMatchObject({ title: "Retitled", form: null });
    });

    test("the form is held while an answer is being sent after Escape, and takes no word that the answer would lose", async () => {
      const { views, last } = await onPage([...clash("Retitled"), ...escapeDuring(keep("mine", "body"), SAVING, TYPE_LATE), FORM_GONE]);
      expect(views.at(-4)).toMatchObject({ dialog: null, form: ["Retitled", MINE, ""], formHold: HELD, alerts: [] });
      expect(last).toMatchObject({ title: "Retitled", form: null });
    });

    test("the form takes typing again once its own save is refused with nothing kept", async () => {
      const { last } = await onPage([open, { type: "form label input", text: "Retitled" }, ...duringSave({ otherTabEdits: { title: "Their title" } }), { shows: "form [role=alert]" }, TYPE_LATE]);
      expect(last).toMatchObject({ form: ["Typed late", TEXT, ""], formHold: FREE });
      expect(recorded().title).toBe("Their title");
    });

    test("a form opened anew while the save of a cancelled one is being sent is neither held nor closed by the answer to that save", async () => {
      const reopen: ConflictStep[] = [{ press: "form button", text: "Cancel" }, open, { type: "form label input", text: "Typed anew" }];
      const { views, last } = await onPage([...clash("Retitled").slice(0, -2), ...duringSave(...reopen), { shows: DIALOG }, ...escapeDuring(keep("mine", "body"))]);
      expect(views.at(-3)).toMatchObject({ dialog: null, formHold: FREE });
      expect(last).toMatchObject({ form: ["Typed anew", THEIRS, ""], formHold: FREE });
      expect(recorded()).toMatchObject({ title: "Retitled", body: MINE });
    });

    test("Escape while Keep mine is being sent, which is then refused: the form keeps what was typed, says nothing was saved and takes typing again", async () => {
      const { views, last, posts } = await onPage([...clash("Retitled"), ...escapeDuring(keep("mine", "body"), { otherTabEdits: { title: "Their title" } }), TYPE_LATE]);
      expect(posts).toHaveLength(2);
      expect(views.at(-4)).toMatchObject({ formHold: HELD, alerts: [] });
      expect(views.at(-2)).toMatchObject({ form: ["Retitled", MINE, ""], formHold: FREE, alerts: [expect.stringContaining("Nothing was saved")] });
      expect(last).toMatchObject({ dialog: null, form: ["Typed late", MINE, ""] });
      expect(last.alerts.join()).toContain("Nothing was saved");
      expect(recorded()).toMatchObject({ title: "Their title", body: THEIRS });
    });

    test("Escape while Keep mine is being sent, then a form opened anew: that form is not held, and the stored answer leaves it open", async () => {
      const reopen: ConflictStep[] = [{ press: "form button", text: "Cancel" }, open, { type: "form label input", text: "Typed anew" }];
      const { views, last } = await onPage([...clash("Retitled"), ...escapeDuring(keep("mine", "body"), ...reopen)]);
      expect(views.at(-3)).toMatchObject({ dialog: null, formHold: FREE });
      expect(last.form![0]).toBe("Typed anew");
      expect(recorded()).toMatchObject({ title: "Retitled", body: MINE });
    });

    test("a text saved after the question was shown is asked about anew, and the title still goes with the answer", async () => {
      const { views, posts } = await onPage([...clash("Retitled"), { otherTabEdits: { body: "Newest\nTwo\nThree" } }, keep("mine", "body"), { shows: DIALOG, text: "The saved text changed again" }, keep("mine", "body"), { gone: DIALOG }, FORM_GONE]);
      expect(views.at(-4)!.dialog!.fields["body"]!.theirs).toContain("Newest");
      expect(fieldsOf(posts[2]!)).toEqual({ title: "Retitled", body: MINE, base: { body: "Newest\nTwo\nThree" } });
      expect(recorded()).toMatchObject({ title: "Retitled", body: MINE });
    });

    for (const side of ["mine", "theirs"] as const) {
      test(`a title changed elsewhere while the dialog asks is not replaced by the answer that keeps ${side}`, async () => {
        const { last } = await onPage([...clash("Retitled"), { otherTabEdits: { title: "Their title" } }, keep(side, "body"), { shows: `${DIALOG} [role=alert]`, text: "nothing was saved" }, { key: "Escape" }, { gone: DIALOG }]);
        expect(last.form).toEqual(["Retitled", MINE, ""]);
        expect(recorded()).toMatchObject({ title: "Their title", body: THEIRS });
      });
    }
  });
});

describe("a newer edit of the field the dialog asks about", () => {
  const pickLabel = (label: string): ConflictStep => ({ press: "[data-choice-menu=Labels] [role=menuitemcheckbox]", text: label });
  const NEWER = { shows: "[data-conflict]", text: "Your edit changed" };
  const slowly: RemoteIssueWriter = async (...asked) => (await Bun.sleep(300), remote.writer(...asked));

  test("a second quick pick of a list is shown with the first, and Keep mine sends both with GitHub's own", async () => {
    guardLabels();
    remote.change({ labels: [{ name: "theirs" }] }, "LabeledEvent");
    const { views, posts } = await onPage([{ press: "[data-choice-menu=Labels] button" }, pickLabel("decision/needs-human"), pickLabel("area/tests"), { shows: DIALOG }, NEWER, keep("mine", "labels"), { gone: DIALOG }], slowly);
    const both = ["decision/needs-human", "area/tests"];
    for (const label of both) expect(views[4]!.dialog!.fields["labels"]!.mine).toContain(label);
    expect(posts.at(-1)!.body["labels"]).toEqual(["theirs", ...both]);
    expect(remote.sent).toEqual([{ labels: ["theirs", ...both] }]);
    expect(changesLeft()).toEqual([]);
  });

  test("a pick taken off again before GitHub could take it is sent, though the record holds that list, and leaves nothing waiting", async () => {
    const slowlyOutOfReach: RemoteIssueWriter = async (...asked) => (await Bun.sleep(500), OUT_OF_REACH(...asked));
    const { posts, last } = await onPage([{ press: "[data-choice-menu=Labels] button" }, pickLabel("area/tests"), pickLabel("area/tests"), { shows: "[data-sidebar-section=Labels] [role=status]", text: "Labels saved" }], slowlyOutOfReach);
    expect(posts.map(({ body }) => body["labels"])).toEqual([["area/tests"], []]);
    expect(changesLeft()).toEqual([]);
    expect(last.waiting).toEqual({});
  });

  test("one from a second tab is shown before Keep mine sends it, and a choice made on another field stays", async () => {
    remote.change({ title: "Theirs", body: "Their body" }, "RenamedTitleEvent");
    const { last, posts } = await onPage([...edit({ title: "Older", body: "My body" }), { shows: DIALOG }, { otherTabEdits: { title: "Newer" } }, NEWER, { press: "[data-keep-all=mine]" }, { gone: DIALOG }]);
    expect(posts.at(-1)!.body).toMatchObject({ title: "Newer", body: "My body" });
    expect(remote.sent).toEqual([{ title: "Newer", body: "My body" }]);
    expect(last.title).toBe("Newer");
  });

  for (const side of ["mine", "theirs"] as const) {
    test(`one the page has not read yet is asked about when ${side === "mine" ? "Keep mine" : "Keep GitHub's"} is pressed, and nothing is sent`, async () => {
      retitledOnGitHub("Theirs");
      const { views, posts } = await onPage([...edit({ title: "Older" }), { shows: DIALOG }, { otherTabEdits: { title: "Newer" }, unseen: true }, keep(side, "title"), NEWER, keep(side, "title"), { gone: DIALOG }]);
      expect(views[4]!.dialog!.fields["title"]!.mine).toContain("Older");
      expect(views[6]!.dialog!.fields["title"]!.mine).toContain("Newer");
      expect(views[6]!.focus).toBe("Keep GitHub's: Title");
      expect(views[6]!.alerts.join()).toContain("Your edit changed while this dialog was open, so nothing was sent.");
      expect(posts).toHaveLength(2);
      expect(posts[1]!.body).toMatchObject(side === "mine" ? { title: "Newer" } : { take_remote: ["title"] });
      expect(remote.sent).toEqual(side === "mine" ? [{ title: "Newer" }] : []);
      expect(changesLeft()).toEqual([]);
    });
  }

  test("Take back drops only the edit it shows", async () => {
    const { posts, last } = await onPage([...edit({ title: "Older" }), { otherTabEdits: { title: "Newer" }, unseen: true }, { press: "[data-waiting-change=title] button" }, { shows: "[data-waiting-change=title]", text: "Newer" }], OUT_OF_REACH);
    expect(posts).toHaveLength(1);
    expect(last.alerts.join()).toContain("Your edit changed elsewhere (title), so nothing was sent.");
    expect(changesLeft().map(({ value }) => value)).toEqual(["Newer"]);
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
