// `tmb code-graph install [<version>]`: the lines a user reads, the exit codes, and which text names a version.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CodeGraphCommand } from "../../../../src/cli/commands/code-graph.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { CodeGraphReleases } from "../../../lib/code-graph-release.ts";

setDefaultTimeout(30_000);

let root: string;
let releases: CodeGraphReleases;
beforeEach(() => {
  releases = new CodeGraphReleases("0.1.1", "0.1.2");
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-install-cg-")));
  mkdirSync(path.join(root, "bin"));
});
afterEach(() => {
  releases.stop();
  rmSync(root, { recursive: true, force: true });
});

const link = () => path.join(root, "bin", process.platform === "win32" ? "code-graph.cmd" : "code-graph");
const copy = (version: string) => path.join(root, "state", "code-graph", version);

/** Runs `tmb code-graph` with `args`, as an installed program unless `installed` is false; the check refuses the versions of `refuses`. */
async function run(args: string[], options: { installed?: boolean; refuses?: string[]; env?: Record<string, string> } = {}) {
  let stdout = "";
  let stderr = "";
  const ports = {
    env: { HOME: root, TMB_STATE_DIR: path.join(root, "state"), ...releases.env(), ...(options.installed === false ? {} : { TMB_UPDATE_FILE: path.join(root, "bin", "tmb") }), ...options.env },
    stdout: { write: (text: string) => ((stdout += text), true) },
    stderr: { write: (text: string) => ((stderr += text), true) },
    platform: process.platform,
    main: "/src/main.ts",
  } as unknown as ProcessPorts;
  const check = async (dir: string) => (options.refuses?.includes(path.basename(dir)) ? "it is broken" : null);
  const status = await new CodeGraphCommand(new Runtime(ports), { check }).run(args);
  return { status, stdout, stderr };
}

const CHOSEN = "tmb uses code-graph 0.1.1.\ncode-graph 0.1.1 was chosen by name, so the newer 0.1.2 is passed over; `tmb code-graph install` returns to the newest\n";

test("installs the newest, then a named one with or without its v, then the newest again, and says each", async () => {
  const installed = (version: string) => `installed code-graph ${version} in ${copy(version)}; ${link()} now runs code-graph ${version}\n`;
  expect(await run(["install"])).toEqual({ status: 0, stdout: `${installed("0.1.2")}tmb uses code-graph 0.1.2.\n`, stderr: "" });
  expect(await run(["install", "v0.1.1"])).toEqual({ status: 0, stdout: `${installed("0.1.1")}${CHOSEN}`, stderr: "" });
  expect(await run(["install", "0.1.1"])).toEqual({ status: 0, stdout: `code-graph 0.1.1 is in use already; recorded it as chosen by name\n${CHOSEN}`, stderr: "" });
  expect((await run(["install"])).stdout).toBe(`${installed("0.1.2")}tmb uses code-graph 0.1.2.\n`);
});

test("with TMB_NO_UPDATE=1 a named one is installed", async () => {
  await run(["install"]);
  expect(await run(["install", "0.1.1"], { env: { TMB_NO_UPDATE: "1" } })).toMatchObject({ status: 0, stderr: "" });
  expect(existsSync(copy("0.1.1"))).toBe(true);
});

test.each<[string, string[], string]>([
  ["0.1.9", [], "has no code-graph release 0.1.9\n"],
  ["0.1.1", ["0.1.1"], ": it is broken\n"],
])("one that cannot be used, %s, exits 1 with the reason and names the one that stays", async (version, refuses, reason) => {
  await run(["install"]);
  const failed = await run(["install", version], { refuses });
  expect(failed).toMatchObject({ status: 1, stdout: "tmb uses code-graph 0.1.2.\n" });
  expect(failed.stderr).toStartWith("tmb code-graph install: ");
  expect(failed.stderr).toEndWith(reason);
});

test("a run from source installs none, says so and exits 1", async () => {
  expect(await run(["install", "0.1.1"], { installed: false })).toEqual({ status: 1, stdout: "", stderr: "tmb code-graph install: this tmb runs from source and installs no code-graph command\n" });
});

// code-graph's own installer links bin/code-graph to lib/code-graph/current/code-graph, and `current` to the version's folder.
test.skipIf(process.platform === "win32")("a code-graph command of the user's own stays, and the install says where it is and its version", async () => {
  const theirs = path.join(root, "lib", "code-graph", "0.0.9");
  mkdirSync(theirs, { recursive: true });
  writeFileSync(path.join(theirs, "code-graph"), "#!/bin/sh\n");
  chmodSync(path.join(theirs, "code-graph"), 0o755);
  symlinkSync(theirs, path.join(root, "lib", "code-graph", "current"));
  symlinkSync(path.join(root, "lib", "code-graph", "current", "code-graph"), link());
  const { status, stdout } = await run(["install", "0.1.1"]);
  expect(status).toBe(0);
  expect(stdout).toBe(`installed code-graph 0.1.1 in ${copy("0.1.1")}\n${CHOSEN}${link()}, which leads to ${path.join(theirs, "code-graph")}, is a code-graph you installed, version 0.0.9; tmb leaves it alone and did not link its own 0.1.1\n`);
  // The same, found only by the PATH.
  const elsewhere = path.join(root, "their-bin");
  mkdirSync(elsewhere);
  symlinkSync(path.join(theirs, "code-graph"), path.join(elsewhere, "code-graph"));
  rmSync(link());
  const onPath = await run(["install", "0.1.2"], { env: { PATH: elsewhere } });
  expect(onPath.stdout).toEndWith(`the code-graph on the PATH is another one, ${path.join(elsewhere, "code-graph")}, version 0.0.9; tmb's is 0.1.2. tmb leaves it alone\n`);
});

describe("a call it does not take", () => {
  test.each([["../0.1.1"], ["0.1.1/../x"], ["0.1.1-.."], ["0.1.1-a..b"], ["0.1.1+x"], ["0.1.1\n"], [" 0.1.1"], ["vv0.1.1"], ["0.1"], ["latest"], [""], ["0.1.1?x"]])("%j is no version: nothing is asked for", async (text) => {
    await expect(run(["install", text])).rejects.toThrow("is no code-graph version");
    expect(releases.requests).toEqual([]);
  });

  test.each<[string[], string]>([
    [[], "needs an action: install"],
    [["isntall"], "unrecognized command 'isntall'"],
    [["install", "0.1.1", "0.1.2"], "takes one version, got 2"],
  ])("%j is a usage error", async (args, message) => {
    await expect(run(args)).rejects.toThrow(message);
  });
});
