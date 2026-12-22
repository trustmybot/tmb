// The Milestones pages' name, and the percent complete at its edges.
import { expect, setDefaultTimeout, test } from "bun:test";
import path from "node:path";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const WEB = path.join(import.meta.dir, "..", "..", "..", "src", "dashboard", "web");
const { helpKey, PAGE_NAME } = await import(path.join(WEB, "shared", "index.ts"));
const { percentComplete } = await import(path.join(WEB, "views", "milestones", "MilestoneProgress.tsx"));

test("the list and a milestone's own page are both named Milestones", () => {
  expect(PAGE_NAME[helpKey("milestones", undefined)]).toBe("Milestones");
  expect(PAGE_NAME[helpKey("milestones", "01M")]).toBe("Milestones");
});

test("100% complete is said only once every issue is closed", () => {
  expect(percentComplete(0, 0)).toBe(0);
  expect(percentComplete(199, 200)).toBe(99);
  expect(percentComplete(200, 200)).toBe(100);
  expect(percentComplete(1, 3)).toBe(33);
});
