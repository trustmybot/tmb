// The Manage drawer's cards are far narrower than the window, so what stands in them is laid out by the room
// it has, never by the window's width: no class in the cards' files is behind a window breakpoint.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const VIEWS = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web", "views");
const CARD_FOLDERS = ["manage", "milestones", "labels", "types", "sync"];
/** A milestone's own page, which fills the window. */
const PAGES_OF_THEIR_OWN = ["milestones/MilestoneView.tsx"];

const WINDOW_BREAKPOINT = /(?<![@\w-])(?:(?:max-|min-)?(?:sm|md|lg|xl|2xl)|(?:max|min)-\[[^\]]+\]):[^\s'"`]+/g;
const windowBreakpoints = (source: string) => source.match(WINDOW_BREAKPOINT) ?? [];

const cardFiles = CARD_FOLDERS.flatMap((folder) => readdirSync(path.join(VIEWS, folder)).map((name) => `${folder}/${name}`)).filter((file) => file.endsWith(".tsx") && !PAGES_OF_THEIR_OWN.includes(file));

describe("the Manage drawer's cards", () => {
  test("a window breakpoint is told from a container's", () => {
    expect(windowBreakpoints('"grid md:grid-cols-2 max-sm:px-2 min-[40rem]:flex-row"')).toEqual(["md:grid-cols-2", "max-sm:px-2", "min-[40rem]:flex-row"]);
    expect(windowBreakpoints('"@container @md:grid-cols-2 @max-sm:px-2 @min-[40rem]:flex-row"')).toEqual([]);
  });

  test("the forms' files are among those read", () => {
    expect(cardFiles).toEqual(expect.arrayContaining(["milestones/MilestoneForm.tsx", "labels/LabelGroup.tsx", "labels/NewLabel.tsx", "types/TypesView.tsx", "sync/SyncView.tsx"]));
  });

  test.each(cardFiles)("%s lays nothing out by the window's width", (file) => {
    expect(windowBreakpoints(readFileSync(path.join(VIEWS, file), "utf8"))).toEqual([]);
  });
});
