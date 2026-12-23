// `tmb place-code-graph`, which the installer and an update run: its line, its exit code, and the
// programs that place none.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PlaceCodeGraphCommand } from "../../../../src/cli/commands/place-code-graph.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { embeddedCodeGraph } from "./embedded.ts";

setDefaultTimeout(30_000);

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-place-")));
  mkdirSync(path.join(root, "bin"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const link = () => path.join(root, "bin", process.platform === "win32" ? "code-graph.cmd" : "code-graph");

/** Runs the command as the compiled program `name`; with `carries` false, as one that embeds no code-graph. */
async function place(name: string, options: { carries?: boolean; env?: Record<string, string> } = {}) {
  let stdout = "";
  let stderr = "";
  const ports = {
    env: { HOME: root, TMB_STATE_DIR: path.join(root, "state"), TMB_UPDATE_FILE: path.join(root, "bin", name), ...options.env },
    stdout: { write: (text: string) => ((stdout += text), true) },
    stderr: { write: (text: string) => ((stderr += text), true) },
    platform: process.platform,
    main: "/src/main.ts",
  } as unknown as ProcessPorts;
  const embedded = options.carries === false ? null : embeddedCodeGraph(root, "0.2.0", process.platform);
  const status = await new PlaceCodeGraphCommand(new Runtime(ports), { embedded }).run([]);
  return { status, stdout, stderr };
}

test("puts the command beside the program and says so, then says nothing when it is in place", async () => {
  const first = await place("tmb");
  expect(first).toMatchObject({ status: 0, stderr: "" });
  expect(first.stdout).toContain(`${link()} now runs code-graph 0.2.0`);
  expect(existsSync(link())).toBe(true);
  expect(await place("tmb")).toEqual({ status: 0, stdout: "", stderr: "" });
});

test("a failure exits 1 with the reason on stderr", async () => {
  writeFileSync(path.join(root, "state"), "a file in the folder's place");
  const failed = await place("tmb");
  expect(failed).toMatchObject({ status: 1, stdout: "" });
  expect(failed.stderr).toMatch(/^could not write .+; check the disk's free space and the folder's permissions, then try again\n$/);
});

test.each<[string, string, Parameters<typeof place>[1]]>([
  ["a run from source", "tmb", { carries: false }],
  ["a kept build", "tmb", { env: { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/x/tmb" } }],
  ["tmb-local", "tmb-local", {}],
])("%s places none and exits 0", async (_, name, options) => {
  expect((await place(name, options)).status).toBe(0);
  expect(existsSync(link())).toBe(false);
});
