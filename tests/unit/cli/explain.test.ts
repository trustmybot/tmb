// `tmb explain`: sets the Human's explanation style (IP-16) or shows it and whether it is the default.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runExplainCommand } from "../../../src/cli/commands/explain.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let stateDir: string;
let out: string[];
let err: string[];
const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };

/** The line `tmb explain` with no value shows for the style in the state folder. */
function shown(): string {
  const lines: string[] = [];
  expect(runExplainCommand([], stateDir, "tmb-dev", { out: (line) => lines.push(line), err: () => {} })).toBe(0);
  return lines.join("\n");
}
const DEFAULT = "The planner's explanation style is adaptive (the default).";

beforeEach(() => {
  stateDir = mkdtempSync(path.join(tmpdir(), "tmb-explain-state-"));
  out = [];
  err = [];
});

afterEach(() => rmSync(stateDir, { recursive: true, force: true }));

describe("tmb explain", () => {
  test("with no value shows the default when none is set", () => {
    expect(runExplainCommand([], stateDir, "tmb-dev", io)).toBe(0);
    expect(out).toEqual(["The planner's explanation style is adaptive (the default)."]);
  });

  for (const style of ["adaptive", "plain", "technical"] as const) {
    test(`${style} sets the style, and a later call with no value shows it as set`, () => {
      expect(runExplainCommand([style], stateDir, "tmb-dev", io)).toBe(0);
      expect(runExplainCommand([], stateDir, "tmb-dev", io)).toBe(0);
      expect(out.at(-1)).toBe(`The planner's explanation style is ${style} (as you set it).`);
    });
  }

  test("an invalid value is refused with the allowed values and changes nothing", () => {
    expect(runExplainCommand(["chatty"], stateDir, "tmb-dev", io)).toBe(2);
    expect(err).toEqual(["tmb-dev explain takes one of adaptive, plain, technical, got 'chatty'"]);
    expect(shown()).toBe(DEFAULT);
  });

  test("more than one value is refused", () => {
    expect(runExplainCommand(["plain", "technical"], stateDir, "tmb-dev", io)).toBe(2);
    expect(shown()).toBe(DEFAULT);
  });
});
