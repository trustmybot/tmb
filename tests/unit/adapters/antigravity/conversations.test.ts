// The transcripts agy and the desktop app keep, found again: a session's by its id, and the split of usage stored as totals only.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { splitsOf, transcriptOf } from "../../../../src/adapters/antigravity/conversations.ts";
import type { EndedUsage } from "../../../../src/engine/index.ts";
import { agyTranscript, type AgyResponse, writeConversation } from "../../../lib/agy-conversation.ts";
import { totals } from "../../../lib/older-usage.ts";

setDefaultTimeout(30_000);

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tmb-agy-home-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const MODEL = "gemini-helium-medium";
const RESPONSES: AgyResponse[] = [
  { at: "2026-12-10T23:30:00Z", model: MODEL, input: 10, output: 1 },
  { at: "2026-12-11T00:30:00Z", model: MODEL, input: 20, output: 2 },
];
const waits = (over: Partial<EndedUsage> = {}): EndedUsage => ({
  of: "run", id: "r1", host: "antigravity", hostSessionId: "root", startedAt: "2026-12-10T23:00:00.000Z", endedAt: "2026-12-11T01:00:00.000Z", cost: [totals(MODEL, 30, 3)], ...over,
});
const find = (waiting: EndedUsage[], split: EndedUsage[] = []) => splitsOf(waiting, split, { HOME: home });
const found = (...waiting: EndedUsage[]) => [...find(waiting).keys()].sort();

describe("splitsOf", () => {
  test("gives a run the parts of its subagent's conversation, which nothing in the record names", () => {
    writeConversation(home, "subagent", agyTranscript(RESPONSES));
    writeConversation(home, "root", agyTranscript([{ ...RESPONSES[0]!, input: 7 }]));
    expect(find([waits()]).get("r1")![0]!.parts!.map((part) => [part.firstUsedAt, part.promptOver, part.promptUpTo, part.inputTokens, part.outputTokens])).toEqual([
      ["2026-12-10T23:30:00.000Z", null, 200_000, 10, 1],
      ["2026-12-11T00:30:00.000Z", null, 200_000, 20, 2],
    ]);
  });

  test("gives a session its own conversation's parts alone, and a run that claimed the session the same", () => {
    writeConversation(home, "other", agyTranscript(RESPONSES));
    expect(found(waits({ of: "session", id: "s1" }))).toEqual([]);
    writeConversation(home, "root", agyTranscript(RESPONSES));
    expect(found(waits({ of: "session", id: "s1" }))).toEqual(["s1"]);
    rmSync(path.dirname(path.dirname(path.dirname(transcriptOf("other", { HOME: home })!))), { recursive: true });
    expect(found(waits())).toEqual(["r1"]);
  });

  test("gives a run and a session the parts of a conversation in the app's folder, with or without agy's folder", () => {
    writeConversation(home, "root", agyTranscript(RESPONSES), "antigravity");
    const session = waits({ of: "session", id: "s1" });
    expect(found(waits())).toEqual(["r1"]);
    expect(found(session)).toEqual(["s1"]);
    writeConversation(home, "other", agyTranscript([{ ...RESPONSES[0]!, input: 7 }]));
    expect(found(waits())).toEqual(["r1"]);
    expect(found(session)).toEqual(["s1"]);
  });

  test("counts a conversation in both folders once, so two runs that fit it get none", () => {
    for (const keeper of ["antigravity-cli", "antigravity"] as const) writeConversation(home, "subagent", agyTranscript(RESPONSES), keeper);
    expect(found(waits())).toEqual(["r1"]);
    expect(found(waits(), waits({ id: "r2" }))).toEqual([]);
  });

  test("gives none when the totals or the times differ, a response has no time, or no transcript is kept", () => {
    expect(found(waits())).toEqual([]);
    writeConversation(home, "subagent", agyTranscript(RESPONSES));
    expect(found(waits({ cost: [totals(MODEL, 31, 3)] }))).toEqual([]);
    expect(found(waits({ startedAt: "2026-12-11T00:00:00.000Z" }))).toEqual([]);
    writeConversation(home, "subagent", agyTranscript([RESPONSES[0]!, { ...RESPONSES[1]!, at: null }]));
    expect(found(waits())).toEqual([]);
  });

  test("gives none to two runs that fit one transcript, or to one whose transcript a split run has", () => {
    writeConversation(home, "subagent", agyTranscript(RESPONSES));
    expect(found(waits(), waits({ id: "r2", hostSessionId: "elsewhere" }))).toEqual([]);
    expect(find([waits()], [waits({ id: "r2" })]).size).toBe(0);
  });
});

test("a session's transcript is the one kept, in agy's folder or the app's, and agy's when both have it", () => {
  const kept = () => transcriptOf("root", { HOME: home });
  const inFolder = (keeper: string) => path.join(home, ".gemini", keeper, "brain", "root", ".system_generated", "logs", "transcript_full.jsonl");
  expect(kept()).toBeUndefined();
  writeConversation(home, "root", "", "antigravity");
  expect(kept()).toBe(inFolder("antigravity"));
  writeConversation(home, "root", "");
  expect(kept()).toBe(inFolder("antigravity-cli"));
});

test("a session id that is no file name names no transcript", () => {
  for (const id of ["../root", "a/b", ""]) expect(transcriptOf(id, { HOME: home })).toBeUndefined();
});
