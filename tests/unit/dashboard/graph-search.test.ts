// The Code Graph's search box while an answer is on its way: it says so, and never shows one search's
// results as the answer to another.
import { beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import { NODE_LABELS } from "@trustmybot/code-graph";
import type { GraphSearchReport } from "./graph-search-render.ts";

setDefaultTimeout(30_000);

const { groupsOf } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "GraphSearch.tsx"));

let report: GraphSearchReport;

beforeAll(async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "graph-search-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (exit !== 0) throw new Error(`graph-search-render.ts exited ${exit}: ${err}`);
  report = JSON.parse(out) as GraphSearchReport;
});

const SEARCHING = { isOpen: true, statuses: ["Searching…"], alerts: [] };
const ONLY_SEARCHING = { ...SEARCHING, groups: [], options: [], dimmed: false };

describe("while the answer is not there yet", () => {
  test("the first search says Searching…", () => {
    expect(report.first).toMatchObject(ONLY_SEARCHING);
    expect(report.answered).toMatchObject({ statuses: [], groups: ["Code"], dimmed: false });
  });

  test("the earlier results of the same area stay below it, dimmed and named by their own words", () => {
    expect(report.nextWords).toMatchObject({ ...SEARCHING, groups: ["Code"], options: report.answered.options, dimmed: true });
    expect(report.nextWords.text).toContain("Below are the results for “sy”.");
  });

  test("an earlier search's note and outside entries go", () => {
    expect(report.outsideAnswered).toMatchObject({ statuses: ["No concept or area in the area shop matches."], groups: ["Outside shop"] });
    expect(report.afterOutside).toMatchObject(ONLY_SEARCHING);
  });

  test("an earlier search's Nothing matches sentence goes", () => {
    expect(report.nothing.statuses).toEqual(["Nothing matches “sync it”. The search looks in concepts, areas and code."]);
    expect(report.afterNothing).toMatchObject(ONLY_SEARCHING);
  });

  test("the results of another area, of the whole project and of another repo go", () => {
    expect(report.otherArea).toMatchObject(ONLY_SEARCHING);
    expect(report.wholeProject).toMatchObject(ONLY_SEARCHING);
    expect(report.otherRepo).toMatchObject(ONLY_SEARCHING);
  });

  test("the area an empty box lists says Searching… too", () => {
    expect(report.areaLoading).toMatchObject(ONLY_SEARCHING);
  });
});

describe("a search that failed", () => {
  test("says so instead of Searching…, and the next one searches again", () => {
    expect(report.failed).toMatchObject({ isOpen: true, statuses: [], alerts: ["The search failed: the graph is locked"], options: [] });
    expect(report.afterFailure).toMatchObject(ONLY_SEARCHING);
    expect(report.areaFailed).toMatchObject({ statuses: [], alerts: ["The search failed: the graph is locked"] });
  });
});

describe("an entry that stays from an earlier search", () => {
  test("opens with Enter, and the next search starts with no results", () => {
    expect(report.openedEarlier).toMatchObject({ hash: "#/code?file=src%2Fa.ts&fn=sync", isOpen: false });
    expect(report.afterOpening).toMatchObject(ONLY_SEARCHING);
  });

  test("stays chosen when the answer holds it at another place, and Enter opens nothing when it does not", () => {
    expect(report.movedWhileSearching.chosen).toEqual(["Functionsyncsrc/a.ts:1"]);
    expect(report.keptAfterAnswer).toMatchObject({ chosen: ["Functionsyncsrc/a.ts:1"], dimmed: false });
    expect(report.keptAfterAnswer.options[0]).toBe("Functionasyncsrc/a.ts:3");
    expect(report.enterAfterEntryLeft).toMatchObject({ hash: "#/code", chosen: [], isOpen: true });
  });
});

describe("a chosen entry", () => {
  const NONE_CHOSEN = { chosen: [], isOpen: true };

  test("is forgotten in another repo whose entry has the same id, and Enter opens nothing", () => {
    expect(report.chosenInRepo.chosen).toEqual(["Functionzzsrc/a.ts:5"]);
    expect(report.enterInOtherRepo).toMatchObject({ ...NONE_CHOSEN, options: ["Functionothersrc/a.ts:5"], hash: "#/code" });
    expect(report.backInRepo).toMatchObject({ ...NONE_CHOSEN, options: report.chosenInRepo.options });
  });

  test("is forgotten when the address changes the area, there and back", () => {
    expect(report.chosenInProject.chosen).toEqual(["Functionzzsrc/a.ts:5"]);
    expect(report.enterInArea).toMatchObject({ ...NONE_CHOSEN, options: report.chosenInProject.options, hash: "#/code?area=shop" });
    expect(report.backInProject).toMatchObject({ ...NONE_CHOSEN, options: report.chosenInProject.options });
  });

  test("is forgotten when the area's label is removed", () => {
    expect(report.chosenInArea.chosen).toEqual(["Functionzzsrc/a.ts:5"]);
    expect(report.enterAfterLabel).toMatchObject({ ...NONE_CHOSEN, options: report.chosenInArea.options, hash: "#/code" });
  });
});

describe("closing the search", () => {
  test("by Escape forgets the earlier results and the chosen entry", () => {
    expect(report.afterEscape).toMatchObject(ONLY_SEARCHING);
    expect(report.sameWordsAfterEscape).toMatchObject({ options: ["Functionzzsrc/a.ts:5"], chosen: [] });
  });

  test("by its button forgets the earlier results", () => {
    expect(report.afterCloseButton).toMatchObject(ONLY_SEARCHING);
  });

  test("forgets them when its box was cleared first", () => {
    expect(report.afterClearingAndEscape).toMatchObject(ONLY_SEARCHING);
  });
});

describe("the Code group", () => {
  const none = { first: [], mayHaveMore: false };
  const kindWords = (kinds: string[]) => {
    const hits = kinds.map((kind, id) => ({ id, name: "x", qualifiedName: "x", kind, path: "src/a.ts", line: 1 }));
    const [group] = groupsOf({ concepts: none, areas: none, hits }, "x") as { label: string; entries: { kind: string }[] }[];
    return { label: group!.label, words: group!.entries.map((entry) => entry.kind) };
  };

  test("says each kind the engine has in a word", () => {
    const { file: _file, ...symbolKinds } = NODE_LABELS;
    expect(kindWords(Object.values(symbolKinds))).toEqual({
      label: "Code",
      words: ["Type", "Function", "Method", "Field", "Constant", "Data source", "Setting", "CSS selector"],
    });
  });

  test("keeps the engine's own word for a kind it does not know", () => {
    expect(kindWords(["macro", "constructor"]).words).toEqual(["macro", "constructor"]);
  });
});
