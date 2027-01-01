import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BotobCommand } from "../../../../src/cli/commands/botob.ts";
import type { BotobUpdatePorts } from "../../../../src/cli/program/index.ts";
import { type ProcessPorts, Runtime } from "../../../../src/cli/program/runtime.ts";
import { type SharedBotobOptions, type SharedBotobOutcome, Updater, type UpdaterOptions } from "../../../../src/cli/updates/index.ts";
import { openRecord } from "../../../lib/record.ts";
import { capabilitiesAnswer, machHeader, runtimeAnswer } from "../../../lib/shared-btb.ts";

setDefaultTimeout(30_000);

const OLD = "0.1.0-dev.21.gh21";
const NEW = "0.1.0-dev.22.gh22";
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-botob-install-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function fixture({ env = {}, outcome = { status: "installed", version: NEW }, compiled = true, platform = "darwin", channel = "dev", attended = false }: {
  env?: NodeJS.ProcessEnv; outcome?: SharedBotobOutcome; compiled?: boolean; platform?: NodeJS.Platform; channel?: "dev" | "rc"; attended?: boolean;
} = {}) {
  const stateDir = path.join(root, "state");
  const out: string[] = [];
  const err: string[] = [];
  const requests: SharedBotobOptions[] = [];
  const install: UpdaterOptions = {
    version: "1.0.0-dev.1", target: path.join(root, "tmb-dev"), stateDir, releasesUrl: "https://unused.example",
    releasesApi: "https://unused.example", enabled: true, program: { name: "tmb-dev", channel },
  };
  class FixtureRuntime extends Runtime {
    override updaterOptions() { return install; }
    override updater() { return new Updater(install); }
  }
  const runtime = new FixtureRuntime({
    env: { HOME: root, ...env },
    stdin: { isTTY: attended },
    stdout: { isTTY: attended, write: (value: string) => out.push(value) },
    stderr: { write: (value: string) => err.push(value) },
    execPath: install.target, cwd: () => root, platform, main: compiled ? "/$bunfs/root/tmb" : "/src/main.ts",
  } as unknown as ProcessPorts);
  const grants: string[] = [];
  const setup: BotobUpdatePorts["setup"] = {
    foreground: () => true,
    runtimePorts: { platform: "darwin", arch: "arm64", probe: (_, [operation]) => Buffer.from(JSON.stringify(operation === "runtime" ? runtimeAnswer() : capabilitiesAnswer())) },
    helper: () => path.join(root, "helper"),
    grant: (_, args) => (grants.push(args[0]!), true),
  };
  const command = new BotobCommand(runtime, { update: async (request) => (requests.push(request), outcome), setup });
  return { grants, stateDir, requests, command, run: (...args: string[]) => command.run(args), said: () => ({ out: out.join(""), err: err.join("") }) };
}

test.each<[SharedBotobOutcome, string]>([
  [{ status: "installed", version: NEW }, `Installed BoToB ${NEW} at ~/.local/bin/btb.\n`],
  [{ status: "installed", version: NEW, from: OLD }, `Installed BoToB ${NEW} at ~/.local/bin/btb, in place of ${OLD}.\n`],
  [{ status: "updated", version: NEW, from: OLD }, `Updated BoToB from ${OLD} to ${NEW}.\n`],
  [{ status: "current", version: NEW }, `BoToB ${NEW} is up to date.\n`],
])("installs or updates the shared program and says so in one line: %j", async (outcome, line) => {
  const install = fixture({ outcome });
  expect(await install.run("install")).toBe(0);
  expect(install.said()).toEqual({ out: line, err: "" });
  expect(install.requests).toEqual([expect.objectContaining({
    stateRoot: path.join(install.stateDir, "botob-releases"), botobHome: path.join(root, ".btb"), channel: "dev", platform: "darwin", checkOnly: false,
  })]);
});

test.each<[string, SharedBotobOutcome, boolean]>([
  ["an install", { status: "installed", version: NEW }, true],
  ["an update", { status: "updated", version: NEW, from: OLD }, true],
  ["a run that changed nothing", { status: "current", version: NEW }, false],
])("after %s it names another btb that the PATH finds first: %j", async (_, outcome, isNamed) => {
  const shared = path.join(root, ".local", "bin");
  const cargo = path.join(root, ".cargo", "bin");
  for (const folder of [shared, cargo]) {
    mkdirSync(folder, { recursive: true, mode: 0o755 });
    writeFileSync(path.join(folder, "btb"), machHeader("arm64"), { mode: 0o755 });
  }
  const first = fixture({ outcome, env: { PATH: [shared, cargo].join(path.delimiter) } });
  expect(await first.run("install")).toBe(0);
  expect(first.said().out).not.toContain(cargo);

  const second = fixture({ outcome, env: { PATH: [cargo, shared].join(path.delimiter) } });
  expect(await second.run("install")).toBe(0);
  const other = path.join(cargo, "btb");
  const line = `But the first \`btb\` on the PATH is another file, \`${other}\`: commands typed as \`btb\`, and the servers they start, use that one and not tmb's \`~/.local/bin/btb\`. To settle it, put \`~/.local/bin\` before \`${cargo}\` on the PATH, or remove \`${other}\` if you no longer need it.\n`;
  expect(second.said()).toEqual({ out: first.said().out + (isNamed ? line : ""), err: "" });
});

test("fails with the reason of a BoToB problem", async () => {
  const install = fixture({ outcome: { status: "problem", code: "gh_signed_out", passes: true, reason: "Run `gh auth login`." } });
  expect(await install.run("install")).toBe(1);
  expect(install.said()).toEqual({ out: "", err: "Could not install or update BoToB: Run `gh auth login`.\n" });
});

test.each<[string, Parameters<typeof fixture>[0], string]>([
  ["updates turned off", { env: { TMB_NO_UPDATE: "1" } }, "TMB_NO_UPDATE"],
  ["BoToB turned off", { env: { TMB_NO_BOTOB_INSTALL: "1" } }, "TMB_NO_BOTOB_INSTALL"],
  ["a role's own process", { env: { TMB_START_ID: "role" } }, "role"],
  ["a run from source", { compiled: false }, "installed, updatable tmb-dev"],
  ["another system", { platform: "linux" }, "macOS"],
  ["another channel", { channel: "rc" }, "tmb-dev"],
])("with %s it says why and changes nothing", async (_, options, why) => {
  const install = fixture(options);
  expect(await install.run("install")).toBe(1);
  expect(install.said()).toEqual({ out: "", err: expect.stringContaining(why) });
  expect(install.requests).toEqual([]);
  expect(existsSync(install.stateDir)).toBe(false);
});

test("a data folder of another setup is refused with its fix, before anything runs", async () => {
  const install = fixture();
  const other = path.join(root, "other");
  mkdirSync(path.join(install.stateDir, "botob-releases"), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(install.stateDir, "botob-releases", "botob-home.json"), JSON.stringify({ botobHome: other }), { mode: 0o600 });
  expect(await install.run("install")).toBe(1);
  const { err } = install.said();
  expect(err).toContain(`set BTB_HOME to ${JSON.stringify(other)}`);
  expect(install.requests).toEqual([]);
});

test("a version is not taken, as BoToB always moves to its newest release", async () => {
  const install = fixture();
  for (const args of [[OLD], ["v" + OLD], [OLD, NEW]]) {
    await expect(install.run("install", ...args)).rejects.toMatchObject({ name: "UsageError", message: expect.stringContaining("newest release") });
  }
  expect(install.requests).toEqual([]);
  expect(install.command.usage()).not.toContain("version>");
});

test.each([
  ["typed in a terminal asks for the enrollment though wake_from names nobody", true, ["enrollment-authorize"]],
  ["that tmb starts itself, without a terminal, asks for nothing", false, []],
])("in a project, an install %s", async (_, attended, grants) => {
  openRecord({}, root).close();
  mkdirSync(path.join(root, ".local", "bin"), { recursive: true, mode: 0o755 });
  writeFileSync(path.join(root, ".local", "bin", "btb"), machHeader("arm64"), { mode: 0o755 });
  mkdirSync(path.join(root, "state", "botob-releases"), { recursive: true, mode: 0o700 });
  const install = fixture({ attended });
  expect(await install.run("install")).toBe(0);
  expect(install.grants).toEqual([...grants]);
  expect(install.said().err).toBe("");
});
