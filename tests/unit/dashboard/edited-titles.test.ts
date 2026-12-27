// The titles somebody else changed on GitHub, answered together from the Issues page: the line above the list and its dialog. The read is
// in tests/integration/dashboard/others-edits.test.ts.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { Run, Scenario, View } from "./others-edits-render.ts";

setDefaultTimeout(30_000);

const AT = "2026-12-20T10:00:00Z";
const ann = { login: "ann", at: AT, yours: false };
type Fields = Record<string, unknown>;
const edit = (n: number, fields: Fields = {}) => ({ id: `E${n}`, target: { kind: "issue", id: `I${n}` }, field: "title", mine: `My title ${n}`, theirs: `Their title ${n}`, editors: [ann], sure: true, token: `t${n}`, state: "open", why: null, ...fields });
const title = (n: number, fields: Fields = {}) => ({ on: { kind: "issue", id: `I${n}`, title: `My title ${n}`, url: `https://github.com/o/r/issues/${n}`, repo: null }, edit: edit(n, fields) });
const titles = (...edits: ReturnType<typeof title>[]) => ({ remote_edits: edits });

const REVIEW = { press: "[data-edited-titles] button" };
const SEND = { press: "[data-send]" };
const all = (keep: "mine" | "remote") => ({ press: `[data-all=${keep}]` });
const choose = (n: number, keep: "mine" | "remote") => ({ press: `[data-edited-title=E${n}] input[value=${keep}]` });
const list = (reads: Fields[], steps: Scenario["steps"], answers: Fields[] = []): Scenario => ({ page: "list", reads, steps, answers });
const taken = (n: number) => ({ id: `E${n}`, result: "taken" });
const newer = { theirs: "A newer title", token: "t2b" };
const refused = { id: "E2", result: "refused", why: "the token is old", edit: edit(2, newer) };
const PULL_SYNC = "sync.issues.direction is pull";
const three = titles(title(1), title(2), title(3));

const SCENARIOS = {
  none: list([titles()], []),
  one: list([titles(title(1))], []),
  two: list([titles(title(1), title(2, { editors: [{ ...ann, login: "me", yours: true }, ann], note: `ann edited it at ${AT}, then the user at ${AT}` }))], [REVIEW]),
  markup: list([titles(title(1, { theirs: '<img src="x"> **bold**' }), title(2, { mine: "<strong>Mine</strong>" }))], [REVIEW]),
  differs: list([titles(title(1), title(2, { why: PULL_SYNC }))], [REVIEW]),
  sameWhy: list([titles(title(1, { why: PULL_SYNC }), title(2, { why: PULL_SYNC }))], [REVIEW]),
  allMine: list([titles(title(1), title(2)), titles()], [REVIEW, all("remote"), all("mine"), SEND], [{ answers: [{ id: "E1", result: "kept" }, { id: "E2", result: "kept" }] }]),
  allTheirs: { ...list([titles(title(1), title(2)), titles()], [REVIEW, all("remote"), SEND], [{ answers: [taken(1), taken(2)] }]), cached: ["issues/I1", "issues/I9"] },
  mixed: list([three, titles(title(2, newer), title(3))], [REVIEW, choose(1, "remote"), choose(2, "mine"), SEND, { key: "Escape" }], [{ answers: [taken(1), refused] }]),
  lineGone: list([titles(title(1), title(2)), titles(title(2, newer)), titles()], [REVIEW, all("mine"), SEND, choose(2, "remote"), SEND], [{ answers: [{ id: "E1", result: "kept" }, refused] }, { answers: [taken(2)] }]),
  over: list([three, titles(title(3))], [REVIEW, choose(2, "mine"), SEND, all("mine")], [{ answers: [{ id: "E2", result: "refused", why: "it is over: GitHub shows the user's text again" }] }]),
  stillAsked: list([three], [REVIEW, choose(2, "mine"), SEND, all("remote")], [{ answers: [{ ...refused, edit: edit(2, { ...newer, state: "checking", editors: [], sure: false }) }] }]),
  answeredElsewhere: list([three, titles(title(1), title(3))], [REVIEW, choose(2, "remote"), SEND, all("mine")], [{ answers: [{ ...refused, why: "it is being put back", edit: edit(2, { state: "kept" }) }] }]),
  failed: list([titles(title(1), title(2))], [REVIEW, choose(1, "mine"), SEND]),
  closed: list([titles(title(1), title(2))], [REVIEW, choose(1, "mine"), { press: "[data-dialog-backdrop]" }, REVIEW]),
} satisfies Record<string, Scenario>;

let runs: Record<keyof typeof SCENARIOS, Run>;
beforeAll(async () => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "others-edits-render.ts"), JSON.stringify(SCENARIOS)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`others-edits-render.ts exited ${code}: ${err}`);
  ({ runs } = JSON.parse(out) as { runs: typeof runs });
}, 60_000);

const last = (name: keyof typeof SCENARIOS): View => runs[name].views.at(-1)!;
const chosen = ({ titles }: View) => titles.map((row) => row.chosen);
const KEEP_MINE_PUBLIC = "Keep mine puts your text back on GitHub in place of GitHub's version, for everyone who can see it there.";
const KEEP_MINE_HELD = `Keep mine keeps your text in tmb alone. Sync.issues.direction is pull.`;

test("the line says how many titles wait from two on, and nothing below", () => {
  expect([last("none").line, last("one").line]).toEqual([null, null]);
  expect(runs.two.views[0]!.line).toBe("Somebody else changed 2 titles on GitHubReview titles");
  expect(runs.mixed.views[0]!.line).toStartWith("Somebody else changed 3 titles");
});

describe("the dialog", () => {
  test("shows each pair with who edited it, the warning on the user's own newer edit and its issue, and nothing chosen", () => {
    const { dialog, titles: rows, keepMine, send } = last("two");
    expect(dialog!.name).toBe("Titles somebody else changed on GitHub");
    expect(rows).toEqual([1, 2].map((n) => ({ group: `Issue #${n}: My title ${n}`, link: `#/issues/I${n}`, mine: `Your titleMy title ${n}`, theirs: `GitHub's titleTheir title ${n}`, radios: ["Keep mine", "Use GitHub's version"], chosen: [], icons: 0, refusal: "" })));
    expect(dialog!.text).toMatch(/Edited on GitHub by ann .+Edited on GitHub by you .+, ann /);
    expect(dialog!.text.match(/You edited GitHub's text after .+? your newer edit too\./g)).toEqual(["You edited GitHub's text after ann. Keep mine replaces your newer edit too."]);
    expect(dialog!.text).not.toContain("the user");
    expect(dialog!.text).not.toContain(AT);
    expect(last("markup").dialog!.text).not.toContain("your newer edit");
    expect([keepMine, send]).toEqual([[KEEP_MINE_PUBLIC], "Send 0 answers (disabled)"]);
  });

  test("draws a title's markup as text", () => {
    const { dialog, titles: rows } = last("markup");
    expect(dialog!.markup).toBe(0);
    expect([rows[0]!.theirs, rows[1]!.mine]).toEqual([`GitHub's title<img src="x"> **bold**`, "Your title<strong>Mine</strong>"]);
  });

  test("says what Keep mine does once where it is the same for every row, else on each row", () => {
    expect(last("sameWhy").keepMine).toEqual([KEEP_MINE_HELD]);
    expect(last("differs").keepMine).toEqual([KEEP_MINE_PUBLIC, KEEP_MINE_HELD]);
  });

  test("closing sends nothing, forgets the choices and gives the focus back to the button", () => {
    expect(runs.closed.views[2]!.send).toBe("Send 1 answer");
    expect(runs.closed.posts).toEqual([]);
    expect(runs.closed.views[3]).toMatchObject({ dialog: null, focus: "Review titles" });
    expect(chosen(last("closed"))).toEqual([[], []]);
  });
});

describe("an answer", () => {
  test("for all of one side sets every row, goes in one call, and closes the dialog with the focus on the list", () => {
    const { views, posts } = runs.allMine;
    expect(chosen(views[2]!)).toEqual([["Use GitHub's version"], ["Use GitHub's version"]]);
    expect(chosen(views[3]!)).toEqual([["Keep mine"], ["Keep mine"]]);
    expect(views[3]!.titles.map(({ icons }) => icons)).toEqual([1, 1]);
    expect(views[3]!.send).toBe("Send 2 answers");
    expect(posts).toEqual([{ path: "/api/remote-edits/answer", body: { answers: [1, 2].map((n) => ({ id: `E${n}`, token: `t${n}`, keep: "mine" })) } }]);
    expect(last("allMine")).toMatchObject({ dialog: null, line: null, focus: "Issues" });
    expect(runs.allTheirs.posts.map(({ body }) => (body["answers"] as { keep: string }[]).map(({ keep }) => keep))).toEqual([["remote", "remote"]]);
  });

  test("has the list, the edits and the answered issues' kept reads read again", () => {
    const reads = runs.allTheirs.readsAfterPosts;
    expect(reads).toContain("/api/issues");
    expect(reads).toContain("/api/remote-edits");
    expect(reads).toContain("/api/issues/I1");
    expect(reads).not.toContain("/api/issues/I9");
  });

  test("may be mixed: the settled row leaves, the refused one stays with the newer title and why, and the one with no choice waits", () => {
    const { views, posts } = runs.mixed;
    expect(posts.map(({ body }) => body)).toEqual([{ answers: [{ id: "E1", token: "t1", keep: "remote" }, { id: "E2", token: "t2", keep: "mine" }] }]);
    const after = views[4]!;
    expect(after.titles).toMatchObject([
      { group: "Issue #2: My title 2", theirs: "GitHub's titleA newer title", chosen: [], refusal: "GitHub's text changed again, so nothing was done. The newer text is shown here: choose again." },
      { group: "Issue #3: My title 3", chosen: [], refusal: "" },
    ]);
    expect(after.dialog!.text).toContain("1 title answered. Nothing was done for 1 title: each one below says why.");
    expect([after.send, after.focus]).toEqual(["Send 0 answers (disabled)", expect.stringContaining("Titles somebody else changed on GitHub")]);
    expect(last("mixed")).toMatchObject({ dialog: null, line: "Somebody else changed 2 titles on GitHubReview titles", focus: "Review titles" });
  });

  test("to the newer title goes with its token, though the line is gone by then", () => {
    expect(runs.lineGone.views[3]).toMatchObject({ line: null, titles: [{ chosen: [] }] });
    expect(runs.lineGone.posts[1]!.body).toEqual({ answers: [{ id: "E2", token: "t2b", keep: "remote" }] });
    expect(last("lineGone")).toMatchObject({ dialog: null, focus: "Issues" });
  });

  test("offers a refused row only what it can still take", () => {
    const second = (name: "over" | "stillAsked" | "answeredElsewhere") => last(name).titles[1]!;
    expect(second("over")).toMatchObject({ radios: [], refusal: "It is over: GitHub shows your text again." });
    expect(second("stillAsked")).toMatchObject({ radios: [], theirs: "GitHub's titleA newer title" });
    expect(second("answeredElsewhere")).toMatchObject({ radios: ["Use GitHub's version"], chosen: [], refusal: "It is being put back." });
    expect(last("answeredElsewhere").send).toBe("Send 2 answers");
  });

  test("that fails says why and keeps the choices", () => {
    expect(last("failed").dialog!.text).toContain("The record is busy");
    expect([chosen(last("failed")), last("failed").send]).toEqual([[["Keep mine"], []], "Send 1 answer"]);
  });
});
