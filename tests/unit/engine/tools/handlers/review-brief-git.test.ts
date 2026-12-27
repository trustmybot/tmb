// How often a review's brief and its opening start git: what git says of a branch's base and tip is asked once per call.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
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

const brief = (review?: string) => featureBriefOnGraph(store, PLANNER, { feature: FEATURE, ...(review === undefined ? {} : { review }) }, context());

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
