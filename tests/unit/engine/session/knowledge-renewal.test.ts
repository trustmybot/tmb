// What became of the entries a renewal was given, worked out from the graph alone.
import { expect, test } from "bun:test";
import { renewalOf } from "../../../../src/engine/session/index.ts";

test("an area and a concept of one name are told apart, and entries that were not named are not counted", () => {
  const named = { areas: ["billing", "shop"], concepts: ["billing", "Old rule"] };
  const now = { held: { areas: ["billing", "shop", "new"], concepts: ["billing", "Other"] }, outOfDate: { areas: ["billing", "new"], concepts: ["Other"] } };
  expect(renewalOf(named, now)).toEqual({ renewed: 2, removed: 1, left: { areas: ["billing"], concepts: [] } });
});

test("with nothing named, nothing became of anything", () => {
  const none = { areas: [], concepts: [] };
  expect(renewalOf(none, { held: { areas: ["a"], concepts: [] }, outOfDate: { areas: ["a"], concepts: [] } })).toEqual({ renewed: 0, removed: 0, left: none });
});
