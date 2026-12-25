// What the dashboard answers to an edit of a mirrored issue that GitHub did not take at once: a 409 with what is kept, and none for one it took.
import { expect, setDefaultTimeout, test } from "bun:test";
import { madeOrKept } from "../../../src/dashboard/routes/kept-edit.ts";
import type { IssueUpdateResult } from "../../../src/engine/index.ts";

setDefaultTimeout(30_000);

const kept = (field: string) => ({ id: field, field, value: "Later", state: "waiting", why: "GitHub is out of reach", askedAt: "2026-12-24T10:00:00.000Z" });
const result = (changed: string[], ...pending: string[]) => ({ issue: {}, changed, pending: pending.map(kept) }) as unknown as IssueUpdateResult;

test("a field that is kept answers that it is, and one GitHub took is made, though a later change of it waits", () => {
  expect(() => madeOrKept({ title: "Mine" }, result([], "title"))).toThrow("Your change to the issue's title is kept, but not made: GitHub is out of reach.");
  for (const [input, made] of [[{ title: "Mine" }, result(["title"], "title")], [{ status: "done" }, result(["status"], "state")], [{ title: "Mine" }, result(["title"], "labels")]] as const) expect(madeOrKept(input, made)).toBe(made);
});
