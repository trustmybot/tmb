// The Sync card's words: what a save asks before it is made, what is off, what a repo sends for itself, and the posts that wait.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { textOf } from "./html-text.ts";

setDefaultTimeout(30_000);

const SYNC = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "sync");
const { offLine, repoLine, saveQuestion } = await import(path.join(SYNC, "choice.ts"));
const { WaitingPosts } = await import(path.join(SYNC, "WaitingPosts.tsx"));

const post = (kind: string, issue_id: string, more: object = {}) => ({ kind, state: "waiting", why: null, asked_at: new Date().toISOString(), issue_id, issue_title: `Issue ${issue_id}`, follows_project: true, ...more });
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
  expect(offLine({ sync_off: true, issues_off: false })).toBe("Sync is off, so nothing is sent to GitHub, whatever is chosen here. To turn it on, set sync.enabled = true in config.toml.");
  expect(offLine({ sync_off: true, issues_off: true })).toEndWith("set sync.enabled = true and sync.issues.enabled = true in config.toml.");
  expect(offLine({ sync_off: false, issues_off: true })).toBe("Issue sync is off, so no issue, note or decision is posted, whatever is chosen here. To turn it on, set sync.issues.enabled = true in config.toml.");
});

test("a repo's line says what it sends, less what is off", () => {
  const api = { repo: "api", push: ["fields", "notes"], sync_off: false, issues_off: false };
  expect(repoLine(api)).toBe("api sends field changes and notes.");
  expect(repoLine({ ...api, push: [] })).toBe("api sends none of these.");
  expect(repoLine({ ...api, issues_off: true })).toBe("api sends field changes, as its issue sync is off.");
  expect(repoLine({ ...api, sync_off: true })).toBe("api sends nothing, as its sync is off.");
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
});
