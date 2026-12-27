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

const post = (kind: string, issue_id: string, more: object = {}) => ({ kind, state: "waiting", why: null, asked_at: new Date().toISOString(), issue_id, issue_title: `Issue ${issue_id}`, follows_project: true, left: false, held_by: null, ...more });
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
    expect(linesOf(["notes", "decisions"], ["decisions"], posts)).toEqual(["2 notes waiting or refused are dropped: they stay in tmb and are not posted."]);
    expect(linesOf(["notes", "decisions"], ["notes"], posts)).toEqual(["1 decision waiting or refused is dropped: it stays in tmb and is not posted."]);
  });

  test("turning issues off counts the notes and decisions that wait with a dropped issue", () => {
    const posts = [post("issues", "a"), post("notes", "a"), post("notes", "b")];
    expect(linesOf(["issues", "notes"], ["notes"], posts)).toEqual([
      "1 issue and 1 note waiting or refused are dropped: they stay in tmb and are not posted.",
      "A note or decision on a dropped issue is dropped with it.",
    ]);
  });

  test("a post that a hand edit already left out is counted too, also as its kind is turned on, and in a repo with its own choice", () => {
    const posts = [post("notes", "a", { left: true }), post("decisions", "b", { left: true, follows_project: false })];
    expect(linesOf([], ["notes"], posts)!.at(-1)).toBe("1 note and 1 decision waiting or refused are dropped: they stay in tmb and are not posted.");
  });
});

const own = (repo: string, more: object = {}) => ({ repo, follows_project: true, push: ["fields", "notes"], sync_off: false, issues_off: false, ...more });

describe("the off line", () => {
  const line = (sync_off: boolean, issues_off: boolean, ...own_repos: object[]) => offLine({ sync_off, issues_off, own_repos });

  test("names what is held back and each setting that turns it on, and there is none while all is on", () => {
    expect(line(false, false)).toBeNull();
    expect(line(true, false)).toBe("Sync is off, so nothing chosen here is sent to GitHub. To turn it on, set sync.enabled = true in config.toml.");
    expect(line(true, true)).toEndWith("set sync.enabled = true and sync.issues.enabled = true in config.toml.");
    expect(line(false, true)).toBe("Issue sync is off, so no issue, note or decision is posted, whatever is chosen here. To turn it on, set sync.issues.enabled = true in config.toml.");
  });

  test("names the repos that follow the choice and turn it on themselves, and no other", () => {
    expect(line(true, false, own("api"), own("docs"), own("off", { sync_off: true }), own("web", { follows_project: false }))).toStartWith(
      "Sync is off, so nothing chosen here is sent to GitHub, except in api and docs, whose own settings turn sync on. To turn it on,",
    );
    expect(line(false, true, own("api"), own("off", { sync_off: true }), own("unread", { issues_off: true }))).toStartWith(
      "Issue sync is off, so no issue, note or decision is posted, whatever is chosen here, except in api, whose own settings turn issue sync on. To turn it on,",
    );
  });
});

describe("a repo's line", () => {
  const line = (more: object, sync_off = false) => repoLine(own("api", more), { sync_off });

  test("of its own choice says what it sends, less what is off", () => {
    const chosen = { follows_project: false };
    expect(line(chosen)).toBe("api has its own choice: it sends field changes and notes.");
    expect(line({ ...chosen, push: [] })).toBe("api has its own choice: it sends none of these.");
    expect(line({ ...chosen, issues_off: true })).toBe("api has its own choice: it sends field changes, as its issue sync is off.");
    expect(line({ ...chosen, sync_off: true })).toBe("api has its own choice: it sends none of these, as its sync is off.");
  });

  test("of the project's choice says that it follows it, and what is off or on there", () => {
    expect(line({ sync_off: true })).toBe("api follows this choice, but sends none of these, as its sync is off.");
    expect(line({ issues_off: true })).toBe("api follows this choice, but posts no issue, note or decision, as its issue sync is off.");
    expect(line({}, true)).toBe("api follows this choice, and its own settings turn sync on.");
    expect(line({})).toBe("api follows this choice, and its own settings turn issue sync on.");
  });
});

describe("the posts that wait", () => {
  const markup = (posts: object[]) => renderToStaticMarkup(createElement(WaitingPosts, { posts }));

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
    const html = markup([post("notes", "a", { state: "refused", why: "GitHub refused it (422): too long", left: true })]);
    expect(textOf(html)).toContain(DROPPED_NOTE);
    expect(html).not.toContain("too long");
  });
});

const DROPPED_NOTE = "Notes are no longer sent, so it is dropped at the next sync and stays in tmb.";
const NEXT_SYNC = "It goes up at the next sync, unless a setting holds it back.";

describe("the reason of a queued post", () => {
  const reasons = (...posts: object[]): string[] => reasonsOf(posts);
  const left = { left: true };

  test("whose kind has left is that it is dropped, waiting or refused, in the kind's own word", () => {
    expect(reasons(post("notes", "a", left), post("notes", "b", { ...left, state: "refused", why: "too long" }), post("decisions", "c", left), post("issues", "d", left))).toEqual([
      DROPPED_NOTE,
      DROPPED_NOTE,
      "Decisions are no longer sent, so it is dropped at the next sync and stays in tmb.",
      "New issues are no longer sent, so it is dropped at the next sync and stays in tmb.",
    ]);
  });

  test("of a decision on a dropped issue is that it goes with its issue, and one on another issue still goes up", () => {
    expect(reasons(post("issues", "a", left), post("decisions", "a"), post("decisions", "b")).slice(1)).toEqual([
      "New issues are no longer sent, so it is dropped with its issue at the next sync and stays in tmb.",
      NEXT_SYNC,
    ]);
  });

  test("in a repo with its own choice is judged by the same rule, and names that choice", () => {
    const theirs = { follows_project: false };
    expect(reasons(post("issues", "a", { ...theirs, ...left }), post("notes", "a", theirs), post("notes", "b", { ...theirs, why: "held there" }))).toEqual([
      "Its repo's own choice does not send new issues, so it is dropped at the next sync and stays in tmb.",
      "Its repo's own choice does not send new issues, so it is dropped with its issue at the next sync and stays in tmb.",
      "held there",
    ]);
  });

  test("of one being sent stays the engine's", () => {
    expect(reasons(post("notes", "a", { ...left, state: "sending" }))).toEqual(["It is being posted, or GitHub's answer never came."]);
  });

  test("while sync or its issues are off is that it waits for them; a refused one keeps its own", () => {
    const held = { held_by: "sync", why: "rate limited" };
    expect(reasons(post("notes", "a", held), post("notes", "b", { held_by: "issues" }), post("notes", "c", { ...held, state: "refused", why: "too long" }))).toEqual([
      "It waits until sync is on.",
      "It waits until issue sync is on.",
      "too long",
    ]);
  });
});

test("the card says which edits go to GitHub whatever is chosen, sync off included", () => {
  expect(ALWAYS_SENT).toBe("Your changes to the title, text, milestone and state of an issue on GitHub are sent there as you make them, whatever is chosen here and even while sync is off.");
});
