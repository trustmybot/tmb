// The installed BoToB client as tmb's hooks call it, on a stand-in: the version it takes, the exit code it believes, its time limits, and how a send ends.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { botobClient, CHECKED_BTB_VERSIONS } from "../../../src/cli/program/index.ts";
import { REPO_ROOT } from "../../lib/paths.ts";
import { type StandInBtb, standInBtb } from "../../lib/stand-in-btb.ts";

setDefaultTimeout(30_000);

let folder: string;
let btb: StandInBtb;
beforeEach(() => {
  folder = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-client-")));
  btb = standInBtb(folder);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const client = (limitMs?: number, sendLimitMs?: number) => botobClient({ PATH: `${btb.bin}:/usr/bin:/bin` }, "CODEX_THREAD_ID", limitMs, sendLimitMs);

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

describe("a send", () => {
  test("is one call as the sender's session with the text on standard input alone, and exit 0 is accepted", () => {
    expect(client().send("tmb-b", "chat-1", "line one\nline two")).toBe("accepted");
    expect(btb.calls()).toEqual(["chat-1 send tmb-b"]);
    expect(btb.sent()).toEqual(["line one\nline two"]);
  });

  test("is unknown for every end after the program started: exit 1, another code, killed", () => {
    for (const how of [1, 3, "killed"] as const) {
      btb.sendEnds(how);
      expect(client().send("tmb-b", "chat-1", "text")).toBe("unknown");
    }
    expect(btb.calls()).toHaveLength(3);
  });

  test("is stopped at its limit, and unknown", () => {
    btb.hang("send");
    const started = Date.now();
    expect(client(undefined, 1_000).send("tmb-b", "chat-1", "text")).toBe("unknown");
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(btb.calls()).toHaveLength(1);
  });

  test("is not sent when no program is there, or the one there cannot start", () => {
    expect(botobClient({ PATH: path.join(folder, "empty") }, "CODEX_THREAD_ID").send("tmb-b", "chat-1", "text")).toBe("not_sent");
    writeFileSync(path.join(btb.bin, "btb"), "#!/no/such/program\n");
    chmodSync(path.join(btb.bin, "btb"), 0o755);
    expect(client().send("tmb-b", "chat-1", "text")).toBe("not_sent");
  });

  test("writes nothing the client prints to tmb's own output", () => {
    const module = path.join(REPO_ROOT, "src", "cli", "program", "botob-client.ts");
    const script = `import { botobClient } from ${JSON.stringify(module)}; process.exitCode = botobClient(process.env, "CODEX_THREAD_ID").send("tmb-b", "chat-1", "text") === "accepted" ? 0 : 1;`;
    const { exitCode, stdout, stderr } = Bun.spawnSync([process.execPath, "-e", script], { env: { ...process.env, PATH: `${btb.bin}:/usr/bin:/bin` } });
    expect({ exitCode, out: stdout.toString(), err: stderr.toString() }).toEqual({ exitCode: 0, out: "", err: "" });
    expect(btb.sent()).toEqual(["text"]);
  });
});
