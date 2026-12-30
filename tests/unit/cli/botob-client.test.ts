// The installed BoToB client as tmb's hooks call it, on a stand-in: the version it takes, the exit code it believes, and its time limit.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobClient, CHECKED_BTB_VERSIONS } from "../../../src/cli/program/index.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";

setDefaultTimeout(30_000);

let folder: string;
let btb: StandInBtb;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-client-")));
  btb = standInBtb(folder);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const client = (limitMs?: number) => botobClient({ PATH: `${btb.bin}:/usr/bin:/bin` }, "CODEX_THREAD_ID", limitMs);

test("is ready in the one version tmb was checked with", () => {
  expect(CHECKED_BTB_VERSIONS).toEqual(["0.1.0"]);
  expect(client().ready()).toBe(true);
  for (const other of ["0.1.1", "0.1.0-rc.1", "10.1.0", "", "0.1.0 and more"]) {
    btb.version(other);
    expect(client().ready()).toBe(false);
  }
});

test("holds is the exit code of the name's history, asked as the host's session", () => {
  btb.hold("chat-1", "tmb-a");
  expect(client().holds("tmb-a", "chat-1")).toBe(true);
  expect(btb.calls()).toEqual(["- --version", "chat-1 history tmb-a"]);
  expect(client().holds("tmb-a", "chat-2")).toBe(false);
  expect(client().holds("tmb-b", "chat-1")).toBe(false);
});

test("a missing client, or another version by the time of the check, holds nothing", () => {
  const missing = botobClient({ PATH: path.join(folder, "empty") }, "CODEX_THREAD_ID");
  expect([missing.ready(), missing.holds("tmb-a", "chat-1")]).toEqual([false, false]);
  expect(botobClient({}, "CODEX_THREAD_ID").ready()).toBe(false);
  btb.hold("chat-1", "tmb-a");
  btb.version("0.2.0");
  expect(client().holds("tmb-a", "chat-1")).toBe(false);
  expect(btb.calls()).toEqual(["- --version"]);
});

test("a client that hangs is stopped at the limit, and is a no", () => {
  btb.hold("chat-1", "tmb-a");
  for (const command of ["--version", "history"]) {
    btb.hang(command);
    const started = Date.now();
    expect(client(1_000).holds("tmb-a", "chat-1")).toBe(false);
    expect(Date.now() - started).toBeLessThan(5_000);
  }
});
