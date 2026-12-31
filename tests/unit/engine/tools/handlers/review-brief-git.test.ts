// How often a review's brief and its opening start git: what git says of a branch's base and tip is asked once per call.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { specWithImpact } from "../../../../../src/engine/tools/handlers/graph-evidence.ts";
import { featureBriefOnGraph } from "../../../../../src/engine/tools/handlers/reviews.ts";
import { context, FEATURE, featureWithWork, PLANNER, scratch, store, useFeatureProject } from "./feature-branch-fixtures.ts";

setDefaultTimeout(30_000);

useFeatureProject();

/** The most git processes one brief, and one opening of a standard review, may start on a branch of one task with no remote. */
const [BRIEF_MOST, OPENING_MOST] = [20, 25];

const pathBefore = process.env.PATH;
const logged = () => path.join(scratch, "git.log");

beforeEach(async () => {
  await featureWithWork();
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(logged(), "");
  // Counts each start, then hands it on to the real git.
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" | tr '\\n\\0' '  ' >> '${logged()}'\necho >> '${logged()}'\nexec '${Bun.which("git")}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${pathBefore}`;
});
afterEach(() => {
  process.env.PATH = pathBefore;
});

/** The arguments of each git process `call` starts. */
async function gitStartsOf(call: () => Promise<unknown>): Promise<string[]> {
  writeFileSync(logged(), "");
  await call();
  return readFileSync(logged(), "utf8").split("\n").filter((line) => line !== "");
}

async function brief(review?: string) {
  const result = await featureBriefOnGraph(store, PLANNER, { feature: FEATURE, ...(review === undefined ? {} : { review }) }, context());
  if (!("groups" in result)) throw new Error("Expected a feature brief");
  return result;
}

test("reading a brief asks git each question about once", async () => {
  const starts = await gitStartsOf(() => brief());
  // Shown when it fails: a question on two lines is one asked twice.
  expect(starts.length, starts.join("\n")).toBeLessThanOrEqual(BRIEF_MOST);
});

test("opening a standard review asks git each question about once", async () => {
  const starts = await gitStartsOf(() => brief("standard"));
  // Shown when it fails: a question on two lines is one asked twice.
  expect(starts.length, starts.join("\n")).toBeLessThanOrEqual(OPENING_MOST);
});

test("the review brief identifies legacy groups without impact evidence", async () => {
  const [group] = (await brief()).groups;
  const task = store.getTask(group!.task)!;
  const spec = JSON.parse(task.spec);
  delete spec.impactEvidence;
  store.updateTask(PLANNER, task.id, { spec: JSON.stringify(spec) });

  expect((await brief()).groups[0]!.impactEvidence).toEqual({
    from: group!.from,
    to: group!.to,
    status: "unavailable",
    gaps: ["No integrated impact was recorded for this task."],
  });
});

test("the review brief retains graph gaps and discards findings on a stale range", async () => {
  const [group] = (await brief()).groups;
  const task = store.getTask(group!.task)!;
  const evidence = {
    from: group!.from, to: group!.to, status: "incomplete" as const,
    callers: [], gaps: ["An unread file may have callers."],
  };
  store.updateTask(PLANNER, task.id, { spec: specWithImpact(task, [], evidence) });
  expect((await brief()).groups[0]!.impactEvidence).toEqual(evidence);

  const stale = { ...evidence, from: "0".repeat(40) };
  store.updateTask(PLANNER, task.id, { spec: specWithImpact(task, [], stale) });
  expect((await brief()).groups[0]!.impactEvidence).toEqual({
    from: stale.from,
    to: stale.to,
    status: "stale",
    gaps: ["The recorded impact covers a different commit range."],
  });
});

test("an oversized impact keeps bounded findings, marks the gap, and preserves the checklist and scope evidence", async () => {
  const [group] = (await brief()).groups;
  const task = store.getTask(group!.task)!;
  const scopeEvidence = { base: group!.from, source: "code_graph_scope", anchors: ["a.ts"] };
  const marks = [{ item: 1, done: true, note: "The scoped check passed." }];
  const caller = { symbol: "run", path: "a.ts", kind: "function", removed: false, callers: [], moreCallers: 0 };
  const spec = specWithImpact({ ...task, spec: JSON.stringify({ ...JSON.parse(task.spec), scopeEvidence }) }, marks, {
    from: group!.from, to: group!.to, status: "available",
    callers: [caller, { ...caller, symbol: "界".repeat(1500) }],
  });
  const recorded = JSON.parse(spec);
  expect(recorded.checklist).toEqual(marks);
  expect(recorded.scopeEvidence).toEqual(scopeEvidence);
  expect(Buffer.byteLength(JSON.stringify(recorded.impactEvidence))).toBeLessThanOrEqual(4096);

  store.updateTask(PLANNER, task.id, { spec });
  expect((await brief()).groups[0]!.impactEvidence).toMatchObject({
    status: "incomplete",
    callers: [caller],
    gaps: [expect.stringContaining("exceeded its size limit")],
  });
});
