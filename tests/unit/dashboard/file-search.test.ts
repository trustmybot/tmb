// What the Files tab's search finds among a repo's paths, and in which order.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";
import type { FileSearchReport } from "./file-search-render.ts";

setDefaultTimeout(30_000);

const { findPaths, repoPaths } = await import(path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views", "code", "findPaths.ts"));

const ALL = { dir: 100, file: 100 };
type Found = Record<"dir" | "file", { first: { path: string; name: string }[]; more: number }>;
const find = (files: string[], query: string, limits = ALL) => {
  const { dir, file } = findPaths(repoPaths(files), query, limits) as Found;
  return { dirs: dir.first.map((one) => one.path), files: file.first.map((one) => one.path), more: [dir.more, file.more] };
};

const PAGE_NAV = "src/dashboard/web/ui/PageNav.tsx";

describe("what matches", () => {
  test.each(["ui nav", "nav ui", "PAGENAV", "ui/page", "dashboard  tsx page", "./src/dashboard/web/ui/PageNav.tsx"])("%p finds the file by parts of its path, in any order and case", (query) => {
    expect(find([PAGE_NAV, "src/dashboard/web/ui/Flash.tsx", "docs/nav.md"], query).files).toEqual([PAGE_NAV]);
  });

  test("a file misses when one word is nowhere in its path", () => {
    expect(find([PAGE_NAV], "ui navy")).toEqual({ dirs: [], files: [], more: [0, 0] });
  });

  test("every directory above a file is found once, those that hold only directories too", () => {
    expect(find(["a/b/c/x.ts", "a/b/c/y.ts", "a/z.ts", "top.md"], "a").dirs).toEqual(["a", "a/b", "a/b/c"]);
  });

  test("a directory is found with the slash at its end", () => {
    expect(find(["docs/a.md"], "docs/").dirs).toEqual(["docs"]);
  });

  test.each(["", "  ", "/"])("%p finds nothing", (query) => {
    expect(find([PAGE_NAV], query)).toEqual({ dirs: [], files: [], more: [0, 0] });
  });

  test("a word is taken as written, never as a pattern", () => {
    expect(find(["a.ts", "abts"], "a.ts").files).toEqual(["a.ts"]);
  });
});

describe("the order", () => {
  test("is the whole name, the start of a name, inside a name, then elsewhere in the path", () => {
    expect(find(["nav/x.ts", "a/my-nav.ts", "a/b/navigation.ts", "a/b/c/d/nav"], "nav").files).toEqual(["a/b/c/d/nav", "a/b/navigation.ts", "a/my-nav.ts", "nav/x.ts"]);
  });

  test("of several words goes by the best placed one, then by the next", () => {
    expect(find(["ui/a/b.ts", "ui/x-nav.ts", "web/ui/nav.ts", "web/long/ui-nav.ts"], "ui nav").files).toEqual(["web/long/ui-nav.ts", "web/ui/nav.ts", "ui/x-nav.ts"]);
  });

  test("breaks a tie by the shorter path, then by name", () => {
    expect(find(["aa/nav.ts", "b/nav.ts", "c/navb.t", "c/nava.t"], "nav").files).toEqual(["b/nav.ts", "c/nava.t", "c/navb.t", "aa/nav.ts"]);
  });
});

test("each group holds its first few and counts the rest", () => {
  const files = ["a1/x.ts", "a2/x.ts", "a3/x.ts"];
  expect(find(files, "a", { dir: 2, file: 3 })).toEqual({ dirs: ["a1", "a2"], files, more: [1, 0] });
});

test("while the paths load the box says Searching…, then shows what matches, and a read that failed says so", async () => {
  const proc = Bun.spawn(["bun", path.join(import.meta.dir, "file-search-render.ts")], { stdout: "pipe", stderr: "pipe" });
  const [out, err, exit] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  if (exit !== 0) throw new Error(`file-search-render.ts exited ${exit}: ${err}`);
  const report = JSON.parse(out) as FileSearchReport;
  expect(report.loading).toEqual({ said: ["Searching…"], options: [] });
  expect(report.loaded).toEqual({ said: [], options: ["cart.tssrc/cart.ts"] });
  expect(report.failed).toEqual({ said: ["The search failed: the graph is locked"], options: [] });
}, 30_000);
