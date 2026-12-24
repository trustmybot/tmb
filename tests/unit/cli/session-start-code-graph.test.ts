// A session's start has the installed program put its code-graph in place, in a process of
// its own that neither the server's answers nor its end wait for (trustmybot/tmb#922).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { placeCodeGraph } from "../../../src/cli/code-graph-command/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/index.ts";
import { CodeGraphReleases } from "../../lib/code-graph-release.ts";
import { openRecord, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

let root: string;
let record: TestRecord;
let installed: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-session-place-")));
  record = openRecord();
  installed = path.join(root, "bin", "tmb");
  mkdirSync(path.dirname(installed));
});
afterEach(() => {
  record.close();
  rmSync(root, { recursive: true, force: true });
});

const log = () => path.join(root, "place.log");
const release = () => path.join(root, "release");

/** Installs a program that logs how it is called, then does `then`. */
function install(then: string): void {
  writeFileSync(installed, `#!/bin/sh\necho "$1" >>'${log()}'\n${then}\n`);
  chmodSync(installed, 0o755);
}

/** Starts `tmb mcp` as the installed program, which has no code-graph yet, opens a session, and ends it; with an empty TMB_UPDATE_FILE, as a run from source. */
async function session(options: { env?: Record<string, string> } = {}) {
  const child = spawn(process.execPath, [path.join(import.meta.dir, "code-graph-command", "session.ts"), record.dir], {
    env: { ...process.env, HOME: root, TMB_STATE_DIR: path.join(root, "state"), TMB_UPDATE_FILE: installed, TMB_NO_UPDATE: "1", ...options.env },
  });
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (text) => (stderr += text));
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const answered = new Promise<void>((resolve) => createInterface({ input: child.stdout }).on("line", (line) => ((stdout += `${line}\n`), resolve())));
  child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })}\n`);
  await answered;
  return { end: async () => (child.stdin.end(), await ended), stdout: () => stdout, stderr: () => stderr };
}

async function until(done: () => boolean): Promise<void> {
  for (const stop = Date.now() + 10_000; !done(); await Bun.sleep(20)) if (Date.now() > stop) throw new Error("waited 10 seconds in vain");
}

describe.skipIf(process.platform === "win32")("a session start", () => {
  test("answers the host, and ends, while the installed program is still putting the command in place", async () => {
    install(`while [ ! -e '${release()}' ]; do sleep 0.05; done\necho done >>'${log()}'`);
    try {
      const running = await session();
      await until(() => existsSync(log()));
      expect(await running.end()).toBe(0);
      expect(readFileSync(log(), "utf8")).toBe("place-code-graph\n");
    } finally {
      writeFileSync(release(), "");
    }
    await until(() => readFileSync(log(), "utf8").includes("done"));
  });

  test("a failure is one line on stderr, never on stdout", async () => {
    install("echo 'the disk is full' >&2\nexit 1");
    const running = await session();
    await until(() => running.stderr().includes("the disk is full"));
    await running.end();
    expect(running.stderr()).toContain("tmb: the code-graph command was not put in place: the disk is full. Run `tmb doctor --fix` to try again\n");
    for (const line of running.stdout().trim().split("\n")) expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" });
  });

  test("an installed file that cannot be started is reported, and the session goes on", async () => {
    const running = await session();
    await until(() => running.stderr().includes("was not put in place"));
    expect(await running.end()).toBe(0);
  });

  /** Puts a code-graph in place that this tmb takes for whole and checked, last looked for `minutes` ago. */
  async function inPlace(minutes: number): Promise<void> {
    install("");
    const releases = new CodeGraphReleases("0.1.2");
    const { version } = new Runtime({ main: "/src/main.ts", env: {}, stderr: { isTTY: false } } as unknown as ProcessPorts);
    await placeCodeGraph({ version, target: installed, stateDir: path.join(root, "state") }, { env: { HOME: root, ...releases.env() }, check: async () => null });
    releases.stop();
    writeFileSync(path.join(root, "state", "code-graph", "last-look.json"), JSON.stringify({ at: new Date(Date.now() - minutes * 60_000).toISOString() }));
  }
  /** Updates are on, and tmb's own look, which fails, reaches nothing. */
  const UPDATES_ON = { TMB_NO_UPDATE: "", TMB_RELEASES_URL: "http://127.0.0.1:9", TMB_RELEASES_API: "http://127.0.0.1:9" };

  test("has the installed program look for a newer one an hour after the last look, waiting for nothing", async () => {
    await inPlace(61);
    writeFileSync(installed, `#!/bin/sh\necho "$*" >>'${log()}'\nwhile [ ! -e '${release()}' ]; do sleep 0.05; done\n`);
    try {
      const running = await session({ env: UPDATES_ON });
      await until(() => existsSync(log()));
      expect(await running.end()).toBe(0);
      expect(readFileSync(log(), "utf8")).toContain("place-code-graph --newest\n");
    } finally {
      writeFileSync(release(), "");
    }
  });

  test.each<[string, number, Record<string, string>]>([
    ["within the hour", 59, UPDATES_ON],
    ["with TMB_NO_UPDATE=1", 61, {}],
  ])("%s it looks for none", async (_, minutes, env) => {
    await inPlace(minutes);
    const running = await session({ env });
    await running.end();
    expect(existsSync(log()) ? readFileSync(log(), "utf8") : "").not.toContain("place-code-graph");
  });

  test.each<[string, Parameters<typeof session>[0]]>([
    ["a run from source", { env: { TMB_UPDATE_FILE: "" } }],
    ["a kept build", { env: { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/x/tmb" } }],
  ])("%s places none", async (_, options) => {
    install("");
    const running = await session(options);
    await running.end();
    expect(existsSync(log())).toBe(false);
  });
});
