// The marks of an edit somebody else made on GitHub of the user's own texts, the dialog that compares the two texts and takes the answer,
// and the outcomes somebody else ticked. The reads and the two write routes are in tests/integration/dashboard/others-edits.test.ts.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { Run, Scenario, View } from "./others-edits-render.ts";

setDefaultTimeout(30_000);

const AT = "2026-12-20T10:00:00Z";
const EARLIER = "2026-12-01T10:00:00Z";
const ann = { login: "ann", at: AT, yours: false };
const bob = { login: "bob", at: AT, yours: false };
const unnamed = { login: null, at: AT, yours: false };
const you = { login: "me", at: AT, yours: true };
type Edit = Record<string, unknown>;
const edit = (kind: string, fields: Edit = {}): Edit => ({ id: `E-${kind}`, target: { kind, id: `$${kind}` }, field: "body", mine: "Same\nMine", theirs: "Same\nTheirs", editors: [ann], sure: true, token: "t1", state: "open", why: null, ...fields });
const title = (fields: Edit = {}) => edit("issue", { id: "E-title", field: "title", mine: "The goal", theirs: "Another goal", ...fields });
const kept = { state: "kept" };
const PULL_SYNC = "sync.issues.direction is pull. tmb does not put your text back on GitHub, which goes on showing the other";
const NOTE = `ann edited it at ${AT}, then the user at ${AT}. The newest edit is the user's own: keeping mine replaces it too, with the text from before both`;

const compare = (id: string) => ({ press: `[data-remote-edit="${id}"] button` });
const answer = (keep: "mine" | "remote") => ({ press: `[data-answer=${keep}]` });
const showing = (...edits: Edit[]): Scenario => ({ page: "issue", reads: [{ remote_edits: edits }], steps: [compare(String(edits[0]!["id"]))] });
const newer = title({ theirs: "A third goal", token: "t2", editors: [bob, ann] });
const ticks = (id: string, outcomes: unknown[]) => ({ id, outcomes });
const conflict = { id: "P1", field: "title", value: "My new goal", base: "The goal", state: "conflict", askedAt: AT, theirs: "Another goal", theirsChangedAt: AT, theirsChangedBy: "ann", theirsEditors: [you, ann], theirsSure: false, token: "c1" };

const SCENARIOS = {
  everyText: { page: "issue", reads: [{ remote_edits: [title(), edit("issue"), edit("comment", kept), edit("note", { editors: [ann, you, bob, ann] }), edit("decision")] }], steps: [{ press: "[data-comment] summary" }] },
  none: { page: "issue", reads: [{}] },
  open: showing(edit("issue", { theirs: 'Same\n<img src="x"> **bold**<script>1</script>', editors: [ann, you] })),
  held: showing(title({ why: PULL_SYNC })),
  kept: showing(title(kept)),
  keptHeld: showing(title({ ...kept, why: PULL_SYNC })),
  noted: showing(title({ editors: [you, ann], note: NOTE })),
  notedUnnamed: showing(title({ editors: [you, unnamed, ann], note: NOTE })),
  notedOnlyUnnamed: showing(title({ editors: [you, unnamed], note: NOTE })),
  notedOnlyYou: showing(title({ editors: [you], sure: false, note: NOTE })),
  unnamed: showing(title({ editors: [unnamed, ann], sure: false })),
  onlyYou: showing(title({ editors: [you], sure: false })),
  noEditors: showing(title({ editors: [], sure: false })),
  dismissed: { page: "issue", reads: [{ remote_edits: [title()] }], steps: [compare("E-title"), { key: "Escape" }, compare("E-title"), { press: "[data-dialog-backdrop]" }] },
  taken: { page: "issue", reads: [{ remote_edits: [title()] }, { remote_edits: [] }], answers: [{ answers: [{ id: "E-title", result: "taken" }] }], steps: [compare("E-title"), answer("remote")] },
  keptNow: { page: "issue", reads: [{ remote_edits: [title()] }, { remote_edits: [title(kept)] }], answers: [{ answers: [{ id: "E-title", result: "kept", edit: title(kept) }] }], steps: [compare("E-title"), answer("mine")] },
  changedAgain: { page: "issue", reads: [{ remote_edits: [title()] }, { remote_edits: [newer] }, { remote_edits: [] }], answers: [{ answers: [{ id: "E-title", result: "refused", why: "the token is old", edit: newer }] }, { answers: [{ id: "E-title", result: "taken" }] }], steps: [compare("E-title"), answer("mine"), answer("remote")] },
  stillAsked: { page: "issue", reads: [{ remote_edits: [title()] }, { remote_edits: [] }], answers: [{ answers: [{ id: "E-title", result: "refused", why: "the token is old", edit: { ...newer, state: "checking", editors: [], sure: false } }] }], steps: [compare("E-title"), answer("mine")] },
  sameTextRefused: { page: "issue", reads: [{ remote_edits: [title()] }], answers: [{ answers: [{ id: "E-title", result: "refused", why: "the user's text is being put back on GitHub now, so nothing was done: answer once that is over", edit: title() }] }], steps: [compare("E-title"), answer("remote")] },
  unknownReason: { page: "issue", reads: [{ remote_edits: [title()] }], answers: [{ answers: [{ id: "E-title", result: "refused", why: "a reason of a later tmb", edit: title() }] }], steps: [compare("E-title"), answer("remote")] },
  settledElsewhere: { page: "issue", reads: [{ remote_edits: [title()] }, { remote_edits: [] }], answers: [{ answers: [{ id: "E-title", result: "refused", why: "it is settled already: the record holds GitHub's text" }] }], steps: [compare("E-title"), answer("mine"), { key: "Escape" }] },
  failed: { page: "issue", reads: [{ remote_edits: [title()] }], steps: [compare("E-title"), answer("mine")] },
  ownChange: { page: "issue", reads: [{ remote_edits: [], pending: [conflict] }], steps: [{ press: "[data-waiting-change=title] button" }] },
  ownChangeUnnamed: { page: "issue", reads: [{ remote_edits: [], pending: [{ ...conflict, theirsEditors: [], theirsChangedBy: null }] }], steps: [{ press: "[data-waiting-change=title] button" }] },
  pull: { page: "pull", reads: [{ remote_edits: [edit("comment"), edit("note", kept)] }, { remote_edits: [] }], answers: [{ answers: [{ id: "E-comment", result: "taken" }] }], steps: [compare("E-comment"), answer("remote")] },
  pullNone: { page: "pull", reads: [{}] },
  ticks: {
    page: "issue",
    reads: [{ ticks_to_confirm: [ticks("T1", [{ outcome: "It <b>works</b>", tickedBy: ann }, { outcome: "It is fast", tickedBy: ann }, { outcome: "It is safe", tickedBy: null }]), ticks("T2", [{ outcome: "It is done", tickedBy: unnamed }])] }, { ticks_to_confirm: [] }],
    answers: [{ confirmed: [{ id: "T1", result: "confirmed" }] }],
    steps: [{ press: "[data-ticks] button" }],
  },
  ticksApart: { page: "issue", reads: [{ ticks_to_confirm: [ticks("T1", [{ outcome: "It works", tickedBy: ann }, { outcome: "It is fast", tickedBy: { ...ann, at: EARLIER } }, { outcome: "It is safe", tickedBy: ann }])] }] },
  ticksRefused: { page: "issue", reads: [{ ticks_to_confirm: [ticks("T1", [{ outcome: "It works", tickedBy: ann }])] }, { ticks_to_confirm: [] }], answers: [{ confirmed: [{ id: "T1", result: "refused", why: "none of its ticks waits for a confirmation" }] }], steps: [{ press: "[data-ticks] button" }] },
} satisfies Record<string, Scenario>;

let runs: Record<keyof typeof SCENARIOS, Run>;
beforeAll(async () => {
  const proc = Bun.spawn([process.execPath, path.join(import.meta.dir, "others-edits-render.ts"), JSON.stringify(SCENARIOS)], { stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (code !== 0) throw new Error(`others-edits-render.ts exited ${code}: ${err}`);
  ({ runs } = JSON.parse(out) as { runs: typeof runs });
}, 60_000);

const last = (name: keyof typeof SCENARIOS): View => runs[name].views.at(-1)!;
const dialogOf = (name: keyof typeof SCENARIOS) => last(name).dialog!;
const KEEP_MINE_PUBLIC = "Keep mine puts your text back on GitHub in place of GitHub's version, for everyone who can see it there.";

describe("the mark", () => {
  test("stands in words, with an icon, on the title, the description, a comment, a note and a decision, folded or open", () => {
    const [folded, opened] = runs.everyText.views;
    expect(folded!.title).toBe("The goalEdited by ann on GitHubCompare");
    const marks = Object.fromEntries(folded!.entries.map((entry) => [/My (description|comment|note|decision)/.exec(entry.text)![0], entry.marks]));
    expect(marks).toEqual({
      "My description": ["Edited by ann on GitHubCompare"],
      "My comment": ["GitHub shows another textCompare"],
      "My note": ["Edited by ann and bob on GitHubCompare"],
      "My decision": ["Edited by ann on GitHubCompare"],
    });
    expect(folded!.entries.every(({ icons }) => icons === 1)).toBe(true);
    expect([folded!.entries[0]!.isOpen, opened!.entries[0]!.isOpen]).toEqual([false, true]);
    expect(opened!.entries[0]!.marks).toEqual(folded!.entries[0]!.marks);
  });

  test("is on no text without such an edit", () => {
    expect(last("none").title).toBe("The goal");
    expect(last("none").entries.flatMap(({ marks }) => marks)).toEqual([]);
    expect(last("pullNone").entries).toEqual([]);
  });

  test("says in words that GitHub does not name an editor", () => {
    expect(runs.unnamed.views[0]!.title).toContain("Edited on GitHub by ann and an account it no longer names");
    for (const name of ["noEditors", "onlyYou"] as const) expect(runs[name].views[0]!.title).toContain("Edited on GitHub by somebody it does not name");
  });

  test("stands on a pull request's comments, whose answer waits in the same dialog", () => {
    const [before, compared, after] = runs.pull.views;
    expect(before!.entries.map(({ marks }) => marks)).toEqual([["Edited by ann on GitHubCompare"], ["GitHub shows another textCompare"]]);
    expect(compared!.dialog!.name).toBe("Comment: compare the two texts");
    expect(runs.pull.posts).toEqual([{ path: "/api/remote-edits/answer", body: { answers: [{ id: "E-comment", token: "t1", keep: "remote" }] } }]);
    expect(after).toMatchObject({ dialog: null, entries: [], focus: "Ship it" });
  });
});

describe("the dialog", () => {
  test("shows both texts as text, marks the lines of one side by a sign and words, and names every editor, the user as you", () => {
    const { name, text, mine, theirs, marked, markup } = dialogOf("open");
    expect(name).toBe("Description: compare the two texts");
    expect(mine).toStartWith("Your text1 line only in yours, marked +");
    expect(theirs).toStartWith("GitHub's text1 line only in GitHub's, marked −");
    expect(marked).toEqual(["+only in yours: Mine", `−only in GitHub's: <img src="x"> **bold**<script>1</script>`]);
    expect(markup).toBe(0);
    expect(text).toMatch(/Edited on GitHub by ann .+, you .+\./);
    expect(text).not.toContain("may not name everyone");
  });

  test("says before it is pressed what Keep mine does: back on GitHub, or in tmb alone and why", () => {
    expect(dialogOf("open").buttons).toEqual([
      { name: "Keep mine", disabled: false, describedBy: KEEP_MINE_PUBLIC },
      { name: "Use GitHub's version", disabled: false, describedBy: "" },
    ]);
    expect(dialogOf("held").buttons[0]!.describedBy).toBe(`Keep mine keeps your text in tmb alone. S${PULL_SYNC.slice(1)}.`);
  });

  test("of a kept text compares the two, says why GitHub shows the other, and still offers GitHub's", () => {
    expect(dialogOf("kept").text).toContain("You kept your text. The next sync puts it back on GitHub.");
    expect(dialogOf("keptHeld").text).toContain(`You kept your text, and GitHub shows another. S${PULL_SYNC.slice(1)}.`);
    for (const name of ["kept", "keptHeld"] as const) expect(dialogOf(name).buttons.map((button) => button.name)).toEqual(["Use GitHub's version"]);
  });

  test("warns the user in its own words that Keep mine replaces their newer edit too, and only where the edit has a note", () => {
    const warning = (names: string) => `You edited GitHub's text after ${names}. Keep mine replaces your newer edit too.`;
    expect(dialogOf("noted").text).toContain(warning("ann"));
    expect(dialogOf("notedUnnamed").text).toContain(warning("ann and an account it no longer names"));
    for (const name of ["notedOnlyUnnamed", "notedOnlyYou"] as const) expect(dialogOf(name).text).toContain(warning("somebody else"));
    expect(dialogOf("noted").text).not.toContain("the user");
    expect(dialogOf("noted").text).not.toContain(AT);
    expect(dialogOf("open").text).not.toContain("your newer edit");
  });

  test("says where GitHub names an account no longer, not everyone, or nobody", () => {
    expect(dialogOf("unnamed").text).toMatch(/by an account GitHub no longer names .+, ann .+\. GitHub may not name everyone who edited it\./);
    expect(dialogOf("onlyYou").text).toContain("GitHub may not name everyone who edited it.");
    expect(dialogOf("noEditors").text).toContain("Edited on GitHub, which does not say by whom.");
  });

  test("closed, sends nothing and gives the focus back to the mark's button", () => {
    const { views, posts } = runs.dismissed;
    for (const at of [2, 4]) expect(views[at]).toMatchObject({ dialog: null, focus: "Compare: Title" });
    expect(posts).toEqual([]);
  });
});

describe("an answer", () => {
  test("goes out with the token of the text shown, and the page reads the issue again", () => {
    expect(runs.taken.posts).toEqual([{ path: "/api/remote-edits/answer", body: { answers: [{ id: "E-title", token: "t1", keep: "remote" }] } }]);
    expect(last("taken")).toMatchObject({ dialog: null, title: "The goal", focus: "Edit" });
    expect(runs.keptNow.posts[0]!.body).toEqual({ answers: [{ id: "E-title", token: "t1", keep: "mine" }] });
    expect(last("keptNow")).toMatchObject({ dialog: null, title: "The goalGitHub shows another textCompare", focus: "Compare: Title" });
  });

  test("refused as the text changed shows the newer one, and the next answer is to that one", () => {
    const { views, posts } = runs.changedAgain;
    expect(views[2]!.dialog!.text).toContain("GitHub's text changed again, so nothing was done. The newer text is shown here: choose again.");
    expect(views[2]!.dialog!.theirs).toContain("A third goal");
    expect(views[2]!.dialog!.text).toContain("Edited on GitHub by bob");
    expect(posts[1]!.body).toEqual({ answers: [{ id: "E-title", token: "t2", keep: "remote" }] });
    expect(views[3]!.dialog).toBeNull();
  });

  test("refused while GitHub is still to say who edited the newer text cannot be given yet", () => {
    const { text, theirs, buttons } = dialogOf("stillAsked");
    expect(theirs).toContain("A third goal");
    expect(text).toContain("GitHub is still to say who edited this text. You can answer once the next sync has asked.");
    expect(buttons.every(({ disabled }) => disabled)).toBe(true);
  });

  test("refused for another reason says it, and does not say that the text changed", () => {
    expect(dialogOf("sameTextRefused").text).toContain("Your text is being put back on GitHub now, so nothing was done. Answer once that is over.");
    expect(dialogOf("sameTextRefused").text).not.toContain("changed again");
    expect(dialogOf("unknownReason").text).toContain("A reason of a later tmb.");
    const [, , refused, closed] = runs.settledElsewhere.views;
    expect(refused!.dialog!.text).toContain("It is settled already: the record holds GitHub's text.");
    expect(refused!.dialog!.buttons.every(({ disabled }) => disabled)).toBe(true);
    expect(closed).toMatchObject({ dialog: null, title: "The goal", focus: "Edit" });
  });

  test("the server failed on says so and can be given again", () => {
    expect(last("failed").alerts).toEqual(["The record is busy"]);
    expect(dialogOf("failed").buttons.every(({ disabled }) => !disabled)).toBe(true);
  });
});

test("with an unsent change of the user's own only the conflict dialog asks, and it names the editors", () => {
  const [page, asked] = runs.ownChange.views;
  expect(page!.title).toBe("The goal");
  expect(asked!.dialog!.name).toBe("Choose which value to keep");
  expect(asked!.dialog!.text).toMatch(/Edited on GitHub by you .+, ann .+\. GitHub may not name everyone who edited it\./);
});

test("a conflict whose editors GitHub does not name says when GitHub's text changed", () => {
  const { dialog, times } = last("ownChangeUnnamed");
  expect(dialog!.text).toContain("Edited on GitHub, which does not say by whom. Changed there ");
  expect(times).toEqual([AT]);
});

describe("outcomes somebody else ticked", () => {
  test("by one person at two times show each time, and the button names the person once", () => {
    const { entries, times, confirms } = last("ticksApart");
    expect(entries[0]!.marks[0]).toMatch(/^ann ticked “It works” and “It is safe” on GitHub .+ann ticked “It is fast” on GitHub .+Confirm/);
    expect(times).toEqual([AT, EARLIER]);
    expect(confirms).toEqual(["Confirm: ticked by ann"]);
  });

  test("stand on the description's entry with who ticked which, and are confirmed by their edit's id", () => {
    const [page, confirmed] = runs.ticks.views;
    const [first, second] = page!.entries[0]!.marks;
    expect(first).toMatch(/^ann ticked “It <b>works<\/b>” and “It is fast” on GitHub .+Somebody ticked “It is safe” on GitHubConfirmConfirming may close the issue\.$/);
    expect(second).toStartWith("An account GitHub no longer names ticked “It is done” on GitHub");
    expect(runs.ticks.posts).toEqual([{ path: "/api/ticks/confirm", body: { ids: ["T1"] } }]);
    expect(confirmed!.entries[0]!.marks).toEqual([]);
    expect(confirmed!.alerts).toEqual([]);
  });

  test("whose confirmation is refused say why, also once they are gone", () => {
    expect(last("ticksRefused").alerts).toEqual(["Nothing was confirmed: none of its ticks waits for a confirmation."]);
  });
});
