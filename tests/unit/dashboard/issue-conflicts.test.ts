// What an answer in the conflict dialog sends, which lines of two texts are marked as differing, and what the reads say of an issue whose edit waits.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { RecordQueries } from "../../../src/dashboard/record/index.ts";
import type { Actor } from "../../../src/engine/index.ts";
import { openRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const ISSUES = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "issues");
const { agentQuestion, answer, askAgain, askedBy, askedNow, askedOf } = await import(path.join(ISSUES, "conflicts.ts"));
const { diffLines } = await import(path.join(ISSUES, "lineDiff.ts"));
const { ApiError } = await import(path.join(ISSUES, "..", "..", "api", "index.ts"));

const conflict = (field: string, token: string) => ({ field, mine: `my ${field}`, theirs: `their ${field}`, changedAt: "2026-12-25T00:00:00Z", changedBy: "ann", token });
const waiting = (field: string, value: unknown, base: unknown) => ({ id: field, field, value, base, state: "waiting", askedAt: "2026-12-25T00:00:00Z" });
const refusal = (conflicts: unknown[], pending: unknown[] = []) => new ApiError(409, { error: "refused", conflicts, pending });
const ISSUE = { updated_at: "now", title: "Old", body: "Old", milestone: null };

describe("the question for the agent", () => {
  const issue = { ...ISSUE, title: "Export as CSV", remote_url: "https://github.com/owner/repo/issues/12" };
  const about = (...fields: string[]) => askedBy(refusal(fields.map((field) => conflict(field, field)))).questions;

  test.each([
    [["body"], "the body"],
    [["title", "labels"], "the title and the labels"],
    [["title", "labels", "priority"], "the title, the labels and the priority"],
    [["state"], "the status"],
  ])("names %p in the order shown, and none of their values", (fields, named) => {
    expect(agentQuestion(issue, about(...fields))).toBe(`@bro What is the conflict on ${named} of "Export as CSV" (owner/repo#12)?`);
  });

  test("leaves out a field already chosen, until every one shown is", () => {
    const [title, labels] = about("title", "labels");
    expect(agentQuestion(issue, [{ ...title, keepsMine: true }, labels])).toContain("on the labels of");
    expect(agentQuestion(issue, [{ ...title, keepsMine: true }])).toContain("on the title of");
  });

  test("has no brackets for an issue with no address on GitHub", () => {
    expect(agentQuestion({ ...issue, remote_url: null }, about("title"))).toBe('@bro What is the conflict on the title of "Export as CSV"?');
  });

  test("stays one line with one pair of double quotes whatever the title holds", () => {
    expect(agentQuestion({ ...issue, title: 'Say "hi"\r\n\u2028to all ' }, about("title"))).toBe(`@bro What is the conflict on the title of "Say 'hi' to all" (owner/repo#12)?`);
  });
});

describe("an answer to a conflict", () => {
  const beside = [waiting("milestone", "v2", null)];
  const asked = askedBy(refusal([conflict("title", "t1"), conflict("body", "b1")], beside));

  test("keeping mine sends that field with its token and what waited beside it, and never a field still open", () => {
    expect(answer(asked, ["title"], "mine", ISSUE, beside).change).toEqual({ title: "my title", milestone: "v2", replace_remote: { title: "t1" } });
  });

  test("keeping GitHub's sends take_remote alone, so nothing else goes out with it", () => {
    expect(answer(asked, ["title", "body"], "theirs", ISSUE, beside).change).toEqual({ take_remote: ["title", "body"] });
  });

  test("a change that waited beside it is not sent once the record holds another value than the one it was made over", () => {
    expect(answer(asked, ["title"], "mine", { ...ISSUE, milestone: "v3" }, beside).change).toEqual({ title: "my title", replace_remote: { title: "t1" } });
    expect(answer(asked, ["title"], "mine", ISSUE, []).change).not.toHaveProperty("milestone");
  });

  test("a conflict of a new field is asked beside the choices already made, which keep their tokens", () => {
    const { chosen } = answer(asked, ["title", "body"], "mine", ISSUE, beside);
    const next = askAgain(chosen, asked.beside, refusal([conflict("milestone", "m1")]));
    expect(next.questions.map(({ field, token, keepsMine, asksAgain }: Record<string, unknown>) => [field, token, keepsMine, asksAgain])).toEqual([["title", "t1", true, false], ["body", "b1", true, false], ["milestone", "m1", false, true]]);
    expect(answer(next, ["milestone"], "theirs", ISSUE, []).change).toEqual({ title: "my title", body: "my body", replace_remote: { title: "t1", body: "b1" }, take_remote: ["milestone"] });
  });

  test("a state goes out with its status, and no value as an empty text", () => {
    const state = askedBy(refusal([{ ...conflict("state", "s1"), mine: { state: "closed", status: "not_planned" } }, { ...conflict("milestone", "m1"), mine: null }]));
    expect(answer(state, ["state", "milestone"], "mine", ISSUE, []).change).toEqual({ state: "closed", status: "not_planned", milestone: "", replace_remote: { state: "s1", milestone: "m1" } });
  });

  test("names each kept change it answers or sends again, over the issue as shown", () => {
    const kept = [waiting("title", "my title", "Old"), ...beside];
    const { over, answers } = answer(askedBy(refusal([conflict("title", "t1")], kept)), ["title"], "mine", ISSUE, kept);
    expect(over).toEqual(ISSUE);
    expect(answers.map(({ id }: { id: string }) => id)).toEqual(["title", "milestone"]);
  });

  test("a choice that stays after another conflict is about the change that answer was kept as", () => {
    const first = askedBy(refusal([conflict("title", "t1"), conflict("body", "b1")], [{ ...waiting("title", "my title", "Old"), id: "1" }, { ...waiting("body", "my body", "Old"), id: "2" }]));
    const { chosen } = answer(first, ["title", "body"], "mine", ISSUE, []);
    const next = askAgain(chosen, [], refusal([conflict("body", "b2")], [{ ...waiting("title", "my title", "Old"), id: "3" }, { ...waiting("body", "my body", "Old"), id: "4" }]));
    expect(next.questions.map(({ changeId, keepsMine }: Record<string, unknown>) => [changeId, keepsMine])).toEqual([["3", true], ["4", false]]);
  });

  describe("while newer edits come in", () => {
    const inConflict = (id: string, value: string, token = "t1") => ({ ...waiting("title", value, "Old"), id, state: "conflict", theirs: "their title", token });
    const { questions } = askedOf(inConflict("2", "Older"));
    const shown = (pending: unknown[], isNewer = true) => askedNow(questions, pending, isNewer).map(({ changeId, mine, mineChanged, asksAgain }: Record<string, unknown>) => [changeId, mine, mineChanged, asksAgain]);

    test("the question is about the newest, and says whether the edit or GitHub's value changed", () => {
      expect(shown([inConflict("3", "Newer")])).toEqual([["3", "Newer", true, false]]);
      expect(shown([inConflict("3", "Newer", "t2")])).toEqual([["3", "Newer", true, true]]);
      expect(shown([inConflict("3", "Older")])).toEqual([["3", "Older", false, false]]);
    });

    test("a choice already made on another field stays", () => {
      const body = { ...askedOf({ ...inConflict("1", "My body"), field: "body" }).questions[0], keepsMine: true };
      const now = askedNow([body, ...questions], [{ ...inConflict("1", "My body"), field: "body" }, inConflict("3", "Newer")], true);
      expect(now.map(({ field, keepsMine, mine }: Record<string, unknown>) => [field, keepsMine, mine])).toEqual([["body", true, "My body"], ["title", false, "Newer"]]);
    });

    test("an older read ends no question, and a change settled elsewhere or replaced by one with nothing to choose does", () => {
      expect(shown([inConflict("1", "Oldest")])).toEqual([["2", "Older", false, false]]);
      expect(shown([], false)).toHaveLength(1);
      expect(shown([])).toEqual([]);
      expect(shown([{ ...waiting("title", "Newer", "Old"), id: "3" }])).toEqual([]);
    });
  });

  test("an error with no conflict, and a waiting conflict with no value of GitHub's, ask nothing", () => {
    expect(askedBy(refusal([], beside))).toBeNull();
    expect(askedOf({ ...waiting("title", "Mine", "Old"), state: "conflict", why: "it is gone from GitHub" })).toBeNull();
  });
});

describe("the lines of two texts", () => {
  const only = (left: string, right: string) => {
    const found = diffLines(left, right) as Record<"left" | "right", { text: string; only: boolean }[]>;
    return [found.left, found.right].map((lines) => lines.filter((line) => line.only).map((line) => line.text));
  };

  test("are marked where only one text has them, whatever the line endings", () => {
    expect(only("a\r\nb\r\nc", "a\nx\nc\nd")).toEqual([["b"], ["x", "d"]]);
    expect(only("a\nb\nc\nd", "b\nc\ne\nd")).toEqual([["a"], ["e"]]);
    expect(only("same", "same")).toEqual([[], []]);
    expect(only("", "new")).toEqual([[], ["new"]]);
  });

  test("are all marked between the first and last difference of texts too long to compare", () => {
    const long = (word: string) => ["first", ...Array.from({ length: 2_500 }, (_, i) => `${word} ${i}`), "last"].join("\n");
    expect(only(long("a"), long("b")).map((lines) => lines.length)).toEqual([2_500, 2_500]);
  });
});

test("the lists and the page say which issues have a change that waits, a conflict before a wait, in as many queries for many issues as for one", () => {
  const HUMAN: Actor = { kind: "human" };
  const record = openRecord();
  const db = new Database(record.path, { readonly: true });
  try {
    const { store } = record;
    const keep = (issueId: string, field: string, state: "waiting" | "conflict") => store.pendingChanges.keep(HUMAN, { issueId, field, value: "x", base: "y", baseUpdatedAt: null, askedAt: "2026-12-25T00:00:00Z", why: null, theirs: null, state });
    const ids = ["Both", "Waits", "Untouched"].map((title) => store.createIssue(HUMAN, { title, body: "" }));
    let count = 0;
    const query = db.query.bind(db);
    db.query = ((sql: string) => (count++, query(sql))) as typeof db.query;
    const queries = new RecordQueries(db);
    const read = () => {
      count = 0;
      const rows = queries.issues();
      return { states: rows.map((row) => row.pending_change), count };
    };
    keep(ids[1]!, "title", "waiting");
    const few = read();
    keep(ids[0]!, "title", "conflict");
    keep(ids[0]!, "body", "waiting");
    const many = read();
    expect(many).toEqual({ states: ["conflict", "waiting", null], count: few.count });
    expect((queries.issueDetail(ids[0]!)!.issue as Record<string, unknown>).pending_change).toBe("conflict");
  } finally {
    db.close();
    record.close();
  }
});
