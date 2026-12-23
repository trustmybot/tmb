// `tmb doctor` says the copied prices are old once the price file was not read for a week, or never, and nothing otherwise.
import { expect, setDefaultTimeout, test } from "bun:test";
import { runChecks } from "../../../src/cli/commands/doctor/index.ts";
import type { DoctorEnv } from "../../../src/cli/commands/doctor/types.ts";
import type { PriceCopyState } from "../../../src/engine/index.ts";
import { openSplitSession } from "../../lib/prices.ts";
import { env, newRecord, setUpEachTest, withStore } from "./doctor-use-fixtures.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
setUpEachTest();

const DAY = 24 * 60 * 60_000;
const T0 = new Date("2026-12-22T10:00:00.000Z");
const before = (ms: number): string => new Date(T0.getTime() - ms).toISOString();

function projectWith(state: Partial<PriceCopyState>, model: string | null = "a"): string {
  const project = newRecord().dir;
  withStore(project, (store) => {
    if (model !== null) openSplitSession(store, model);
    store.prices.setCopyState({ readAt: null, triedAt: null, failure: null, ...state });
  });
  return project;
}
const pricesFindings = (project: string, over: Partial<DoctorEnv> = {}) =>
  runChecks(env(project, { copiesPrices: true, now: () => T0, ...over })).filter((finding) => finding.check === "prices");

test("a file that cannot be read for over 7 days is one warning with the last failure and the command", () => {
  const project = projectWith({ readAt: before(7 * DAY), triedAt: before(0), failure: "could not read the price file: the answer was 503" });
  expect(pricesFindings(project)).toEqual([]);
  const later = { now: () => new Date(T0.getTime() + 1) };
  const [finding, ...more] = pricesFindings(project, later);
  expect(more).toEqual([]);
  expect(finding).toMatchObject({ scope: "project", status: "warn", fix: { say: "`tmb sync prices` copies them now" } });
  expect(finding!.summary).toBe(`the vendors' prices are old: last copied ${before(7 * DAY)}; the last try failed: could not read the price file: the answer was 503`);

  withStore(project, (store) => store.prices.setCopyState({ readAt: before(0), triedAt: before(0), failure: null }));
  expect(pricesFindings(project, later)).toEqual([]);
});

test("a file never read is a warning only after a failed try", () => {
  const project = projectWith({ triedAt: before(DAY), failure: "down" });
  expect(pricesFindings(project).map((finding) => finding.summary)).toEqual(["the vendors' prices were never copied; the last try failed: down"]);
  withStore(project, (store) => store.prices.setCopyState({ readAt: null, triedAt: null, failure: null }));
  expect(pricesFindings(project)).toEqual([]);
});

test("old prices with no failure noted still warn", () => {
  expect(pricesFindings(projectWith({ readAt: before(8 * DAY) })).map((finding) => finding.summary)).toEqual([`the vendors' prices are old: last copied ${before(8 * DAY)}`]);
});

test("nothing is said when copying is off, or when no model can be priced", () => {
  const project = projectWith({ failure: "down" }, null);
  expect(pricesFindings(project)).toEqual([]);
  withStore(project, (store) => openSplitSession(store, "a"));
  expect(pricesFindings(project, { copiesPrices: false })).toEqual([]);
  expect(pricesFindings(project)).toHaveLength(1);
});
