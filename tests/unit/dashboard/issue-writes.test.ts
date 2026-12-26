// The line an issue page's writes wait in: one at a time and in order, the waiting choices of a field as one, and which
// values the page's own writes left, so one changed elsewhere is told apart.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type Choice, type ChoiceFieldName, IssueWrites, valuesToSend } from "../../../src/dashboard/web/api/issueWrites.ts";

setDefaultTimeout(30_000);

type Sent = { field: string; values: string[]; choice: Choice; answer: (error?: Error) => Promise<void> };

const changedMeanwhile = new Error("changed meanwhile");

/** A line whose choices are answered by the test, with what was sent so far. */
function line() {
  const writes = new IssueWrites();
  const sent: Sent[] = [];
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const choose = (field: ChoiceFieldName, values: string[], saved: string[] = [], isList = true) => {
    writes.choose(field, {
      values,
      over: { updated_at: "t1", [field]: saved },
      isList,
      staysInMenu: (error) => error !== changedMeanwhile,
      send: (choice) =>
        new Promise<void>((resolve, reject) => {
          sent.push({ field, values: choice.values, choice, answer: (error) => (error ? reject(error) : resolve(), settle()) });
        }),
    });
    return settle();
  };
  return { writes, sent, choose, settle };
}

const warnsOnLeave = () => {
  const leaving = new Event("beforeunload", { cancelable: true });
  (globalThis as unknown as EventTarget).dispatchEvent(leaving);
  return leaving.defaultPrevented;
};

describe("the choices of an issue's fields", () => {
  test("go out one at a time and in order, each shown as wanted from the moment it is made", async () => {
    const { writes, sent, choose } = line();
    await choose("assignees", ["zax"]);
    await choose("labels", ["one"]);
    expect(sent.map(({ field }) => field)).toEqual(["assignees"]);
    expect([writes.choice("assignees").wanted, writes.choice("labels").wanted]).toEqual([["zax"], ["one"]]);
    await sent[0]!.answer();
    expect(sent.map(({ field }) => field)).toEqual(["assignees", "labels"]);
    expect(writes.choice("assignees")).toEqual({ wanted: null, outcome: { values: ["zax"], error: null } });
    await sent[1]!.answer();
    expect(writes.choice("labels")).toEqual({ wanted: null, outcome: { values: ["one"], error: null } });
  });

  test("several that wait for one field are one write of the last, in the first one's place", async () => {
    const { sent, choose } = line();
    await choose("assignees", ["zax"]);
    await choose("priority", ["low"], [], false);
    await choose("type", ["bug"], [], false);
    await choose("priority", ["high"], [], false);
    for (let at = 0; at < 3; at += 1) await sent[at]!.answer();
    expect(sent.map(({ field, values }) => [field, ...values])).toEqual([["assignees", "zax"], ["priority", "high"], ["type", "bug"]]);
  });

  test("one that fails keeps why on its own field, and those behind it still go out", async () => {
    const { writes, sent, choose } = line();
    await choose("assignees", ["zax"]);
    await choose("labels", ["one"]);
    const refused = new Error("refused");
    await sent[0]!.answer(refused);
    expect(writes.choice("assignees")).toEqual({ wanted: null, outcome: { values: ["zax"], error: refused } });
    expect(writes.choice("labels")).toEqual({ wanted: ["one"], outcome: null });
    expect(sent.map(({ field }) => field)).toEqual(["assignees", "labels"]);
  });

  test("one put back before it was sent is not sent, and one put back while its write runs is", async () => {
    const { sent, choose } = line();
    await choose("type", ["bug"], [], false);
    await choose("labels", ["one"]);
    await choose("labels", []);
    await choose("type", [], [], false);
    await sent[0]!.answer();
    await sent[1]!.answer();
    expect(sent.map(({ field, values }) => [field, ...values])).toEqual([["type", "bug"], ["type"]]);
  });

  test("a list sends what the person added and removed over what the field holds by then", async () => {
    const { sent, choose } = line();
    const sends = (held: string[]) => valuesToSend(sent[1]!.choice, held);
    await choose("labels", ["kept", "one"], ["kept", "gone"]);
    await choose("labels", ["one", "two"], ["kept", "gone"]);
    await sent[0]!.answer();
    expect(sends(["kept", "one", "mark"])).toEqual(["one", "mark", "two"]);
  });

  test("a list sends both of two picks when the first was not saved, and an entry taken off and put back", async () => {
    const both = line();
    await both.choose("labels", ["one"]);
    await both.choose("labels", ["one", "two"]);
    await both.sent[0]!.answer(new Error("a conflict"));
    expect(valuesToSend(both.sent[1]!.choice, [])).toEqual(["one", "two"]);

    const again = line();
    await again.choose("labels", [], ["one"]);
    await again.choose("labels", ["one"], ["one"]);
    await again.sent[0]!.answer();
    expect(valuesToSend(again.sent[1]!.choice, [])).toEqual(["one"]);
  });

  for (const field of ["assignees", "labels"] as const) {
    describe(`two picks of ${field}, the second made while the first is being saved`, () => {
      /** What the last of `picks` sends over `held` once each one sent before it was answered with its error, or saved. */
      const lastSends = async (saved: string[], picks: string[][], held: string[], errors: (Error | undefined)[] = []) => {
        const { sent, choose } = line();
        for (const values of picks) await choose(field, values, saved);
        await sent[0]!.answer(errors[0]);
        expect(sent).toHaveLength(2);
        return valuesToSend(sent[1]!.choice, held);
      };
      const failed = [new Error("refused")];

      test("leave what somebody else did to the first one's values once it was saved", async () => {
        expect(await lastSends([], [["mona"], ["mona", "zax"]], [])).toEqual(["zax"]);
        expect(await lastSends(["gone"], [[], ["zax"]], ["gone"])).toEqual(["gone", "zax"]);
        expect(await lastSends([], [["mona"], ["mona", "zax"], ["mona", "zax", "ann"]], [])).toEqual(["zax", "ann"]);
      });

      test("leave what somebody else added and removed before the first was saved", async () => {
        expect(await lastSends(["gone"], [["gone", "mona"], ["gone", "mona", "zax"]], ["ben", "mona"])).toEqual(["ben", "mona", "zax"]);
      });

      test("are both sent by the second when the first failed, additions and removals", async () => {
        expect(await lastSends([], [["mona"], ["mona", "zax"]], [], failed)).toEqual(["mona", "zax"]);
        expect(await lastSends(["gone"], [[], ["zax"]], ["gone"], failed)).toEqual(["zax"]);
        expect(await lastSends([], [["mona"], ["mona", "zax"], ["mona", "zax", "ann"]], [], failed)).toEqual(["mona", "zax", "ann"]);
      });

      test("take the first one back, also when it failed but was saved after all", async () => {
        for (const errors of [[], failed]) {
          expect(await lastSends([], [["mona"], []], ["mona", "ben"], errors)).toEqual(["ben"]);
          expect(await lastSends(["zax"], [[], ["zax"]], ["ben"], errors)).toEqual(["ben", "zax"]);
        }
      });

      test("a third made while the second is being saved carries what neither saved, and leaves what the page read meanwhile", async () => {
        const { sent, choose } = line();
        await choose(field, ["mona"]);
        await choose(field, ["mona", "zax"]);
        await sent[0]!.answer(failed[0]);
        await choose(field, ["mona", "zax", "ann"], ["ben"]);
        await sent[1]!.answer(failed[0]);
        expect(valuesToSend(sent[2]!.choice, ["ben"])).toEqual(["ben", "mona", "zax", "ann"]);
      });

      test("a third sends only its own once the second, which carried the failed first, was saved", async () => {
        const { sent, choose } = line();
        await choose(field, ["mona"]);
        await choose(field, ["mona", "zax"]);
        await sent[0]!.answer(failed[0]);
        await choose(field, ["mona", "zax", "ann"]);
        await sent[1]!.answer();
        expect(valuesToSend(sent[2]!.choice, [])).toEqual(["ann"]);
      });
    });

    describe(`a pick of ${field} after a refused one`, () => {
      const refused = new Error("refused");
      /** What the last of `picks` sends over `held`; each pick is made over what the page read by then, once the one before it was not saved. */
      const lastSends = async (picks: { read: string[]; values: string[] }[], held: string[], error = refused) => {
        const { sent, choose } = line();
        for (const [at, { read, values }] of picks.entries()) {
          await sent[at - 1]?.answer(error);
          await choose(field, values, read);
        }
        expect(sent).toHaveLength(picks.length);
        return valuesToSend(sent.at(-1)!.choice, held);
      };

      test("leaves what somebody else added, before the refused one or after it, read by the page or not", async () => {
        for (const read of [["gone"], ["gone", "theirs"]]) {
          expect(await lastSends([{ read: ["gone"], values: ["gone", "mona"] }, { read, values: ["mona"] }], ["gone", "theirs"])).toEqual(["theirs", "mona"]);
        }
      });

      test("still sends what the refused one added and removed", async () => {
        expect(await lastSends([{ read: ["gone"], values: ["mona"] }, { read: ["gone"], values: ["mona", "zax"] }], ["gone"])).toEqual(["mona", "zax"]);
        expect(await lastSends([{ read: ["gone"], values: ["mona"] }, { read: ["gone"], values: ["mona", "zax"] }, { read: ["gone"], values: ["zax"] }], ["gone"])).toEqual(["zax"]);
      });

      test("still sends what a refused one put back or took off again", async () => {
        const putBack = [{ read: ["zax"], values: ["mona"] }, { read: ["zax"], values: ["mona", "zax"] }, { read: ["zax"], values: ["mona", "zax", "ann"] }];
        expect(await lastSends(putBack, [])).toEqual(["mona", "zax", "ann"]);
        const takenOff = [{ read: [], values: ["mona", "zax"] }, { read: [], values: ["zax"] }, { read: [], values: ["zax", "ann"] }];
        expect(await lastSends(takenOff, ["mona"])).toEqual(["zax", "ann"]);
      });

      test("takes back in the menu what the refused one added", async () => {
        expect(await lastSends([{ read: ["old"], values: ["old", "mona", "zax"] }, { read: ["old"], values: ["old", "zax"] }], ["old"])).toEqual(["old", "zax"]);
      });

      test("starts again from the issue as read when the menu no longer shows the refused values", async () => {
        expect(await lastSends([{ read: ["old"], values: ["old", "mona"] }, { read: ["old", "theirs"], values: ["theirs"] }], ["old", "theirs"], changedMeanwhile)).toEqual(["theirs"]);
        expect(await lastSends([{ read: [], values: ["mona"] }, { read: ["mona"], values: ["mona", "zax"] }], [], changedMeanwhile)).toEqual(["zax"]);
        const { writes, sent, choose } = line();
        await choose(field, ["old", "mona"], ["old"]);
        await sent[0]!.answer(refused);
        expect(writes.chosen(field, { [field]: ["old"] })).toEqual(["old", "mona"]);
        writes.forgetOutcomes();
        expect(writes.chosen(field, { [field]: ["old"] })).toEqual(["old"]);
        await choose(field, ["old", "zax"], ["old"]);
        expect(valuesToSend(sent[1]!.choice, ["old"])).toEqual(["old", "zax"]);
      });
    });
  }
});

describe("a value changed elsewhere", () => {
  const LOCAL = { updated_at: "t1", title: "Old", body: "", type: "bug", priority: "low", labels: ["mark"], state: "open", status: "backlog" };
  const MIRRORED = { ...LOCAL, remote_id: "I1" };
  const FIELDS = ["title", "body", "type", "priority", "labels", "state"] as const;
  /** The fields changed elsewhere once a write of `change` over `shown` was answered with `answer`, as the page reads the issue then. */
  const changedAfter = (shown: typeof LOCAL, change: Record<string, unknown>, answer: Record<string, unknown>) => {
    const { writes } = line();
    writes.landed(shown, change, { ...shown, ...answer, updatedAt: "t2" });
    return writes.changedElsewhere(FIELDS, shown, { ...shown, ...answer, updated_at: "t2" });
  };

  test("is told in the answer to a write of another field, which carries only its own forward", () => {
    expect(changedAfter(MIRRORED, { type: "feature" }, { type: "feature", priority: "urgent" })).toEqual(["priority"]);
    expect(changedAfter(MIRRORED, { assignees: ["zax"] }, { assignees: ["zax"], title: "Ann's title", body: "Ann's" })).toEqual(["title", "body"]);
  });

  test("is not what the server changes with a write: a status with the state, and a local issue's triage mark with its type", () => {
    expect(changedAfter(LOCAL, { state: "close" }, { state: "closed", status: "done" })).toEqual([]);
    expect(changedAfter(LOCAL, { type: "feature" }, { type: "feature", labels: [] })).toEqual([]);
    expect(changedAfter(MIRRORED, { type: "feature" }, { type: "feature", labels: [] })).toEqual(["labels"]);
  });

  test("is told when the answer holds another value than the write set, but not for another spelling of it or a text left out", () => {
    expect(changedAfter(MIRRORED, { title: "Mine" }, { title: "Ann's title" })).toEqual(["title"]);
    expect(changedAfter(MIRRORED, { type: "Feature " }, { type: "feature" })).toEqual([]);
    const { writes } = line();
    writes.landed(MIRRORED, { title: "Mine" }, { ...MIRRORED, title: "", updatedAt: "t2" });
    expect(writes.changedElsewhere(["title"], MIRRORED, { ...MIRRORED, title: "Mine", updated_at: "t2" })).toEqual([]);
  });

  test("is not one of the page's own, also when the issue was read again while that was on its way, but is one made before it", () => {
    const { writes } = line();
    writes.landed(LOCAL, { type: "feature" }, { ...LOCAL, type: "feature", updatedAt: "t3" });
    const now = { ...LOCAL, type: "feature", updated_at: "t3" };
    expect(writes.changedElsewhere(["type"], { ...LOCAL, updated_at: "t2" }, now)).toEqual([]);
    expect(writes.changedElsewhere(["type"], { ...LOCAL, type: "docs", updated_at: "t0" }, now)).toEqual(["type"]);
    expect(writes.changedElsewhere(["type"], LOCAL, LOCAL)).toEqual([]);
  });
});

test("any other write waits for the choices before it, and holds those after it, also when it fails", async () => {
  const { writes, sent, choose, settle } = line();
  await choose("type", ["bug"], [], false);
  let fail: (error: Error) => void = () => {};
  let started = false;
  const close = writes.run(() => ((started = true), new Promise((_, reject) => (fail = reject)))).catch((error: Error) => error.message);
  await choose("labels", ["one"]);
  expect(started).toBe(false);
  await sent[0]!.answer();
  expect([started, sent.length]).toEqual([true, 1]);
  fail(new Error("no"));
  expect(await close).toBe("no");
  await settle();
  expect(sent.map(({ field }) => field)).toEqual(["type", "labels"]);
});

test("an updated_at is brought forward over each write of the page, and no other", () => {
  const { writes } = line();
  writes.landed({ updated_at: "t1" }, {}, { updatedAt: "t2" });
  writes.landed({ updated_at: "t2" }, {}, { updatedAt: "t2" });
  writes.landed({ updated_at: "t2" }, {}, { updatedAt: "t3" });
  expect(["t1", "t2", "t3", "elsewhere"].map((at) => writes.current(at))).toEqual(["t3", "t3", "t3", "elsewhere"]);
});

test("closing the page asks first only while something has not been sent", async () => {
  const { sent, choose } = line();
  await choose("type", ["bug"], [], false);
  expect(warnsOnLeave()).toBe(false);
  await choose("labels", ["one"]);
  expect(warnsOnLeave()).toBe(true);
  await sent[0]!.answer();
  expect(warnsOnLeave()).toBe(false);
});
