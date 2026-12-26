// What became of the entries a renewal was given, worked out from the graph alone.
import { expect, setDefaultTimeout, test } from "bun:test";
import { renewalOf } from "../../../../src/engine/session/index.ts";

setDefaultTimeout(30_000);

const NONE = { areas: [], concepts: [] };

test("an area and a concept of one name are told apart, and entries that were not named are not counted", () => {
  const named = { areas: ["billing", "shop"], concepts: ["billing", "Old rule"] };
  const now = { held: { areas: ["billing", "shop", "new"], concepts: ["billing", "Other"] }, outOfDate: { areas: ["billing", "new"], concepts: ["Other"] } };
  expect(renewalOf({ held: named, outOfDate: named }, now)).toEqual({ renewed: 2, removed: 1, left: { areas: ["billing"], concepts: [] }, removedUnasked: NONE });
});

test("with nothing named, nothing became of anything", () => {
  expect(renewalOf({ held: NONE, outOfDate: NONE }, { held: { areas: ["a"], concepts: [] }, outOfDate: { areas: ["a"], concepts: [] } })).toEqual({ renewed: 0, removed: 0, left: NONE, removedUnasked: NONE });
});

test("an entry gone that was not named is told apart from the removed ones, by its kind", () => {
  const before = { held: { areas: ["billing", "shop"], concepts: ["shop", "Old rule", "Kept rule"] }, outOfDate: { areas: ["shop"], concepts: ["Old rule"] } };
  const now = { held: { areas: [], concepts: ["Kept rule"] }, outOfDate: NONE };
  expect(renewalOf(before, now)).toEqual({ renewed: 0, removed: 2, left: NONE, removedUnasked: { areas: ["billing"], concepts: ["shop"] } });
});
