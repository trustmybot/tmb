// The review's tests as the brief shows them, read from the outcomes tmb kept: no suite runs here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acceptedPrTestFile, comparePrTests, keepAcceptedPrTestResult, keepOutcomes, keepPrTestRefusal, refusedPrTestFile } from "../../../../../src/engine/gates/pr-tests.ts";
import type { Feature } from "../../../../../src/engine/record/index.ts";
import { reviewTestsAt } from "../../../../../src/engine/tools/handlers/review-tests.ts";
import { openRecord } from "../../../../lib/record.ts";

setDefaultTimeout(30_000);

test("the tests that fail on both are capped, in number and in length", () => {
  const { store, dir, set, close } = openRecord();
  try {
    const suite = { command: "run the suite", report: "out.xml" };
    set("pr_tests", suite);
    // One name at the limit of 200 characters, which stays whole, then 13 past it.
    const names = Array.from({ length: 14 }, (_, index) => `t${String(index).padStart(2, "0")} ${"x".repeat(index === 0 ? 196 : 500)}`);
    const outcomes = Object.fromEntries(names.map((name) => [name, "failed" as const]));
    for (const commit of ["the tip", "the base"]) keepOutcomes(store.folder, commit, suite, { outcomes });
    // The folder is no git repo, so what the branch changes is not known and its tests count.
    const { tests } = reviewTestsAt(store, dir, { repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature, "standard", "the tip", "the base");
    const [result] = tests.results;
    expect(result).toMatchObject({ passed: 0, failingOnBothLeftOut: 4 });
    expect(result!.failingOnBoth).toEqual([names[0]!, ...names.slice(1, 10).map((name) => `${name.slice(0, 199)}…`)]);
  } finally {
    close();
  }
});

test("the flaky tests are named up to 20, then counted", () => {
  const { store, dir, set, close } = openRecord();
  try {
    const suite = { command: "run the suite", report: "out.xml" };
    set("pr_tests", suite);
    const flaky = Array.from({ length: 23 }, (_, index) => `t${index}`);
    keepOutcomes(store.folder, "the tip", suite, { outcomes: Object.fromEntries(flaky.map((name) => [name, "passed" as const])), exitedZero: true }, { setting: suite.command, buildsOn: null, flaky });
    const { tests } = reviewTestsAt(store, dir, { repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature, "standard", "the tip", "the base");
    expect(tests.results).toMatchObject([{ passed: 23, flaky: flaky.slice(0, 20), flakyLeftOut: 3 }]);
  } finally {
    close();
  }
});

test("historical evidence is shown only for its run and cannot satisfy review gates", async () => {
  const { store, dir, set, close } = openRecord();
  try {
    const suite = { command: "run the suite", report: "out.xml" };
    const feature = { id: "feature", repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature;
    set("pr_tests", suite);
    const reviewAt = (tip: string, base: string) => reviewTestsAt(store, dir, feature, "standard", tip, base);
    const report = { outcomes: { passed: "passed" as const }, exitedZero: true };
    const clean = { setting: suite.command, buildsOn: null, base: "base" };

    keepOutcomes(store.folder, "tip", suite, report, clean, "another context");
    expect(reviewAt("tip", "base").tests.results).toEqual([]);

    keepOutcomes(store.folder, "tip", suite, report, clean);
    const historical = reviewAt("tip", "base");
    expect(historical.open).toBe(false);
    expect(historical.tests.noCleanResult).toContain("standard");
    expect(historical.tests.results).toMatchObject([{ strategy: "standard", passed: 1 }]);
    expect(historical.tests.means).toContain("historical");
    expect(historical.tests.means).not.toContain("Retry settings are unknown");
    const current = { scope: "current context", reuse: true };
    const compare = await comparePrTests(suite, "tip", "base", store.folder, async () => ({ problem: "current suite failed" }), undefined, undefined, undefined, undefined, current);
    expect(compare).toEqual({ problem: "current suite failed", commit: "tip" });
    expect(reviewAt("tip", "another base").tests.results).toEqual([]);
    expect(reviewAt("new tip", "base").tests.results).toEqual([]);

    const withRetry = { ...suite, retry: "retry {files}" };
    set("pr_tests", withRetry);
    expect(reviewAt("tip", "base").tests.results).toEqual([]);
    keepOutcomes(store.folder, "tip", withRetry, report, clean);
    expect(reviewAt("tip", "base").tests.results).toMatchObject([{ strategy: "standard", passed: 1 }]);
    set("pr_tests", { ...suite, retry: "other-retry {files}" });
    expect(reviewAt("tip", "base").tests.results).toEqual([]);
    set("pr_tests", suite);
    expect(reviewAt("tip", "base").tests.results).toEqual([]);

    const receipt = acceptedPrTestFile(store.folder, feature.id, "tip", "base", "standard", suite);
    keepAcceptedPrTestResult(receipt, { command: suite.command, passed: 2, buildsOn: null, noTest: false, baseNotRun: true, failingOnBoth: [], skippedOnBase: [] });
    const accepted = reviewAt("tip", "base");
    expect(accepted.open).toBe(true);
    expect(accepted.tests.noCleanResult).toEqual([]);
    expect(accepted.tests.results).toMatchObject([{ strategy: "standard", passed: 2 }]);
  } finally {
    close();
  }
});

test("a legacy flaky report shows unknown retry settings and cannot satisfy review gates", async () => {
  const { store, dir, set, close } = openRecord();
  try {
    const command = "run base tip";
    const suite = { command: "run {base} {tip}", report: "out.xml" };
    const feature = { id: "feature", repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature;
    const reviewAt = (tip = "tip", base = "base") => reviewTestsAt(store, dir, feature, "standard", tip, base);
    const suiteHash = createHash("sha256").update(JSON.stringify([command, suite.report])).digest("hex").slice(0, 16);
    const folder = path.join(store.folder, "pr-tests");
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, `tip-${suiteHash}.json`), JSON.stringify({
      base: "tip",
      command,
      report: suite.report,
      outcomes: { flaky: "passed" },
      origins: {},
      exitedZero: true,
      clean: { setting: suite.command, buildsOn: null, flaky: ["flaky"] },
    }));

    const withRetry = { ...suite, retry: "retry {files}" };
    for (const configured of [withRetry, suite]) {
      set("pr_tests", configured);
      const historical = reviewAt();
      expect(historical.open).toBe(false);
      expect(historical.tests.noCleanResult).toContain("standard");
      expect(historical.tests.results).toMatchObject([{ strategy: "standard", command, passed: 1, flaky: ["flaky"] }]);
      expect(historical.tests.means).toContain("historical");
      expect(historical.tests.means).toContain("Retry settings are unknown for the standard historical summaries.");
      expect(reviewAt("tip", "other-base").tests.results).toEqual([]);
      expect(reviewAt("other-tip").tests.results).toEqual([]);

      const current = { scope: "current context", reuse: true };
      const compare = await comparePrTests(configured, "tip", "base", store.folder, async () => ({ problem: "current suite failed" }), undefined, undefined, undefined, undefined, current);
      expect(compare).toEqual({ problem: "current suite failed", commit: "tip" });
    }

    set("pr_tests", withRetry);
    const receipt = acceptedPrTestFile(store.folder, feature.id, "tip", "base", "standard", withRetry);
    keepAcceptedPrTestResult(receipt, { command, passed: 2, buildsOn: null, noTest: false, baseNotRun: true, failingOnBoth: [], skippedOnBase: [] });
    const accepted = reviewAt();
    expect(accepted.open).toBe(true);
    expect(accepted.tests.noCleanResult).toEqual([]);
    expect(accepted.tests.results).toMatchObject([{ strategy: "standard", passed: 2 }]);
    expect(accepted.tests.results[0]?.flaky).toBeUndefined();
    expect(accepted.tests.means).not.toContain("historical");
    expect(accepted.tests.means).not.toContain("Retry settings are unknown");
  } finally {
    close();
  }
});

test("a refusal names up to 20 tests of each kind, cut to length, only at its own tip, base and suite, and never beside an accepted result", () => {
  const { store, dir, set, close } = openRecord();
  try {
    const suite = { command: "run the suite", report: "out.xml" };
    const feature = { id: "feature", repo: null, name: "feat/x", baseBranch: "main" } as Partial<Feature> as Feature;
    set("pr_tests", suite);
    const reviewAt = (tip = "tip", base = "base") => reviewTestsAt(store, dir, feature, "standard", tip, base);
    const failed = Array.from({ length: 23 }, (_, index) => `t${index} ${index === 0 ? "x".repeat(500) : ""}`);
    const missing = Array.from({ length: 21 }, (_, index) => `m${index}`);
    const at = "2027-01-01T00:00:00.000Z";
    keepPrTestRefusal(refusedPrTestFile(store.folder, feature.id, "tip", "base", "standard", suite), { at, failed, missing });
    const { open, tests } = reviewAt();
    expect(open).toBe(false);
    expect(tests.refused).toEqual([{ strategy: "standard", at, failed: [`${failed[0]!.slice(0, 199)}…`, ...failed.slice(1, 20)], failedLeftOut: 3, missing: missing.slice(0, 20), missingLeftOut: 1 }]);
    expect(tests.noCleanResult).toEqual(["standard"]);

    for (const other of [reviewAt("new tip"), reviewAt("tip", "another base")]) expect(other.tests).not.toHaveProperty("refused");
    for (const other of [{ ...suite, command: "another command" }, { ...suite, report: "other.xml" }, { ...suite, retry: "retry {files}" }]) {
      set("pr_tests", other);
      expect(reviewAt().tests).not.toHaveProperty("refused");
    }
    set("pr_tests", suite);
    expect(reviewAt().tests.refused).toHaveLength(1);

    keepAcceptedPrTestResult(acceptedPrTestFile(store.folder, feature.id, "tip", "base", "standard", suite), { command: suite.command, passed: 2, buildsOn: null, noTest: false, baseNotRun: true, failingOnBoth: [], skippedOnBase: [] });
    expect(reviewAt().tests).not.toHaveProperty("refused");
  } finally {
    close();
  }
});
