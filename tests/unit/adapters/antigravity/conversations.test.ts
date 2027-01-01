// The transcripts agy and the desktop app keep, found again: a session's by its id.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transcriptOf } from "../../../../src/adapters/antigravity/conversations.ts";
import { writeConversation } from "../../../lib/agy-conversation.ts";

setDefaultTimeout(30_000);

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), "tmb-agy-home-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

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
