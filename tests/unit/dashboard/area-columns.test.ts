// The columns inside an area: what each holds and in which order, that every concept is reached by opening
// boxes alone, what a filter leaves, and where the columns, the area's card and its neighbours stand.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { areaLayout, BOX_GAP, BOX_H, GROUP_HEAD_H, LIST_MAX_H, neighbourLink, SEARCH_REM, searchHeight, stepsHeight } from "../../../src/dashboard/web/views/code/areaLayout.ts";
import type { OpenBox } from "../../../src/dashboard/web/views/code/address.ts";
import { CGAP, CHEAD, groupHeight } from "../../../src/dashboard/web/views/code/graphStyle.ts";
import { holdersOf } from "../../../src/dashboard/web/views/code/holders.ts";
import { type AreaColumn, commonFolder, FIRST_CHOICE, type InsideBox, insideColumns, type InsideRead, listed } from "../../../src/dashboard/web/views/code/inside.ts";
import type { AreaResult, ConceptKind, ConceptResult, GraphRead } from "../../../src/dashboard/answers/index.ts";

setDefaultTimeout(30_000);

type Held = Record<string, string[]>;
type Concepts = Record<string, { kind?: ConceptKind; body?: string; files: string[] }>;

/** The read of an area that holds these files, some of them in smaller areas, and these concepts with a step in them. */
function areaOf(name: string, paths: string[], concepts: Concepts, smaller: Held = {}): GraphRead<AreaResult> {
  return {
    commit: "c", baseBranch: "main", name, purpose: "", parent: null, status: "ok", statusReason: null, usedBy: [], uses: [],
    concepts: Object.entries(concepts).map(([concept, { kind = "flow", body = "", files }]) => ({ name: concept, kind, body, status: "verified", files: files.map((path) => paths.indexOf(path)) })),
    areas: Object.keys(smaller).map((area) => ({ name: area, purpose: `What ${area} does` })),
    files: paths.map((path) => ({ path, areas: Object.keys(smaller).filter((area) => smaller[area]!.includes(path)) })),
  };
}

const openArea = (name: string): OpenBox => ({ kind: "area", name });
const openConcept = (name: string): OpenBox => ({ kind: "concept", name });
const answer = (data: unknown): InsideRead => ({ data: data as AreaResult | ConceptResult, error: null });
function lastArea(area: AreaResult, open: OpenBox[] = [], reads: InsideRead[] = []): AreaColumn {
  const last = insideColumns(area, open, reads).at(-1)!;
  if (last.state !== "area") throw new Error(last.state);
  return last;
}
const names = (boxes: readonly InsideBox[]) => boxes.map(({ name }) => name);

describe("the columns inside an area", () => {
  test("hold its smaller areas, then the concepts in none of them, flows before rules, each by name", () => {
    const area = areaOf("all", ["a/in.ts", "b.ts"], { Zoom: { files: ["b.ts"] }, Law: { kind: "rule", files: ["b.ts"] }, Bend: { files: ["b.ts"] }, Inner: { files: ["a/in.ts"] }, Both: { files: ["a/in.ts", "b.ts"] }, Lost: { kind: "rule", files: [] } }, { small: ["a/in.ts"], empty: [] });
    const { title, boxes } = lastArea(area);
    expect(title).toBe("Inside all");
    expect(boxes.map((box) => [box.name, box.kind === "area" ? box.concepts : box.concept])).toEqual([["empty", 0], ["small", 2], ["Bend", "flow"], ["Zoom", "flow"], ["Law", "rule"], ["Lost", "rule"]]);
  });

  test("open a smaller area to its concepts, and a concept to its steps, or a rule to its places", () => {
    const area = areaOf("all", ["a.ts", "b.ts"], { Inner: { kind: "rule", files: ["a.ts"] }, Own: { files: ["b.ts"] } }, { small: ["a.ts"] });
    const small = areaOf("small", ["a.ts"], { Inner: { kind: "rule", files: ["a.ts"] } });
    const titles = (open: OpenBox[], reads: InsideRead[]) => insideColumns(area, open, reads).map(({ title, state }) => `${title}: ${state}`);
    expect(titles([openConcept("Own")], [answer({})])).toEqual(["Inside all: area", "Steps of Own: concept"]);
    expect(titles([openArea("small"), openConcept("Inner")], [answer(small), answer({})])).toEqual(["Inside all: area", "Inside small: area", "Places of Inner: concept"]);
  });

  test("wait, fail or say it is gone in the open box's own column, under the name it will have", () => {
    const area = areaOf("all", ["a.ts"], { Own: { files: ["a.ts"] } });
    const lastOf = (error: Error | null) => insideColumns(area, [openConcept("Own")], [{ data: undefined, error }]).at(-1);
    expect(lastOf(null)).toMatchObject({ state: "loading", title: "Steps of Own", open: [openConcept("Own")] });
    expect(lastOf(new Error("no graph"))).toMatchObject({ state: "failed", message: "no graph" });
    expect(insideColumns(area, [openArea("Own"), openConcept("x")], [answer({}), answer({})]).map(({ state }) => state)).toEqual(["area", "gone"]);
  });

  test("lead to every concept by opening boxes, over areas with random concepts and overlapping smaller areas", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 60; round++) {
      const paths = Array.from({ length: 1 + random(12) }, (_, i) => `${i}.ts`);
      const some = () => paths.filter(() => random(3) === 0);
      const concepts: Concepts = Object.fromEntries(Array.from({ length: random(40) }, (_, i) => [`concept ${i}`, { files: some() }]));
      const smaller = Object.fromEntries(Array.from({ length: random(4) }, (_, i) => [`small ${i}`, some()]));
      const area = areaOf("all", paths, concepts, smaller);
      const reached = new Set<string>();
      const visit = (open: OpenBox[], reads: InsideRead[]) => {
        const column = lastArea(area, open, reads);
        for (let choice = FIRST_CHOICE; ; ) {
          const { rows, left, next } = listed(column, choice);
          if (left > 0) {
            choice = { ...choice, shown: choice.shown + next };
            continue;
          }
          expect(new Set(names(rows)).size).toBe(column.boxes.length);
          for (const { kind, name } of rows) {
            if (kind === "concept") reached.add(name);
            else {
              const held = smaller[name]!;
              const inside = Object.fromEntries(Object.entries(concepts).flatMap(([concept, { files }]) => (files.some((file) => held.includes(file)) ? [[concept, { files: files.filter((file) => held.includes(file)) }]] : [])));
              visit([openArea(name)], [answer(areaOf(name, held, inside))]);
            }
          }
          return;
        }
      };
      visit([], []);
      expect([...reached].sort()).toEqual(Object.keys(concepts).sort());
    }
  });

  test("the deepest folder of files that share none, or of none at all, is the top one", () => {
    expect([commonFolder(["a/b/c.ts", "a/b/d/e.ts"]), commonFolder(["a/x.ts", "b/x.ts"]), commonFolder(["x.ts", "a/x.ts"]), commonFolder([])]).toEqual(["a/b", "", "", ""]);
  });
});

describe("the boxes a column lists", () => {
  const many = (n: number, smaller: Held = {}) => areaOf("many", ["a.ts", "b.ts"], Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${`${i}`.padStart(2, "0")}`, { body: i === 30 ? "Hides the dock.\n\nAlso asked as: toolbar" : "", files: ["b.ts"] }])), smaller);
  const column = (n: number, open: string | null = null, smaller: Held = {}) => {
    const { boxes, ...rest } = lastArea(many(n, smaller));
    return { ...rest, boxes, openKey: open };
  };

  test("are the first eight concepts, then 25 more at a time, the smaller areas counted apart", () => {
    const first = listed(column(44, null, { s1: ["a.ts"], s2: [] }), FIRST_CHOICE);
    expect(names(first.rows)).toEqual(["s1", "s2", "c00", "c01", "c02", "c03", "c04", "c05", "c06", "c07"]);
    expect(first).toMatchObject({ left: 36, next: 25, hasFilter: true });
    expect(listed(column(44), { typed: "", shown: 33 })).toMatchObject({ left: 11, next: 11 });
    expect(listed(column(8, null, { s1: ["a.ts"] }), FIRST_CHOICE)).toMatchObject({ left: 0, hasFilter: false });
    expect(listed(column(9), FIRST_CHOICE)).toMatchObject({ left: 1, hasFilter: true });
  });

  test("stand in a group for each kind, flows first, with whole counts, a kind only once one of it is listed", () => {
    const mixed = (flows: number, rules: number) => lastArea(areaOf("mixed", ["a.ts"], Object.fromEntries([...Array.from({ length: flows }, (_, i) => [`flow ${i}`, { files: ["a.ts"] }]), ...Array.from({ length: rules }, (_, i) => [`rule ${i}`, { kind: "rule", files: ["a.ts"] }])])));
    const groupsOf = (area: AreaColumn, typed = "") => {
      return listed(area, { typed, shown: 8 }).groups.map(({ kind, boxes, matches, count }) => [kind, boxes.length, matches, count]);
    };
    expect(groupsOf(mixed(6, 5))).toEqual([["flow", 6, 6, 6], ["rule", 2, 5, 5]]);
    expect(groupsOf(mixed(9, 2))).toEqual([["flow", 8, 9, 9]]);
    expect(groupsOf(mixed(9, 2), "rule")).toEqual([["rule", 2, 2, 2]]);
    expect(groupsOf({ ...mixed(9, 2), openKey: "concept:rule 1" })).toEqual([["flow", 9, 9, 9], ["rule", 2, 2, 2]]);
    expect(groupsOf(mixed(0, 3))).toEqual([["rule", 3, 3, 3]]);
  });

  test("hold the open one in its own place, with all before it, and whatever is typed", () => {
    const reached = listed(column(44, "concept:c40"), FIRST_CHOICE);
    expect(names(reached.rows).slice(38)).toEqual(["c38", "c39", "c40"]);
    expect(reached).toMatchObject({ shown: 41, left: 3, next: 3 });
    expect(names(listed(column(44, "concept:c40"), { typed: "dock", shown: 8 }).rows)).toEqual(["c30", "c40"]);
  });

  test("are those whose name or text holds what is typed, a part of a word too, smaller areas included, the best match first", () => {
    const typed = (words: string) => names(listed(column(44, null, { doors: ["a.ts"] }), { typed: words, shown: 8 }).rows);
    expect(typed("dock")).toEqual(["c30"]);
    expect(typed("hides the")).toEqual(["c30"]);
    expect(typed("oor")).toEqual(["doors"]);
    expect(typed("toolbar")).toEqual(["c30"]);
    expect(typed("  ")).toHaveLength(9);
    expect(typed("c dock c31").slice(0, 2).sort()).toEqual(["c30", "c31"]);
  });
});

describe("the boxes a concept's steps stand in", () => {
  /** Each box of these steps, given as `path#name`, or as a path alone for a whole file: what holds them and their places. */
  const boxesOf = (...steps: string[]) =>
    holdersOf(steps.map((step) => ({ path: step.split("#")[0]!, qualifiedName: step.split("#")[1] ?? "", present: true, id: null, kind: null, word: null })))
      .map(({ kind, path, name, steps: held }) => [kind, path, name, held.map(({ place }) => place)]);

  test("are one for one file", () => {
    expect(boxesOf("src/a.ts#one", "src/a.ts#two")).toEqual([["file", "src/a.ts", "a.ts", [1, 2]]]);
    expect(boxesOf()).toEqual([]);
  });

  test("stand in the order of their first step, each step with its place in the whole concept", () => {
    expect(boxesOf("src/b.ts#one", "src/a.ts#two", "src/b.ts#three", "lib/c.ts#four", "src/a.ts#five")).toEqual([["file", "src/b.ts", "b.ts", [1, 3]], ["file", "src/a.ts", "a.ts", [2, 5]], ["file", "lib/c.ts", "c.ts", [4]]]);
  });

  test("are the folder's for a whole file, apart from the file's own for what is inside it", () => {
    expect(boxesOf("src/pay/a.ts", "src/pay/a.ts#one", "src/pay/b.ts", "README.md")).toEqual([["folder", "src/pay", "pay", [1, 3]], ["file", "src/pay/a.ts", "a.ts", [2]], ["folder", ".", "Top folder", [4]]]);
  });

  test("of one name show as much of the path as tells them apart, and the others their name alone", () => {
    expect(boxesOf("a/web/index.ts#x", "b/web/index.ts#x", "b/cli/index.ts#x", "index.ts#x", "b/cli/run.ts#x").map(([, , name]) => name)).toEqual(["a/web/index.ts", "b/web/index.ts", "cli/index.ts", "index.ts", "run.ts"]);
    expect(boxesOf("a/web/x.ts", "b/web/x.ts").map(([, , name]) => name)).toEqual(["a/web", "b/web"]);
  });
});

describe("where the parts stand", () => {
  const column = (rows: number, openAt = -1, atMost = rows, head = 0, headings = 0, headingsToOpen = headings, scrolled = 0) => ({ rows, openAt, atMost, head, headings, headingsToOpen, scrolled });

  test("the card between the two blocks, and each column to the right of the one before, inside the stage", () => {
    const layout = areaLayout(5, 1, [column(9, 8), column(120, 90), column(2)]);
    expect(layout.usedByY < layout.cardY && layout.cardY < layout.usesY).toBe(true);
    expect(layout.columns.map(({ x }) => x)).toEqual(layout.columns.map(({ x }) => x).toSorted((a, b) => a - b));
    for (const { x, y, from } of layout.columns) expect(from.x < x && y > 0 && x < layout.width && y < layout.height).toBe(true);
  });

  test("a long column's list scrolls in its own box, so the stage is no higher for more rows", () => {
    const heightOf = (rows: number) => areaLayout(1, 1, [column(rows)]).height;
    expect(heightOf(9)).toBeLessThan(heightOf(33));
    expect(heightOf(33)).toBe(heightOf(1000));
  });

  test("the line stays on the open box as its list scrolls, at the list's edge once the box is out of view, and the next column stays where it is", () => {
    const next = (scrolled: number) => areaLayout(1, 1, [column(40, 20, 40, 0, 1, 1, scrolled), column(2)]).columns[1]!;
    const step = BOX_H + BOX_GAP;
    const top = next(10_000).from.y;
    expect(next(0).from.y).toBe(top + LIST_MAX_H);
    expect(next(20 * step).from.y).toBe(top + GROUP_HEAD_H + BOX_GAP + BOX_H / 2);
    expect(next(18 * step).from.y - next(19 * step).from.y).toBe(step);
    expect(new Set([0, 700, 10_000].map((scrolled) => `${next(scrolled).y} ${next(scrolled).toY}`)).size).toBe(1);
  });

  test("a concept's column is as high as its heading, its boxes and the gaps between them, and the stage holds it", () => {
    expect(stepsHeight([3])).toBe(CHEAD + groupHeight(3));
    expect(stepsHeight([3, 1, 40])).toBe(CHEAD + groupHeight(3) + CGAP + groupHeight(1) + CGAP + groupHeight(40));
    for (const boxes of [[1], [3, 1, 40], Array.from({ length: 60 }, () => 1)]) {
      const layout = areaLayout(1, 1, [column(9, 3), { boxes }]);
      const { x, y, from } = layout.columns[1]!;
      expect(from.x < x && y > 0).toBe(true);
      expect(y + stepsHeight(boxes)).toBeLessThan(layout.height);
    }
  });

  test("a line runs into the card from an area that uses it, and out of the card to one it uses", () => {
    const layout = areaLayout(1, 1, [column(1)]);
    expect(neighbourLink(layout, "usedBy", 0)).toEndWith(` V${layout.cardY}`);
    expect(neighbourLink(layout, "uses", 0)).toMatch(new RegExp(`^M\\d+,${layout.usesY - 32} `));
  });

  test("a column stays where it is as its search shortens it, and its line leaves from the open box under the search", () => {
    const [whole, filtered] = [column(9, 3, 44, 40), column(1, 0, 44, 40)].map((first) => areaLayout(1, 1, [first, column(2)]).columns) as [Column[], Column[]];
    type Column = ReturnType<typeof areaLayout>["columns"][number];
    expect(filtered[0]!.y).toBe(whole[0]!.y);
    const [withHead, without] = [column(9, 3, 44, 40), column(9, 3, 44)].map((first) => areaLayout(1, 1, [first, column(2)]).columns[1]!.from.y);
    expect(withHead! - without!).toBe(40);
  });

  test("the search takes its own height, which grows with the page's rem as the other searches do, with 6 px over it and 12 px under it", () => {
    const skin = readFileSync(path.join(import.meta.dir, "../../../src/dashboard/web/theme/skin.css"), "utf8");
    expect(skin).toContain(`--tmb-ctl-h: ${SEARCH_REM}rem;`);
    expect([15, 16, 19].map(searchHeight)).toEqual([51.75, 54, 60.75]);
  });

  test("a line leaves from the open box under the headings over it, and the stage holds every heading", () => {
    const [none, one, two] = [column(9, 3), column(9, 3, 9, 0, 2, 1), column(9, 3, 9, 0, 2)].map((first) => areaLayout(1, 1, [first, column(2)]).columns[1]!.from.y) as [number, number, number];
    expect([one - none, two - one]).toEqual([GROUP_HEAD_H + BOX_GAP, GROUP_HEAD_H + BOX_GAP]);
    const heightWith = (headings: number) => areaLayout(1, 1, [column(8, -1, 8, 0, headings)]).height;
    expect(heightWith(2) - heightWith(0)).toBe(2 * (GROUP_HEAD_H + BOX_GAP));
  });
});
