// The cap on each tool's answer (trustmybot/tmb#420): over the cap, an answer is cut at an item or
// line boundary with a note; at or under it, and on every error, it is unchanged.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ANSWER_CUT_FIELD, capAnswer, TOOL_ANSWER_CAP } from "../../../../src/engine/tools/answer-cap.ts";
import { ToolSession } from "../../../../src/engine/tools/server.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const item = (index: number) => ({ id: `item-${index}`, title: `Item number ${index} with some words in it` });

describe("capAnswer", () => {
  test("the cap is 20,000 characters", () => {
    expect(TOOL_ANSWER_CAP).toBe(20_000);
  });

  test("a long top-level array field is cut at an item boundary with its count noted", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const text = JSON.stringify({ total: 1_000, issues: items });
    const capped = capAnswer(text, ["status", "limit", "offset"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { total: number; issues: unknown[]; [ANSWER_CUT_FIELD]: string };
    expect(answer.total).toBe(1_000);
    expect(answer.issues).toEqual(items.slice(0, answer.issues.length));
    expect(answer.issues.length).toBeGreaterThan(0);
    const left = 1_000 - answer.issues.length;
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last ${left} of 1000 items of "issues"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain("offset");
    // As many items as fit are kept: one more would pass the cap.
    const oneMore = JSON.stringify({ ...answer, issues: items.slice(0, answer.issues.length + 1) });
    expect(oneMore.length).toBeGreaterThan(TOOL_ANSWER_CAP);
  });

  test("a nested array, the largest in the answer, is the one cut", () => {
    const small = [1, 2, 3];
    const nodes = Array.from({ length: 800 }, (_, index) => item(index));
    const text = JSON.stringify({ small, graph: { name: "map", nodes } });
    const capped = capAnswer(text, ["query", "k"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { small: number[]; graph: { name: string; nodes: unknown[] }; [ANSWER_CUT_FIELD]: string };
    expect(answer.small).toEqual(small);
    expect(answer.graph.name).toBe("map");
    expect(answer.graph.nodes).toEqual(nodes.slice(0, answer.graph.nodes.length));
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last ${800 - answer.graph.nodes.length} of 800 items of "graph.nodes"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain("lower k");
  });

  test("an issue's pull requests are cut before its own comments, though those are larger", () => {
    const comments = Array.from({ length: 300 }, (_, index) => item(index));
    const pullRequestComments = Array.from({ length: 150 }, (_, index) => item(index));
    const answer = JSON.parse(capAnswer(JSON.stringify({ comments, pullRequests: [item(1)], pullRequestComments }), ["id"])) as Record<string, unknown[]> & { [ANSWER_CUT_FIELD]: string };
    expect(answer.comments).toEqual(comments);
    expect(answer.pullRequests).toEqual([item(1)]);
    expect(answer.pullRequestComments).toEqual(pullRequestComments.slice(0, answer.pullRequestComments!.length));
    expect(answer.pullRequestComments!.length).toBeLessThan(150);
    expect(answer[ANSWER_CUT_FIELD]).toContain('of 150 items of "pullRequestComments"');
  });

  describe("a trace from a decision", () => {
    type Trace = { start: object; goal: { parents: { body: string }[] }[]; decisions: { id: string; text: string }[]; work: { tasks: unknown[] }; affected: Record<"openWork" | "merged" | "followUps" | "possible", unknown[]>; [ANSWER_CUT_FIELD]: string };
    const items = (count: number) => Array.from({ length: count }, (_, index) => item(index));
    const long = (line: string, rest: number) => `${line}\n${"more words ".repeat(rest)}`;
    const given = ({ possible = 0, decisions = 0, words = 50, body = "", tasks = 0, merged = 10 }): Omit<Trace, typeof ANSWER_CUT_FIELD> => ({
      start: { kind: "decision", id: "d1" },
      goal: [{ parents: [{ body }] }],
      decisions: Array.from({ length: decisions }, (_, index) => ({ id: `d${index}`, text: long(`Decision ${index}`, words) })),
      work: { tasks: items(tasks) },
      affected: { openWork: items(5), merged: items(merged), followUps: items(5), possible: items(possible) },
    });
    const cut = (answer: object) => {
      const text = capAnswer(JSON.stringify(answer), ["id"]);
      expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      return JSON.parse(text) as Trace;
    };
    const confirmed = ({ affected: { possible: _, ...lists } }: Pick<Trace, "affected">) => lists;

    test("loses possible connections first, and nothing else while that is enough", () => {
      const answer = given({ possible: 400, decisions: 5 });
      const { [ANSWER_CUT_FIELD]: note, ...kept } = cut(answer);
      expect(kept).toEqual({ ...answer, affected: { ...answer.affected, possible: answer.affected.possible.slice(0, kept.affected.possible.length) } });
      expect(kept.affected.possible.length).toBeGreaterThan(0);
      expect(note).toContain('of 400 items of "affected.possible"');
    });

    test("then the oldest other decisions are cut to their first line, with the word that issue_get has the rest", () => {
      const answer = given({ possible: 50, decisions: 40 });
      const kept = cut(answer);
      expect(confirmed(kept)).toEqual(confirmed(answer));
      expect(kept.affected.possible).toEqual([]);
      expect(kept.decisions.map(({ id }) => id)).toEqual(answer.decisions.map(({ id }) => id));
      expect(kept.decisions[0]).toEqual(answer.decisions[0]!);
      expect(kept.decisions[39]!.text).toBe("Decision 39 (cut: issue_get has the rest)");
      expect(kept[ANSWER_CUT_FIELD]).toMatch(/all but the first line of \d+ texts of decisions and notes\. issue_get/);
    });

    test("the decision asked about keeps its text, and a first line with no end is cut too", () => {
      const answer = given({ decisions: 3 });
      answer.decisions[1]!.text = long("The one asked about", 100);
      answer.decisions[2]!.text = "x".repeat(20_000);
      const kept = cut(answer);
      expect(kept.decisions[1]).toEqual(answer.decisions[1]!);
      expect(kept.decisions[2]!.text).toBe(`${"x".repeat(200)} (cut: issue_get has the rest)`);
    });

    test("then the parents' bodies, then the other lists, and every confirmed entry stays", () => {
      const bodies = given({ possible: 5, decisions: 10, body: long("The goal", 2_000) });
      const shortBody = cut(bodies);
      expect(confirmed(shortBody)).toEqual(confirmed(bodies));
      expect(shortBody.goal).toEqual([{ parents: [{ body: "The goal (cut: issue_get has the rest)" }] }]);
      expect(shortBody.decisions).toHaveLength(10);
      const lists = given({ possible: 5, decisions: 10, tasks: 400, merged: 150 });
      const fewer = cut(lists);
      expect(confirmed(fewer)).toEqual(confirmed(lists));
      expect(fewer.work.tasks.length).toBeLessThan(400);
      expect(fewer[ANSWER_CUT_FIELD]).not.toContain("Left out in all");
    });

    test("when confirmed entries alone pass the cap, the answer counts those left out", () => {
      const answer = given({ possible: 5, decisions: 10, tasks: 20, merged: 400 });
      const kept = cut(answer);
      expect(kept.affected).toMatchObject({ openWork: answer.affected.openWork, followUps: answer.affected.followUps, possible: [] });
      const left = 400 - kept.affected.merged.length;
      expect(kept.affected.merged).toEqual(answer.affected.merged.slice(0, 400 - left));
      expect(kept[ANSWER_CUT_FIELD]).toStartWith("Answer cut to fit 20,000 characters:");
      expect(kept[ANSWER_CUT_FIELD]).toEndWith(`Left out in all: ${left} of 410 entries confirmed as resting on the decision.`);
    });
  });

  test("a top-level array answer gets its note as a trailing line", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify(items));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const [json, note] = capped.split("\n");
    const kept = JSON.parse(json as string) as unknown[];
    expect(kept).toEqual(items.slice(0, kept.length));
    expect(note).toContain(`of 1000 items of the answer`);
    expect(note).toContain("Narrow the query");
  });

  test("a single huge string is cut at a line boundary and noted", () => {
    const lines = Array.from({ length: 2_000 }, (_, index) => `line ${index} of the diff`);
    const body = `${lines.join("\n")}\n`;
    const capped = capAnswer(JSON.stringify({ id: "x", body }));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { id: string; body: string; [ANSWER_CUT_FIELD]: string };
    expect(answer.id).toBe("x");
    expect(answer.body.endsWith("\n")).toBe(true);
    expect(body.startsWith(answer.body)).toBe(true);
    const keptLines = answer.body.split("\n").length - 1;
    expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "body"`);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`leaving out ${2_000 - keptLines} of 2000 lines`);
  });

  test("a string with no line break is cut at a character", () => {
    const capped = capAnswer(JSON.stringify({ blob: "a".repeat(50_000) }));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { blob: string; [ANSWER_CUT_FIELD]: string };
    expect(answer.blob.length).toBeGreaterThan(19_000);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "blob"`);
  });

  test("plain text is cut at a line boundary with the note as its last line", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `plain line ${index}`);
    const text = lines.join("\n");
    const capped = capAnswer(text);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const out = capped.split("\n");
    const note = out.pop() as string;
    expect(out).toEqual(lines.slice(0, out.length));
    expect(note).toContain(`left out the last ${3_000 - out.length} of 3000 lines`);
  });

  test("a cut page's paging fields name the next offset: the call's offset plus the items kept", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const text = JSON.stringify({ issues: items, total: 1_500, more: "500 more open issues are not shown; list again with offset 1000 for the next ones.", nextOffset: 1_000 });
    const capped = capAnswer(text, ["state", "limit", "offset"], TOOL_ANSWER_CAP, { offset: 0 });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { issues: unknown[]; total: number; more: string; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    const kept = answer.issues.length;
    expect(answer.nextOffset).toBe(kept);
    expect(answer.more).toBe(`${1_500 - kept} more open issues are not shown; list again with offset ${kept} for the next ones.`);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`Ask again with offset ${kept} to read the rest`);
  });

  test("a cut last page, which had no next offset, gets one, counted from the call's offset", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const text = JSON.stringify({ runs: items, total: 1_200 });
    const capped = capAnswer(text, ["limit", "offset"], TOOL_ANSWER_CAP, { offset: 200 });
    const answer = JSON.parse(capped) as { runs: unknown[]; nextOffset: number; more?: unknown; [ANSWER_CUT_FIELD]: string };
    const next = 200 + answer.runs.length;
    expect(answer.nextOffset).toBe(next);
    expect(answer.more).toBeUndefined();
    expect(answer[ANSWER_CUT_FIELD]).toContain(`Ask again with offset ${next} to read the rest`);
  });

  test("a page of a tool with both from and offset is cut as any other: counted from the call's offset, at the full cap, to its last row", () => {
    const rows = Array.from({ length: 1_000 }, (_, index) => item(index));
    const read: unknown[] = [];
    for (let offset: number | undefined = 300; offset !== undefined; ) {
      const text = JSON.stringify({ rows: rows.slice(offset), total: rows.length, offset });
      const capped = capAnswer(text, ["from", "to", "limit", "offset"], TOOL_ANSWER_CAP, { from: "cart", offset });
      expect(capped).toBe(capAnswer(text, ["to", "limit", "offset"], TOOL_ANSWER_CAP, { offset }));
      const page = JSON.parse(capped) as { rows: unknown[]; nextOffset?: number };
      read.push(...page.rows);
      expect(page.nextOffset ?? Infinity).toBeGreaterThan(offset);
      offset = page.nextOffset;
    }
    expect(read).toEqual(rows.slice(300));
  });

  test("a boolean more becomes true on a cut page", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify({ items, more: false }), ["offset"], TOOL_ANSWER_CAP, {});
    const answer = JSON.parse(capped) as { items: unknown[]; more: boolean; nextOffset: number };
    expect(answer.more).toBe(true);
    expect(answer.nextOffset).toBe(answer.items.length);
  });

  test("a number more becomes the count of the total left after a cut page", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify({ items, total: 1_300, more: 100, nextOffset: 1_200 }), ["offset"], TOOL_ANSWER_CAP, { offset: 200 });
    const answer = JSON.parse(capped) as { items: unknown[]; more: number; nextOffset: number };
    expect(answer.nextOffset).toBe(200 + answer.items.length);
    expect(answer.more).toBe(1_300 - answer.nextOffset);
  });

  test("a tool with no offset input keeps its answer's fields as the handler wrote them", () => {
    const items = Array.from({ length: 1_000 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify({ items, more: 3 }), ["query", "k"], TOOL_ANSWER_CAP, { k: 5 });
    const answer = JSON.parse(capped) as { items: unknown[]; more: number; nextOffset?: number };
    expect(answer.more).toBe(3);
    expect(answer.nextOffset).toBeUndefined();
  });

  test("a page whose first item alone passes the cap keeps that item, cuts its longest string and moves the next offset past it", () => {
    const huge = { id: "huge", title: "t".repeat(25_000), body: "short" };
    const items = [huge, item(2), item(3)];
    const text = JSON.stringify({ issues: items, total: 4, more: "2 more open issues are not shown; list again with offset 4 for the next ones.", nextOffset: 4 });
    const capped = capAnswer(text, ["limit", "offset"], TOOL_ANSWER_CAP, { offset: 1 });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { issues: { id: string; title: string; body: string }[]; total: number; more: string; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.issues.length).toBe(1);
    const [kept] = answer.issues;
    expect(kept?.id).toBe("huge");
    expect(kept?.body).toBe("short");
    expect(kept?.title.length).toBeGreaterThan(15_000);
    expect(huge.title.startsWith(kept?.title as string)).toBe(true);
    expect(answer.total).toBe(4);
    expect(answer.nextOffset).toBe(2);
    expect(answer.more).toBe("2 more open issues are not shown; list again with offset 2 for the next ones.");
    const note = answer[ANSWER_CUT_FIELD];
    expect(note).toContain(`left out the last 2 of 3 items of "issues"`);
    expect(note).toContain(`cut "issues[0].title" after ${kept?.title.length} of 25000 characters, leaving out ${25_000 - (kept?.title.length as number)} characters`);
    expect(note).toContain("Read the cut text by narrowing the query or by reading that item on its own; ask again with offset 2 to read the next items.");
    expect(note).not.toContain("to read the rest");
    // The cut is deterministic.
    expect(capAnswer(text, ["limit", "offset"], TOOL_ANSWER_CAP, { offset: 1 })).toBe(capped);
  });

  test("a one-item page whose item passes the cap is cut at a line boundary inside the item", () => {
    const lines = Array.from({ length: 3_000 }, (_, index) => `body line ${index}`);
    const body = `${lines.join("\n")}\n`;
    const text = JSON.stringify({ runs: [{ id: "r", body }], total: 8 });
    const capped = capAnswer(text, ["offset"], TOOL_ANSWER_CAP, { offset: 7 });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { runs: { id: string; body: string }[]; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.runs.length).toBe(1);
    expect(answer.runs[0]?.body.endsWith("\n")).toBe(true);
    expect(body.startsWith(answer.runs[0]?.body as string)).toBe(true);
    expect(answer.nextOffset).toBe(8);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "runs[0].body"`);
    expect(answer[ANSWER_CUT_FIELD]).not.toContain("items of");
  });

  test("a page whose first item passes the cap by its list keeps that item, shortens the list and moves the next offset past it", () => {
    const tags = Array.from({ length: 5_000 }, (_, index) => `tag-${index}`);
    const huge = { id: "huge", tags };
    const items = [huge, item(2), item(3)];
    const text = JSON.stringify({ issues: items, total: 6, more: "2 more open issues are not shown; list again with offset 6 for the next ones.", nextOffset: 6 });
    const capped = capAnswer(text, ["limit", "offset"], TOOL_ANSWER_CAP, { offset: 3 });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { issues: { id: string; tags: string[] }[]; total: number; more: string; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.issues).toHaveLength(1);
    const kept = answer.issues[0]!;
    expect(kept.id).toBe("huge");
    expect(kept.tags.length).toBeGreaterThan(0);
    expect(kept.tags).toEqual(tags.slice(0, kept.tags.length));
    expect(answer.nextOffset).toBe(4);
    expect(answer.total).toBe(6);
    expect(answer.more).toBe("2 more open issues are not shown; list again with offset 4 for the next ones.");
    const note = answer[ANSWER_CUT_FIELD];
    expect(note).toContain(`left out the last 2 of 3 items of "issues", and the last ${5_000 - kept.tags.length} of 5000 items of "issues[0].tags"`);
    expect(note).toContain("ask again with offset 4 to read the next items.");
  });

  test("a page whose first item passes the cap however it is cut answers an empty page that skips it", () => {
    const huge = Object.fromEntries(Array.from({ length: 3_000 }, (_, index) => [`field-${index}`, index]));
    const text = JSON.stringify({ issues: [huge, item(2), item(3)], total: 6, more: "2 more open issues are not shown; list again with offset 6 for the next ones.", nextOffset: 6 });
    const capped = capAnswer(text, ["limit", "offset"], TOOL_ANSWER_CAP, { offset: 3 });
    const answer = JSON.parse(capped) as { issues: unknown[]; more: string; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.issues).toEqual([]);
    expect(answer.nextOffset).toBe(4);
    expect(answer.more).toBe("2 more open issues are not shown; list again with offset 4 for the next ones.");
    const note = answer[ANSWER_CUT_FIELD];
    expect(note).toContain(`left out the last 3 of 3 items of "issues": the item at offset 3 alone passes the cap`);
    expect(note).toContain("Read that item by narrowing the query or by reading it with its own tool; ask again with offset 4 to read the next items.");
    expect(note).not.toContain("to read the rest");
  });

  test("a one-item page whose item has no string is kept with its list shortened", () => {
    const text = JSON.stringify({ runs: [{ id: 1, counts: Array.from({ length: 5_000 }, (_, index) => index) }], total: 1 });
    const capped = capAnswer(text, ["offset"], TOOL_ANSWER_CAP, { offset: 0 });
    const answer = JSON.parse(capped) as { runs: { id: number; counts: number[] }[]; nextOffset: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.runs[0]?.id).toBe(1);
    expect(answer.runs[0]?.counts.length).toBeGreaterThan(0);
    expect(answer.nextOffset).toBe(1);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`of 5000 items of "runs[0].counts"`);
  });

  test("an over-long first item is never cut inside a surrogate pair", () => {
    const title = "😀".repeat(15_000);
    const capped = capAnswer(JSON.stringify({ issues: [{ title }, item(1)], total: 2 }), ["offset"], TOOL_ANSWER_CAP, { offset: 0 });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { issues: { title: string }[]; nextOffset: number };
    expect(answer.nextOffset).toBe(1);
    const kept = answer.issues[0]?.title as string;
    expect(kept.length % 2).toBe(0);
    expect(title.startsWith(kept)).toBe(true);
  });

  test.each([
    ["a long string", { id: "one", body: "words of a rule\n".repeat(2_000) }],
    ["a long list", { id: "one", anchors: Array.from({ length: 2_000 }, (_, index) => item(index)) }],
  ])("an answer that is not a page, from a tool that takes an offset, gets no paging advice: %s", (_, row) => {
    const capped = capAnswer(JSON.stringify({ rows: [row] }), ["name", "limit", "offset"], TOOL_ANSWER_CAP, { name: "one" });
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { rows: { id: string }[]; nextOffset?: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.rows[0]?.id).toBe("one");
    expect(answer.nextOffset).toBeUndefined();
    expect(answer[ANSWER_CUT_FIELD]).not.toMatch(/offset|limit/);
  });

  test("a list that is not paged, with one over-long first item, is cut as before: no item kept and no field cut", () => {
    const text = JSON.stringify({ nodes: [{ name: "n".repeat(25_000) }, item(1)] });
    const capped = capAnswer(text, ["query", "k"], TOOL_ANSWER_CAP, { k: 5 });
    const answer = JSON.parse(capped) as { nodes: unknown[]; nextOffset?: number; [ANSWER_CUT_FIELD]: string };
    expect(answer.nodes).toEqual([]);
    expect(answer.nextOffset).toBeUndefined();
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last 2 of 2 items of "nodes"`);
    expect(answer[ANSWER_CUT_FIELD]).not.toContain("cut \"nodes[0]");
  });

  describe("an answer whose only item passes the cap", () => {
    type Card = { symbol: { qualifiedName: string }; importers: unknown[]; callers: unknown[]; callees: unknown[]; tests: string[] };
    type CardAnswer = { cards: Card[]; more: number; notes?: string[]; [ANSWER_CUT_FIELD]: string };
    const row = (index: number) => ({ qualifiedName: `src/module-${index}.ts#run`, kind: "function", path: `src/module-${index}.ts`, lines: [index], moreLines: 0 });
    const rows = (count: number) => Array.from({ length: count }, (_, index) => row(index));
    const card: Card = {
      symbol: { qualifiedName: "src/engine/index.ts" },
      importers: rows(200),
      callers: rows(150),
      callees: rows(3),
      tests: Array.from({ length: 300 }, (_, index) => `tests/unit/engine/module-${index}.test.ts`),
    };

    test("keeps the item with its longest lists shortened, each counted in the note", () => {
      const capped = capAnswer(JSON.stringify({ cards: [card], more: 0 }), ["name", "path"]);
      expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      const answer = JSON.parse(capped) as CardAnswer;
      expect(answer.cards).toHaveLength(1);
      const kept = answer.cards[0] as Card;
      expect(kept.symbol).toEqual(card.symbol);
      expect(kept.callees).toEqual(card.callees);
      for (const list of ["importers", "callers", "tests"] as const) {
        expect(kept[list].length).toBeGreaterThan(0);
        expect(kept[list]).toEqual(card[list].slice(0, kept[list].length));
        expect(answer[ANSWER_CUT_FIELD]).toContain(`the last ${card[list].length - kept[list].length} of ${card[list].length} items of "cards[0].${list}"`);
      }
      expect(answer[ANSWER_CUT_FIELD]).toContain(`ask about one entry of "cards[0].importers" on its own`);
      expect(answer[ANSWER_CUT_FIELD]).not.toContain("callees");
    });

    test("says to ask about one entry, not to lower k, which cannot shorten the one item", () => {
      const answer = JSON.parse(capAnswer(JSON.stringify({ cards: [card] }), ["query", "k"])) as CardAnswer;
      expect(answer.cards).toHaveLength(1);
      expect(answer[ANSWER_CUT_FIELD]).toContain("ask about one entry of");
      expect(answer[ANSWER_CUT_FIELD]).not.toContain("lower k");
    });

    test("keeps the first of several items when it alone passes the cap, and counts the others left out", () => {
      const answer = JSON.parse(capAnswer(JSON.stringify({ cards: [card, card, card] }), ["name"])) as CardAnswer;
      expect(answer.cards).toHaveLength(1);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last 2 of 3 items of "cards", and the last `);
    });

    test("cuts the list inside a list of one item, at any depth", () => {
      const answer = JSON.parse(capAnswer(JSON.stringify({ areas: [{ files: [{ path: "a.ts", symbols: rows(400) }] }] }), ["name"])) as { areas: { files: { path: string; symbols: unknown[] }[] }[]; [ANSWER_CUT_FIELD]: string };
      const file = answer.areas[0]?.files[0];
      expect(file?.path).toBe("a.ts");
      expect(file?.symbols.length).toBeGreaterThan(0);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`of 400 items of "areas[0].files[0].symbols"`);
    });

    test("keeps the item when another list beside it passes the cap too", () => {
      const notes = Array.from({ length: 700 }, (_, index) => `note number ${index} beside the cards`);
      const capped = capAnswer(JSON.stringify({ cards: [card], more: 0, notes }), ["name"]);
      expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      const answer = JSON.parse(capped) as CardAnswer;
      expect(answer.cards[0]?.symbol).toEqual(card.symbol);
    });

    test("with no list inside it, keeps the item and cuts its longest string", () => {
      const answer = JSON.parse(capAnswer(JSON.stringify({ comments: [{ id: "c", body: "b".repeat(25_000) }] }), ["id"])) as { comments: { id: string; body: string }[]; [ANSWER_CUT_FIELD]: string };
      expect(answer.comments[0]?.id).toBe("c");
      expect(answer.comments[0]?.body.length).toBeGreaterThan(19_000);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "comments[0].body"`);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`read "comments[0].body" on its own`);
    });
  });

  test("feature_brief's per-task lists are cut before its reviews, though those are longer", () => {
    const brief = {
      groups: Array.from({ length: 120 }, (_, index) => item(index)),
      review: { value: "deep", tasks: Array.from({ length: 110 }, (_, index) => item(index)) },
      reviews: Array.from({ length: 3 }, (_, index) => ({ id: index, findings: [{ text: "f".repeat(4_000) }] })),
      reviewLine: "feature=fix/x",
    };
    const answer = JSON.parse(capAnswer(JSON.stringify(brief), ["feature"])) as typeof brief & { [ANSWER_CUT_FIELD]: string };
    expect(answer.reviews).toEqual(brief.reviews);
    expect(answer.reviewLine).toBe(brief.reviewLine);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`of 120 items of "groups"`);
    expect(answer[ANSWER_CUT_FIELD]).not.toContain("reviews");
  });

  test("a capped brief sheds optional impact before any task groups or review picks", () => {
    const brief = {
      checklist: ["Review the changed files"],
      reviewRange: "a..b",
      reviewLine: "feature=fix/x",
      groups: [{ task: "one", impactEvidence: { gaps: ["x".repeat(650)] } }, { task: "two" }],
      review: { tasks: [{ task: "one", value: "deep" }] },
      checks: [{ command: "bun test", atTip: true }],
    };
    const full = JSON.stringify(brief);
    expect(capAnswer(full, ["feature"], full.length)).toBe(full);

    const cap = 500;
    const capped = capAnswer(full, ["feature"], cap);
    expect(capped.length).toBeLessThanOrEqual(cap);
    const { [ANSWER_CUT_FIELD]: notice, ...answer } = JSON.parse(capped);
    expect(answer).toEqual({ ...brief, groups: [{ task: "one" }, { task: "two" }] });
    expect(notice).toContain("Left out optional impact evidence for 1 task.");
  });

  test("a brief whose tasks are left out says how to read one, with tools that take a task's id", () => {
    const brief = { checklist: ["a", "b"], reviewRange: "a..b", groups: Array.from({ length: 900 }, (_, index) => item(index)), review: { tasks: [] } };
    const capped = capAnswer(JSON.stringify(brief), ["feature", "from"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as typeof brief & { [ANSWER_CUT_FIELD]: string };
    expect(answer.checklist).toEqual(brief.checklist);
    expect(answer[ANSWER_CUT_FIELD]).toEndWith("task_list gives the id of each task left out, and task_brief and task_history read one by its id.");
    expect(answer[ANSWER_CUT_FIELD]).not.toContain("Narrow the query");
  });

  test("a brief whose tasks are left out names only the tools the agent has", () => {
    const brief = JSON.stringify({ checklist: ["a"], reviewRange: "a..b", groups: Array.from({ length: 900 }, (_, index) => item(index)), review: { tasks: [] } });
    const advice = (...tools: string[]) => (JSON.parse(capAnswer(brief, ["feature", "from"], TOOL_ANSWER_CAP, {}, (tool) => tools.includes(tool))) as { [ANSWER_CUT_FIELD]: string })[ANSWER_CUT_FIELD];
    expect(advice("task_history")).toEndWith('of 900 items of "groups". task_history reads a task left out by its id.');
    expect(advice("task_brief", "task_history")).toEndWith('of 900 items of "groups". task_brief and task_history read a task left out by its id.');
    expect(advice("task_list", "task_history")).toEndWith("task_list gives the id of each task left out, and task_history reads one by its id.");
    expect(advice("feature_brief")).toEndWith('of 900 items of "groups".');
  });

  test("another tool's top-level groups list is not taken for feature_brief's: its one long group is shortened", () => {
    const symbols = Array.from({ length: 700 }, (_, index) => item(index));
    const answer = JSON.parse(capAnswer(JSON.stringify({ groups: [{ name: "run", symbols }] }), ["name"])) as { groups: { name: string; symbols: unknown[] }[] };
    expect(answer.groups[0]?.name).toBe("run");
    expect(answer.groups[0]?.symbols.length).toBeGreaterThan(0);
  });

  test("when emptying the largest array is not enough, the next largest is cut too and the note names both", () => {
    const groups = Array.from({ length: 900 }, (_, index) => item(index));
    const tasks = Array.from({ length: 600 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify({ tip: "abc", groups, review: { tasks } }), ["feature"]);
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { tip: string; groups: unknown[]; review: { tasks: unknown[] }; [ANSWER_CUT_FIELD]: string };
    expect(answer.tip).toBe("abc");
    expect(answer.groups).toEqual([]);
    expect(answer.review.tasks).toEqual(tasks.slice(0, answer.review.tasks.length));
    expect(answer.review.tasks.length).toBeGreaterThan(0);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last 900 of 900 items of "groups", and the last ${600 - answer.review.tasks.length} of 600 items of "review.tasks". Narrow the query`);
  });

  test("a long string with long arrays beside it is cut after the arrays, and the note names each", () => {
    const list = Array.from({ length: 600 }, (_, index) => item(index));
    const capped = capAnswer(JSON.stringify({ body: "b".repeat(30_000), list }));
    expect(capped.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
    const answer = JSON.parse(capped) as { body: string; list: unknown[]; [ANSWER_CUT_FIELD]: string };
    expect(answer.list).toEqual([]);
    expect(answer[ANSWER_CUT_FIELD]).toContain(`left out the last 600 of 600 items of "list", and cut "body" after ${answer.body.length} of 30000 characters`);
  });

  test("a long string that cannot fit by cutting arrays keeps the small ones", () => {
    const capped = capAnswer(JSON.stringify({ body: "b".repeat(30_000), labels: ["a", "b"] }));
    const answer = JSON.parse(capped) as { labels: string[] };
    expect(answer.labels).toEqual(["a", "b"]);
  });

  test("an answer at or under the cap is unchanged", () => {
    const small = JSON.stringify({ issues: [item(1)] });
    expect(capAnswer(small)).toBe(small);
    const exact = "x".repeat(TOOL_ANSWER_CAP);
    expect(capAnswer(exact)).toBe(exact);
  });
});

describe("the tool server's answers", () => {
  test("an answer over the cap reaches the agent cut, with its note; a small one is unchanged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const opened = openCopiedProjectStore(dir);
    if (!opened.ok) throw new Error(opened.error.message);
    opened.store.close();
    const session = new ToolSession(dir, "test-host");
    try {
      const body = Array.from({ length: 3_000 }, (_, index) => `body line ${index}`).join("\n");
      const created = await session.call("issue_create", { title: "long", body });
      expect(created.isError).toBeFalsy();
      const createdText = (created.content[0] as { text: string }).text;
      expect(createdText.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
      const answer = JSON.parse(createdText) as { title: string; body: string; [ANSWER_CUT_FIELD]: string };
      expect(answer.title).toBe("long");
      expect(body.startsWith(answer.body)).toBe(true);
      expect(answer[ANSWER_CUT_FIELD]).toContain(`cut "body"`);

      const small = await session.call("issue_create", { title: "short", body: "one line" });
      const smallText = (small.content[0] as { text: string }).text;
      expect(smallText).not.toContain(ANSWER_CUT_FIELD);
      expect(JSON.parse(smallText)).toMatchObject({ title: "short", body: "one line" });
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("paging issue_list by nextOffset reaches every issue when the cap cuts its pages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const opened = openCopiedProjectStore(dir);
    if (!opened.ok) throw new Error(opened.error.message);
    opened.store.close();
    const session = new ToolSession(dir, "test-host");
    try {
      const created = new Set<string>();
      for (let index = 0; index < 100; index++) {
        const result = await session.call("issue_create", { title: `Issue ${index} ${"w".repeat(600)}` });
        created.add((JSON.parse((result.content[0] as { text: string }).text) as { id: string }).id);
      }
      type Page = { issues: { id: string }[]; total: number; more?: string; nextOffset?: number; [ANSWER_CUT_FIELD]?: string };
      const page = async (offset: number): Promise<Page> => {
        const result = await session.call("issue_list", { limit: 50, offset });
        const text = (result.content[0] as { text: string }).text;
        expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
        return JSON.parse(text) as Page;
      };

      for (const offset of [0, 50]) {
        const cut = await page(offset);
        const next = offset + cut.issues.length;
        expect(cut.issues.length).toBeLessThan(50);
        expect(cut.nextOffset).toBe(next);
        // The last page had no more line; only the first page's is corrected.
        if (offset === 0) expect(cut.more).toBe(`${100 - next} more open issues are not shown; list again with offset ${next} for the next ones.`);
        else expect(cut.more).toBeUndefined();
        expect(cut[ANSWER_CUT_FIELD]).toContain(`Ask again with offset ${next} to read the rest`);
      }

      const seen: string[] = [];
      let offset: number | undefined = 0;
      while (offset !== undefined) {
        const current: Page = await page(offset);
        seen.push(...current.issues.map((issue) => issue.id));
        offset = current.nextOffset;
      }
      expect(seen.length).toBe(100);
      expect(new Set(seen)).toEqual(created);
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("paging issue_list by nextOffset moves past an issue whose title alone passes the cap", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const opened = openCopiedProjectStore(dir);
    if (!opened.ok) throw new Error(opened.error.message);
    opened.store.close();
    const session = new ToolSession(dir, "test-host");
    try {
      const created = new Set<string>();
      for (const title of ["first", "t".repeat(25_000), "third"]) {
        const result = await session.call("issue_create", { title });
        expect(result.isError).toBeFalsy();
        created.add((JSON.parse((result.content[0] as { text: string }).text) as { id: string }).id);
      }
      const seen: string[] = [];
      let offset: number | undefined = 0;
      for (let calls = 0; offset !== undefined; calls++) {
        expect(calls).toBeLessThan(10);
        const result = await session.call("issue_list", { limit: 50, offset });
        const text = (result.content[0] as { text: string }).text;
        expect(text.length).toBeLessThanOrEqual(TOOL_ANSWER_CAP);
        const page = JSON.parse(text) as { issues: { id: string }[]; nextOffset?: number };
        expect(page.issues.length).toBeGreaterThan(0);
        seen.push(...page.issues.map((issue) => issue.id));
        offset = page.nextOffset;
      }
      expect(new Set(seen)).toEqual(created);
      expect(seen.length).toBe(3);
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an error answer over the cap is never cut", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmb-answer-cap-"));
    const session = new ToolSession(dir, "test-host");
    try {
      const role = "not a role ".repeat(3_000);
      const badRole = await session.call("issue_list", { role });
      expect(badRole.isError).toBe(true);
      const badRoleText = (badRole.content[0] as { text: string }).text;
      expect(badRoleText.endsWith(`got ${JSON.stringify(role)}`)).toBe(true);
      expect(badRoleText.length).toBeGreaterThan(TOOL_ANSWER_CAP);
      expect(badRoleText).not.toContain(ANSWER_CUT_FIELD);
    } finally {
      session.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
