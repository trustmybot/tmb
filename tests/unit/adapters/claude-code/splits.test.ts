// The split of usage stored as totals only, found again in Claude Code's transcripts: by exact totals, in the run's own time and session.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitsOf } from "../../../../src/adapters/claude-code/splits.ts";
import { splitReaderOf } from "../../../../src/adapters/index.ts";
import type { HostAdapter } from "../../../../src/adapters/index.ts";
import type { UnsplitUsage } from "../../../../src/engine/index.ts";
import { type Message, totals, writeTranscript } from "../../../lib/older-usage.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let config: string;
beforeEach(() => {
  config = mkdtempSync(path.join(tmpdir(), "tmb-splits-"));
});
afterEach(() => rmSync(config, { recursive: true, force: true }));

const waits = (over: Partial<UnsplitUsage> = {}): UnsplitUsage => ({
  of: "run", id: "r1", host: "claude-code", hostSessionId: "s1", startedAt: "2026-12-10T23:00:00.000Z", endedAt: "2026-12-11T01:00:00.000Z", cost: [totals("a", 30, 3)], ...over,
});
/** Two messages of model `a`, on two days, that add up to the totals `waits` has. */
const MESSAGES: Message[] = [{ at: "2026-12-10T23:30:00.000Z", model: "a", input: 10, output: 1 }, { at: "2026-12-11T00:30:00.000Z", model: "a", input: 20, output: 2 }];
const shifted = (minutes: number): Message[] => MESSAGES.map((message) => ({ ...message, at: new Date(Date.parse(message.at!) + minutes * 60_000).toISOString() }));
const find = (...waiting: UnsplitUsage[]) => splitsOf(waiting, { CLAUDE_CONFIG_DIR: config });
const found = (...waiting: UnsplitUsage[]) => [...find(...waiting).keys()].sort();

describe("a run", () => {
  test("gets the parts of the transcript with exactly its totals, a model with no tokens left aside", () => {
    writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
    writeTranscript(config, { session: "s1", agent: "other" }, [{ at: MESSAGES[0]!.at, model: "a", input: 30, output: 4 }]);
    const parts = find(waits({ cost: [totals("<synthetic>", 0), totals("a", 30, 3)] })).get("r1")![0]!.parts!;
    expect(parts.map((part) => [part.firstUsedAt, part.inputTokens, part.outputTokens])).toEqual([["2026-12-10T23:30:00.000Z", 10, 1], ["2026-12-11T00:30:00.000Z", 20, 2]]);
  });

  test("gets none when a model differs, is missing or is extra, or a message has no time", () => {
    writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
    expect(found(waits({ cost: [totals("b", 30, 3)] }))).toEqual([]);
    expect(found(waits({ cost: [totals("a", 30, 3), totals("b", 1)] }))).toEqual([]);
    writeTranscript(config, { session: "s1", agent: "x" }, [...MESSAGES, { at: MESSAGES[1]!.at, model: "b", input: 1 }]);
    expect(found(waits())).toEqual([]);
    writeTranscript(config, { session: "s1", agent: "x" }, [MESSAGES[0]!, { ...MESSAGES[1]!, at: null }]);
    expect(found(waits())).toEqual([]);
  });

  test("gets none from usage more than two minutes outside its start and end", () => {
    // The first message is 30 minutes after the start, and the last 30 before the end.
    for (const [minutes, ids] of [[32, ["r1"]], [33, []], [-32, ["r1"]], [-33, []]] as const) {
      writeTranscript(config, { session: "s1", agent: "x" }, shifted(minutes));
      expect({ minutes, ids: found(waits()) }).toEqual({ minutes, ids: [...ids] });
    }
  });

  test("looks only in the session it names, and in every session when it names none", () => {
    writeTranscript(config, { project: "elsewhere", session: "s2", agent: "x" }, MESSAGES);
    expect(found(waits())).toEqual([]);
    expect(found(waits({ hostSessionId: "s2" }))).toEqual(["r1"]);
    expect(found(waits({ host: null, hostSessionId: null }))).toEqual(["r1"]);
    // Another run that names no session opens every folder; this one still takes only its own.
    expect(found(waits(), waits({ id: "r2", hostSessionId: null, cost: [totals("a", 1)] }))).toEqual([]);
  });

  test("gets none from two transcripts that split its totals differently, and one from two equal ones", () => {
    writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
    writeTranscript(config, { session: "s1", agent: "copy" }, MESSAGES);
    expect(found(waits())).toEqual(["r1"]);
    writeTranscript(config, { session: "s1", agent: "y" }, shifted(1));
    expect(found(waits())).toEqual([]);
  });

  test("shares no transcript with another run", () => {
    writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
    expect(found(waits(), waits({ id: "r2" }))).toEqual([]);
    writeTranscript(config, { session: "s1", agent: "copy" }, MESSAGES);
    expect(found(waits(), waits({ id: "r2" }))).toEqual(["r1", "r2"]);
  });
});

test("a session gets its own transcript's split, never a subagent's, and a run never a session's", () => {
  writeTranscript(config, { session: "s1" }, MESSAGES);
  expect(found(waits({ of: "session", id: "session" }), waits())).toEqual(["session"]);
  rmSync(path.join(config, "projects"), { recursive: true });
  writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
  expect(found(waits({ of: "session", id: "session" }))).toEqual([]);
});

test("a file that cannot be read is skipped, and a missing folder finds nothing", () => {
  expect(found(waits())).toEqual([]);
  writeTranscript(config, { session: "s1", agent: "x" }, MESSAGES);
  mkdirSync(path.join(config, "projects", "project", "s1", "subagents", "agent-folder.jsonl"));
  expect(found(waits())).toEqual(["r1"]);
});

test("a host is asked for its own runs and those that name no host, and one that reads no transcript answers nothing", () => {
  const asked: string[][] = [];
  const reads = { id: "h", splitsOf: (waiting: readonly UnsplitUsage[]) => (asked.push(waiting.map(({ id }) => id)), new Map([["mine", [totals("a", 1)]]])) } as unknown as HostAdapter;
  const answer = splitReaderOf([reads, { id: "silent" } as HostAdapter])([waits({ id: "mine", host: "h" }), waits({ id: "none", host: null }), waits({ id: "other", host: "silent" })]);
  expect(asked).toEqual([["mine", "none"]]);
  expect([...answer.keys()]).toEqual(["mine"]);
});
