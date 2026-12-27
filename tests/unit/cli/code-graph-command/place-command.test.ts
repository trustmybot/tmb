// `tmb place-code-graph`, which the installer and an update run: its line, its exit code, and the
// programs that place none.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PlaceCodeGraphCommand } from "../../../../src/cli/commands/place-code-graph.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { CodeGraphReleases } from "../../../lib/code-graph-release.ts";
import { NO_CODE_GRAPH_RELEASES } from "../../../lib/no-code-graph-releases.ts";

setDefaultTimeout(30_000);

let root: string;
let releases: CodeGraphReleases;
beforeEach(() => {
  releases = new CodeGraphReleases("0.1.2");
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-place-")));
  mkdirSync(path.join(root, "bin"));
});
afterEach(() => {
  releases.stop();
  rmSync(root, { recursive: true, force: true });
});

const link = () => path.join(root, "bin", process.platform === "win32" ? "code-graph.cmd" : "code-graph");

/** Runs the command with `args` as the installed program `name`; with `installed` false, as a run from source. */
async function place(name: string, options: { installed?: boolean; env?: Record<string, string>; args?: string[] } = {}) {
  let stdout = "";
  let stderr = "";
  const ports = {
    env: { HOME: root, TMB_STATE_DIR: path.join(root, "state"), ...releases.env(), ...(options.installed === false ? {} : { TMB_UPDATE_FILE: path.join(root, "bin", name) }), ...options.env },
    stdout: { write: (text: string) => ((stdout += text), true) },
    stderr: { write: (text: string) => ((stderr += text), true) },
    platform: process.platform,
    main: "/src/main.ts",
  } as unknown as ProcessPorts;
  const status = await new PlaceCodeGraphCommand(new Runtime(ports), { check: async () => null }).run(options.args ?? []);
  return { status, stdout, stderr };
}

test("puts the command beside the program and says so, then says nothing when it is in place", async () => {
  const first = await place("tmb");
  expect(first).toMatchObject({ status: 0, stderr: "" });
  expect(first.stdout).toContain(`${link()} now runs code-graph 0.1.2`);
  expect(existsSync(link())).toBe(true);
  expect(await place("tmb")).toEqual({ status: 0, stdout: "", stderr: "" });
});

test("with --newest it brings a newer one; when that look fails, it says so on stderr and exits 0", async () => {
  await place("tmb");
  releases.versions.push("0.1.3");
  expect((await place("tmb")).stdout).toBe("");
  expect((await place("tmb", { args: ["--newest"] })).stdout).toContain(`${link()} now runs code-graph 0.1.3`);
  const failed = await place("tmb", { args: ["--newest"], env: { TMB_CODE_GRAPH_RELEASES_URL: NO_CODE_GRAPH_RELEASES } });
  expect(failed).toMatchObject({ status: 0, stdout: "tmb uses code-graph 0.1.3.\n" });
  expect(failed.stderr).toStartWith("could not bring a newer code-graph, so 0.1.3 stays in use: ");
});

test("with none in place, a wrong checksum exits 1 with the reason and links nothing", async () => {
  releases.wrongSums.add("0.1.2");
  const failed = await place("tmb");
  expect(failed).toMatchObject({ status: 1, stdout: "" });
  expect(failed.stderr).toStartWith("checksum mismatch for ");
  expect(existsSync(link())).toBe(false);
});

test("a failure exits 1 with the reason on stderr", async () => {
  writeFileSync(path.join(root, "state"), "a file in the folder's place");
  const failed = await place("tmb");
  expect(failed).toMatchObject({ status: 1, stdout: "" });
  expect(failed.stderr).toMatch(/^could not write .+; check the disk's free space and the folder's permissions, then try again\n$/);
});

test.each<[string, string, Parameters<typeof place>[1]]>([
  ["a run from source", "tmb", { installed: false }],
  ["a kept build", "tmb", { env: { TMB_HANDED_OVER: "1", TMB_INSTALLED_FILE: "/x/tmb" } }],
  ["tmb-local", "tmb-local", {}],
])("%s links none and exits 0", async (_, name, options) => {
  expect((await place(name, options)).status).toBe(0);
  expect(existsSync(link())).toBe(false);
});
