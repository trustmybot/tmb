// failed_review_list: the failed verdicts of a period across feature branches, with what blocked each, and the
// period it shares with failed_check_list. Built on a record alone, no git.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { type FailedReviewList, HandlerError, OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

type Agent = Actor & { kind: "agent" };
const PLANNER: Agent = { kind: "agent", role: "planner", host: "h" };
const reviewer = (host: string): Agent => ({ kind: "agent", role: "reviewer", host });

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "tmb-failed-review-list-"));
  const opened = openCopiedProjectStore(dir);
  if (!opened.ok) throw opened.error;
  store = opened.store;
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

const list = (input: Record<string, unknown> = {}, actor = PLANNER) => OPERATIONS.failed_review_list.run(store, actor, input) as FailedReviewList;
const branch = (name: string): string => store.createFeature(PLANNER, { name, baseBranch: "dev", baseCommit: "base000" });
const blocks = (...texts: string[]) => texts.map((text) => ({ text, blocking: true }));
const note = { text: "a note", blocking: false };
type More = { verdict?: string; findings?: unknown[]; carriedFrom?: string; runId?: string; by?: Actor };
const review = (featureId: string, commitSha: string, at: string, { verdict = "fail", findings = blocks("broken"), by = reviewer("h"), ...more }: More = {}): string =>
  store.backdated(at, () => store.appendReview(by, { featureId, commitSha, verdict, findings, ...more }));
const day = (number: number) => `2026-01-0${number}T00:00:00.000Z`;
const commits = (input: Record<string, unknown> = {}) => list(input).failedReviews.map((each) => each.commit);

describe("failed_review_list", () => {
  test("lists each failed verdict across branches, newest first, with its blocking findings, its count of notes, its round and the totals", () => {
    const [a, b] = [branch("feat/a"), branch("feat/b")];
    const first = review(a, "a1", day(1), { findings: [...blocks("one", "two"), note] });
    const other = review(b, "b1", day(2));
    review(a, "a2", day(3), { verdict: "pass", findings: [note] });
    const second = review(a, "a3", day(4), { findings: [note, ...blocks("three"), note] });
    expect(list()).toEqual({
      failedReviews: [
        { id: second, at: day(4), feature: "feat/a", repo: null, commit: "a3", round: 2, blocking: ["three"], notes: 2 },
        { id: other, at: day(2), feature: "feat/b", repo: null, commit: "b1", round: 1, blocking: ["broken"], notes: 0 },
        { id: first, at: day(1), feature: "feat/a", repo: null, commit: "a1", round: 1, blocking: ["one", "two"], notes: 1 },
      ],
      total: 3,
      findings: 4,
    });
    expect(commits({ feature: "feat/b" })).toEqual(["b1"]);
    // The round counts the branch's failed reviews before the period too.
    expect(list({ since: "2026-01-04" })).toMatchObject({ failedReviews: [{ commit: "a3", round: 2 }], total: 1, findings: 1 });
  });

  test("the period holds its start and not its end", () => {
    const a = branch("feat/a");
    review(a, "before", "2025-12-31T23:59:59.999Z");
    review(a, "start", day(1));
    review(a, "last", "2026-01-01T23:59:59.999Z");
    review(a, "end", day(2));
    expect(commits({ since: "2026-01-01", until: "2026-01-02" })).toEqual(["last", "start"]);
    expect(commits({ since: "2026-01-02" })).toEqual(["end"]);
    expect(commits({ until: "2026-01-01" })).toEqual(["before"]);
    expect(commits({ since: "2026-01-01T01:00:00+01:00", until: "2026-01-01T23:59" })).toEqual(["start"]);
    expect(list({ since: "2027-01-01" })).toEqual({ failedReviews: [], total: 0, findings: 0 });
  });

  test("cuts a finding over 400 characters with a mark, never inside a character", () => {
    review(branch("feat/a"), "a1", day(1), { findings: blocks("x".repeat(400), "🙂".repeat(401)) });
    expect(list().failedReviews[0]!.blocking).toEqual(["x".repeat(400), `${"🙂".repeat(399)}…`]);
  });

  test("leaves out a panel's report and counts a carried review once", () => {
    const a = branch("feat/a");
    const run = store.appendRun(reviewer("h"), { featureId: a, role: "reviewer" });
    review(a, "a1", day(1), { verdict: "panel_report", runId: run });
    const judged = review(a, "a1", day(2));
    review(a, "a2", day(3), { carriedFrom: judged });
    review(a, "a3", day(4));
    expect(list()).toMatchObject({ failedReviews: [{ commit: "a3", round: 2 }, { id: judged, round: 1 }], total: 2, findings: 2 });
  });

  test("hides another's verdict on a branch with a panel from a reviewer, in the totals too, and from no one else", () => {
    const [a, b] = [branch("feat/a"), branch("feat/b")];
    store.updateFeature(PLANNER, a, { panel: { commit: "a2", hosts: ["h", "other"], approval: "yes", at: day(2) } });
    review(a, "a1", day(1), { by: PLANNER });
    review(a, "a2", day(2), { by: reviewer("other") });
    review(b, "b1", day(3), { by: PLANNER });
    expect(list({}, reviewer("other"))).toMatchObject({ failedReviews: [{ commit: "b1" }, { commit: "a2", round: 2 }], total: 2, findings: 2 });
    expect(list().total).toBe(3);
  });

  test("pages with the whole period's totals and the next offset", () => {
    const a = branch("feat/a");
    for (const number of [1, 2, 3]) review(a, `a${number}`, day(number), { findings: blocks("x", "y") });
    expect(list({ limit: 2 })).toMatchObject({ failedReviews: [{ commit: "a3" }, { commit: "a2" }], total: 3, findings: 6, nextOffset: 2, more: expect.stringContaining("offset 2") });
    const last = list({ limit: 2, offset: 2 });
    expect(last).toMatchObject({ failedReviews: [{ commit: "a1", round: 1 }], total: 3, findings: 6 });
    expect(last).not.toHaveProperty("nextOffset");
  });

  test("refuses a branch the record does not hold", () => {
    expect(() => list({ feature: "feat/none" })).toThrow("no feature branch feat/none in the record; feature_list lists them");
  });
});

describe("a wrong period", () => {
  for (const tool of ["failed_review_list", "failed_check_list"] as const) {
    test(`is refused by name by ${tool}`, () => {
      const refusal = (input: Record<string, unknown>): string => {
        try {
          OPERATIONS[tool].run(store, PLANNER, input);
        } catch (error) {
          if (error instanceof HandlerError && error.code === "invalid_input") return error.message;
          throw error;
        }
        throw new Error("not refused");
      };
      for (const value of ["yesterday", "", "2026-02-30", "2026-02-30T00:00:00Z", "2026-01-01T25:00:00Z", "2026-01", "2026-01-01 10:00"]) {
        expect(refusal({ since: value })).toBe(`since must be an ISO date such as 2027-01-18, or a date and time such as 2027-01-18T09:30:00Z, got ${JSON.stringify(value)}`);
        expect(refusal({ until: value })).toStartWith("until must be an ISO date");
      }
      expect(refusal({ since: "2026-01-01", until: "2026-01-01" })).toStartWith('since must be before until, got since "2026-01-01" and until "2026-01-01"');
      expect(refusal({ since: "2026-01-02", until: "2026-01-01T00:00:00Z" })).toContain("since must be before until");
    });
  }
});
