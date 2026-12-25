// The line an issue page's writes wait in: one at a time and in order, the waiting choices of a field as one, and each `updated_at` brought
// forward over the page's own writes alone.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChoiceFieldName, IssueWrites } from "../../../src/dashboard/web/api/issueWrites.ts";

setDefaultTimeout(30_000);

type Sent = { field: string; values: string[]; over: readonly string[]; answer: (error?: Error) => Promise<void> };

/** A line whose choices are answered by the test, with what was sent so far. */
function line() {
  const writes = new IssueWrites();
  const sent: Sent[] = [];
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const choose = (field: ChoiceFieldName, values: string[], saved: string[] = [], isList = true) => {
    writes.choose(field, {
      values,
      saved,
      isList,
      send: (choice) =>
        new Promise<void>((resolve, reject) => {
          sent.push({ field, values: choice.values, over: choice.over, answer: (error) => (error ? reject(error) : resolve(), settle()) });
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

  test("a waiting list keeps what a write of the page before it added, and takes that as what the field held", async () => {
    const { writes, sent, choose } = line();
    await choose("labels", ["one"]);
    await choose("labels", ["two"]);
    writes.landed("t1", { labels: [] }, { labels: ["one", "mark"], updatedAt: "t2" });
    await sent[0]!.answer();
    expect(sent[1]).toMatchObject({ values: ["mark", "two"], over: ["one", "mark"] });
  });

  test("a waiting choice is still over what it was made over when the record had moved on elsewhere", async () => {
    const { writes, sent, choose } = line();
    await choose("type", ["bug"], [], false);
    await choose("labels", ["one"]);
    writes.landed("t1", { labels: ["elsewhere"] }, { labels: ["elsewhere"], updatedAt: "t2" });
    await sent[0]!.answer();
    expect(sent[1]).toMatchObject({ values: ["one"], over: [] });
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
  writes.landed("t1", undefined, { updatedAt: "t2" });
  writes.landed("t2", undefined, { updatedAt: "t2" });
  writes.landed("t2", undefined, { updatedAt: "t3" });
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
