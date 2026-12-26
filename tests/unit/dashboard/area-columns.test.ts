// The columns inside an area: what each holds and in which order, that every file is reached by opening
// boxes alone, and where the columns, the area's card and its neighbours stand.
import { describe, expect, test } from "bun:test";
import { areaLayout, neighbourLink } from "../../../src/dashboard/web/views/code/areaLayout.ts";
import type { OpenBox } from "../../../src/dashboard/web/views/code/address.ts";
import { boxesShown, commonFolder, type InsideBox, insideColumns, openBoxOf } from "../../../src/dashboard/web/views/code/inside.ts";
import type { AreaData } from "../../../src/dashboard/web/views/code/types.ts";

type Held = Record<string, string[]>;

/** The read of an area that holds these files, each path with its functions, some of them in smaller areas. */
function areaOf(name: string, files: Record<string, number>, smaller: Held = {}): AreaData {
  return {
    commit: "c", baseBranch: "main", name, purpose: "", parent: null, status: "ok", statusReason: null, concepts: [], usedBy: [], uses: [],
    areas: Object.entries(smaller).map(([area, held]) => ({ name: area, purpose: "", files: held.length })),
    files: Object.entries(files).map(([path, functions]) => ({ path, functions, areas: Object.keys(smaller).filter((area) => smaller[area]!.includes(path)) })),
  };
}

const unread = (): never => {
  throw new Error("nothing is read before its box is opened");
};
const lastBoxes = (area: AreaData, open: OpenBox[] = [], readOf: Parameters<typeof insideColumns>[2] = unread) => {
  const last = insideColumns(area, open, readOf).at(-1)!;
  if (last.state !== "shown") throw new Error(last.state);
  return last.boxes;
};
const told = (boxes: readonly InsideBox[]) => boxes.map(({ kind, name, files, functions }) => `${kind} ${name} ${files.length}/${functions}`);

describe("the columns inside an area", () => {
  test("start at the deepest folder that holds its files, folders before files, the most functions first", () => {
    const web = areaOf("web", { "src/web/App.tsx": 9, "src/web/main.tsx": 1, "src/web/ui/Dock.tsx": 2, "src/web/views/code/a.ts": 5, "src/web/views/code/b.ts": 4 });
    expect(told(lastBoxes(web))).toEqual(["folder views/code 2/9", "folder ui 1/2", "file App.tsx 1/9", "file main.tsx 1/1"]);
    expect(told(lastBoxes(web, [{ folder: "src/web/views/code" }]))).toEqual(["file a.ts 1/5", "file b.ts 1/4"]);
  });

  test("put smaller areas first and beside them only what is in none, each file once however many hold it", () => {
    const files = { "src/a/both.ts": 3, "src/a/one.ts": 1, "src/b/loose.ts": 7, "src/top.ts": 0 };
    const area = areaOf("all", files, { small: ["src/a/both.ts"], large: ["src/a/both.ts", "src/a/one.ts"] });
    expect(told(lastBoxes(area))).toEqual(["area large 2/4", "area small 1/3", "folder b 1/7", "file top.ts 1/0"]);
  });

  test("read a smaller area once its box is open, and wait, fail or say it is gone in its own column", () => {
    const area = areaOf("all", { "x/a.ts": 1 }, { small: ["x/a.ts"] });
    const open = [{ area: "small" }];
    const lastOf = (data: AreaData | undefined, error: Error | null) => insideColumns(area, open, () => ({ data, error })).at(-1);
    expect(lastOf(undefined, null)).toMatchObject({ state: "loading", name: "small", open });
    expect(lastOf(undefined, new Error("no graph"))).toMatchObject({ state: "failed", message: "no graph" });
    expect(insideColumns(area, [{ area: "other" }, { folder: "x" }], unread).map(({ state }) => state)).toEqual(["shown", "gone"]);
  });

  test("lead to every file by opening boxes, over areas of random folders and overlapping smaller areas", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let round = 0; round < 60; round++) {
      const files = Object.fromEntries(Array.from({ length: 1 + random(40) }, (_, i) => [[...Array.from({ length: random(5) }, () => "abc"[random(3)]), `${i}.ts`].join("/"), random(9)]));
      const paths = Object.keys(files);
      const smaller = Object.fromEntries(Array.from({ length: random(4) }, (_, i) => [`small ${i}`, paths.filter(() => random(3) === 0)]));
      const area = areaOf("all", files, smaller);
      const readOf = (name: string) => ({ data: areaOf(name, Object.fromEntries(smaller[name]!.map((path) => [path, files[path]!]))), error: null });
      const reached = new Set<string>();
      const visit = (open: OpenBox[]) => {
        const boxes = lastBoxes(area, open, readOf);
        expect(new Set(boxes.map(({ key }) => key)).size).toBe(boxes.length);
        for (const box of boxes) {
          const next = openBoxOf(box);
          if (next === null) reached.add(box.key.slice("file:".length));
          else visit([...open, next]);
        }
      };
      visit([]);
      expect([...reached].sort()).toEqual(paths.sort());
    }
  });

  test("show eight boxes, with the open one among them, until all are asked for", () => {
    const boxes = lastBoxes(areaOf("many", Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`f${i}/a.ts`, 12 - i]))));
    const names = (openKey: string | null, isWhole = false) => boxesShown(boxes, openKey, isWhole).map(({ name }) => name);
    expect(names(null)).toEqual(["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7"]);
    expect(names("folder:f10").slice(7)).toEqual(["f7", "f10"]);
    expect(names(null, true)).toHaveLength(12);
  });

  test("the deepest folder of files that share none, or of none at all, is the top one", () => {
    expect([commonFolder(["a/b/c.ts", "a/b/d/e.ts"]), commonFolder(["a/x.ts", "b/x.ts"]), commonFolder(["x.ts", "a/x.ts"]), commonFolder([])]).toEqual(["a/b", "", "", ""]);
  });
});

describe("where the parts stand", () => {
  test("the card between the two blocks, and each column to the right of the one before, inside the stage", () => {
    const layout = areaLayout(5, 1, [{ rows: 9, openAt: 8 }, { rows: 120, openAt: 90 }, { rows: 2, openAt: -1 }]);
    expect(layout.usedByY < layout.cardY && layout.cardY < layout.usesY).toBe(true);
    expect(layout.columns.map(({ x }) => x)).toEqual(layout.columns.map(({ x }) => x).toSorted((a, b) => a - b));
    for (const { x, y, from } of layout.columns) expect(from.x < x && y > 0 && x < layout.width && y < layout.height).toBe(true);
    // The last column stands level with the box it opens from, far down a long column.
    expect(layout.columns[2]!.y).toBeGreaterThan(3000);
  });

  test("a line runs into the card from an area that uses it, and out of the card to one it uses", () => {
    const layout = areaLayout(1, 1, [{ rows: 1, openAt: -1 }]);
    expect(neighbourLink(layout, "usedBy", 0)).toEndWith(` V${layout.cardY}`);
    expect(neighbourLink(layout, "uses", 0)).toMatch(new RegExp(`^M\\d+,${layout.usesY - 32} `));
  });
});
