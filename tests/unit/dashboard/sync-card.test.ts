// The Sync card's words: what a save asks before it is made, what is off, what a repo sends for itself, and the posts that wait.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const SYNC = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "sync");
const { ALWAYS_SENT, offLine, reasonsOf, repoLine, saveQuestion } = await import(path.join(SYNC, "choice.ts"));
const { WaitingPosts } = await import(path.join(SYNC, "WaitingPosts.tsx"));

const post = (kind: string, issue_id: string, more: object = {}) => ({ kind, state: "waiting", why: null, asked_at: new Date().toISOString(), issue_id, issue_title: `Issue ${issue_id}`, follows_project: true, held_by: null, ...more });
const linesOf = (push: string[], next: string[], posts: object[] = []): string[] | undefined => saveQuestion({ push, posts }, next)?.lines;

describe("what a save asks first", () => {
  test("turning on issues, notes or decisions names the account, agents' words, public repos and @name notices", () => {
    expect(linesOf(["fields"], ["fields", "issues", "notes", "decisions"])).toEqual([
      "From now on, each new issue, note and decision written in tmb, by you or by an agent in its own words, is posted on GitHub under the account gh is signed in as.",
      "A public repo shows it to anyone.",
      "An @name in it notifies that person.",
    ]);
    expect(linesOf(["issues"], ["issues", "notes"])![0]).toStartWith("From now on, each new note written in tmb");
  });

  test("nothing for fields alone, on or off, nor for a kind turned off with no post waiting", () => {
    expect(saveQuestion({ push: [], posts: [] }, ["fields"])).toBeNull();
    expect(saveQuestion({ push: ["fields", "notes"], posts: [post("notes", "a")] }, ["notes"])).toBeNull();
    expect(saveQuestion({ push: ["notes"], posts: [] }, [])).toBeNull();
  });

  test("turning a kind off says how many of it are dropped, the refused too, and leaves out one being sent or of a repo with its own choice", () => {
    const posts = [post("notes", "a", { state: "refused" }), post("notes", "b"), post("notes", "c", { state: "sending" }), post("notes", "d", { follows_project: false }), post("decisions", "a")];
    expect(linesOf(["notes", "decisions"], ["decisions"], posts)).toEqual(["2 notes waiting or refused will be dropped at the next sync: they stay in tmb and are not posted."]);
    expect(linesOf(["notes", "decisions"], ["notes"], posts)).toEqual(["1 decision waiting or refused will be dropped at the next sync: it stays in tmb and is not posted."]);
  });

  test("turning issues off counts the notes and decisions that wait with a dropped issue", () => {
    const posts = [post("issues", "a"), post("notes", "a"), post("notes", "b")];
    expect(linesOf(["issues", "notes"], ["notes"], posts)).toEqual([
      "1 issue and 1 note waiting or refused will be dropped at the next sync: they stay in tmb and are not posted.",
      "A note or decision on a dropped issue is dropped with it.",
    ]);
  });
});

test("the off line names what is held back and each setting that turns it on, and there is none while all is on", () => {
  expect(offLine({ sync_off: false, issues_off: false })).toBeNull();
  expect(offLine({ sync_off: true, issues_off: false })).toBe("Sync is off, so nothing chosen here is sent to GitHub. To turn it on, set sync.enabled = true in config.toml.");
  expect(offLine({ sync_off: true, issues_off: true })).toEndWith("set sync.enabled = true and sync.issues.enabled = true in config.toml.");
  expect(offLine({ sync_off: false, issues_off: true })).toBe("Issue sync is off, so no issue, note or decision is posted, whatever is chosen here. To turn it on, set sync.issues.enabled = true in config.toml.");
});

test("a repo's line says what it sends, less what is off", () => {
  const api = { repo: "api", push: ["fields", "notes"], sync_off: false, issues_off: false };
  expect(repoLine(api)).toBe("api sends field changes and notes.");
  expect(repoLine({ ...api, push: [] })).toBe("api sends none of these.");
  expect(repoLine({ ...api, issues_off: true })).toBe("api sends field changes, as its issue sync is off.");
  expect(repoLine({ ...api, sync_off: true })).toBe("api sends none of these, as its sync is off.");
});

describe("the posts that wait", () => {
  const markup = (posts: object[], push = ["issues", "notes"]) => renderToStaticMarkup(createElement(WaitingPosts, { push, posts }));

  test("with none, one quiet line says so", () => {
    expect(textOf(markup([]))).toBe("Waiting to be postedNothing is waiting.");
  });

  test("each has its state as an icon and a word, what it is, its reason, and its issue's title as a link", () => {
    const html = markup([post("notes", "a", { state: "refused", why: "GitHub refused it (422): too long" }), post("issues", "b")]);
    const [refused, waiting] = html.split("data-queued-post=").slice(1);
    expect(refused).toMatch(/<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>refused/);
    expect(refused).toContain("GitHub refused it (422): too long");
    expect(refused).toMatch(/<a href="#\/issues\/a"[^>]*>Issue a<\/a>/);
    expect(textOf(refused!)).toContain("Note, queued ");
    expect(waiting).toMatch(/<svg[^>]*aria-hidden="true"[^>]*>.*<\/svg>waiting/);
    expect(textOf(waiting!)).toContain("It goes up at the next sync, unless a setting holds it back.");
  });

  test("its row says that it is dropped once the saved choice sends its kind no more", () => {
    const html = markup([post("notes", "a", { state: "refused", why: "GitHub refused it (422): too long" })], ["issues"]);
    expect(textOf(html)).toContain(DROPPED_NOTE);
    expect(html).not.toContain("too long");
  });
});

const DROPPED_NOTE = "Notes are no longer sent, so it is dropped at the next sync and stays in tmb.";
const NEXT_SYNC = "It goes up at the next sync, unless a setting holds it back.";

describe("the reason of a queued post", () => {
  const reasons = (push: string[], ...posts: object[]): string[] => reasonsOf({ push, posts });

  test("of a kind the saved choice no longer sends is that it is dropped, waiting or refused, in the kind's own word", () => {
    expect(reasons([], post("notes", "a"), post("notes", "b", { state: "refused", why: "too long" }), post("decisions", "c"), post("issues", "d"))).toEqual([
      DROPPED_NOTE,
      DROPPED_NOTE,
      "Decisions are no longer sent, so it is dropped at the next sync and stays in tmb.",
      "New issues are no longer sent, so it is dropped at the next sync and stays in tmb.",
    ]);
  });

  test("of a decision on a dropped issue is that it goes with its issue, and one on another issue still goes up", () => {
    expect(reasons(["decisions"], post("issues", "a"), post("decisions", "a"), post("decisions", "b")).slice(1)).toEqual([
      "New issues are no longer sent, so it is dropped with its issue at the next sync and stays in tmb.",
      NEXT_SYNC,
    ]);
  });

  test("of one being sent, or of a repo with its own list, stays the engine's", () => {
    expect(reasons([], post("notes", "a", { state: "sending" }), post("notes", "b", { follows_project: false, why: "held there" }))).toEqual(["It is being posted, or GitHub's answer never came.", "held there"]);
  });

  test("while sync or its issues are off is that it waits for them; a refused one keeps its own, and a dropped one is still dropped", () => {
    const held = { held_by: "sync", why: "rate limited" };
    expect(reasons(["notes"], post("notes", "a", held), post("notes", "b", { held_by: "issues" }), post("notes", "c", { ...held, state: "refused", why: "too long" }), post("decisions", "d", held))).toEqual([
      "It waits until sync is on.",
      "It waits until issue sync is on.",
      "too long",
      "Decisions are no longer sent, so it is dropped at the next sync and stays in tmb.",
    ]);
  });

  test("does not change with an unsaved draft: the list is given the saved choice", async () => {
    const saved = { push: ["notes"], posts: [post("notes", "a")] };
    expect(saveQuestion(saved, [])).not.toBeNull();
    expect(reasonsOf(saved)).toEqual([NEXT_SYNC]);
    expect(await Bun.file(path.join(SYNC, "SyncView.tsx")).text()).toContain("<WaitingPosts push={data.push} posts={data.posts} />");
  });
});

test("the card says which edits go to GitHub whatever is chosen, sync off included", () => {
  expect(ALWAYS_SENT).toBe("Your changes to the title, text, milestone and state of an issue on GitHub are sent there as you make them, whatever is chosen here and even while sync is off.");
});
