// tmb init and the tools a repo's languages miss (CODE_GRAPH.md, "Where a language's tool comes
// from"; 2_ONBOARD.md): init asks nothing and reads no input, on a terminal or not
// (trustmybot/tmb#414). It names the tools the repo's languages miss and `tmb tools install`, whose
// run is the yes; it downloads nothing. A language's own toolchain is never offered. init takes only
// the places to look in (code-graph's Rust core downloads a tool itself, and only on an install), so
// each test shows nothing was downloaded by the state folder's tools folder staying absent.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HostAdapter } from "../../../src/adapters/index.ts";
import { openProjectStore, TMB_EVENT_TYPES } from "../../../src/engine/index.ts";
import type { InstallOptions } from "../../../src/engine/graph/index.ts";
import { runInit } from "../../../src/cli/commands/setup.ts";
import { setEnv, restoreEnv } from "../../lib/env.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let state: string;
let userBin: string;
let output: string[];

const HOST: HostAdapter = {
  id: "a",
  name: "Host A",
  command: "host-a",
  reconnectToolServer: "restart the host",
  limits: { canDenyToolCall: true, modelPerRole: true, namesAgentOnToolCall: true, events: TMB_EVENT_TYPES },
  detect: () => ({ installed: true }),
  setup(projectDir) {
    const opened = openProjectStore(projectDir, { create: true });
    if (!opened.ok) throw opened.error;
    opened.store.close();
    return ["wired a"];
  },
  remove: () => [],
  answerHook: () => "",
};

/** A repo of one commit holding the files given. */
function repoWith(files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
    writeFileSync(path.join(project, file), text);
  }
  const git = (...args: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: project, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-q", "-m", "first");
}

const RUST = { "Cargo.toml": '[package]\nname = "orchard"\nversion = "0.1.0"\nedition = "2021"\n', "src/lib.rs": "pub fn pick() -> i32 { 1 }\n" };
const GO = { "go.mod": "module example.com/orchard\n\ngo 1.22\n", "main.go": "package main\n\nfunc main() {}\n" };

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-init-tools-")));
  project = path.join(scratch, "project");
  state = path.join(scratch, "state");
  userBin = path.join(scratch, "user-bin");
  mkdirSync(project);
  mkdirSync(state);
  mkdirSync(userBin);
  output = [];
  // A PATH that holds git alone, and a Cargo home with no rustup copy: no copy of a tool is found.
  const gitOnly = path.join(scratch, "git-only");
  mkdirSync(gitOnly);
  symlinkSync(spawnSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).stdout.trim(), path.join(gitOnly, "git"));
  setEnv("PATH", `${userBin}${path.delimiter}${gitOnly}`);
  setEnv("TMB_STATE_DIR", state);
  setEnv("CARGO_HOME", path.join(scratch, "cargo"));
});

afterEach(() => {
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

/** The places init looks for a tool in: the test's user bin folder and state folder. */
const places = (): InstallOptions => ({ places: { searchPath: userBin, stateDir: state } });

const init = (tools: InstallOptions = places()) => runInit({ projectDir: project, tmbCommand: ["tmb"], adapters: [HOST], supportedHostIds: ["a"], flags: {}, out: (line) => output.push(line), tools });
/** Whether anything was downloaded: an install is the only thing that makes the state folder's tools folder. */
const downloaded = () => existsSync(path.join(state, "tools"));

describe("tmb init and the tools a repo misses", () => {
  test("nothing is downloaded, and the missing tool and the command are named", async () => {
    repoWith(RUST);
    await init();
    expect(downloaded()).toBe(false);
    const said = output.join("\n");
    expect(said).toContain("rust-analyzer");
    expect(said).toContain("`tmb tools install`");
  });

  test("with installs turned off, nothing is downloaded, and init says installs are off", async () => {
    repoWith(RUST);
    writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
    await init();
    expect(downloaded()).toBe(false);
    expect(output.join("\n")).toContain("installs are off");
  });

  test("a language's toolchain is never offered: a Go repo with no `go` downloads nothing", async () => {
    repoWith(GO);
    await init();
    expect(downloaded()).toBe(false);
  });

  test("the missing-language lines come before the next steps, one line per language, and say what falls back and the fix", async () => {
    repoWith({ ...RUST, ...GO });
    await init();
    const next = output.indexOf("tmb is set up for Host A. Next:");
    const lines = (language: string) => output.filter((line) => line.startsWith(`${language}: `));
    expect(next).toBeGreaterThan(-1);
    for (const language of ["rust", "go"]) {
      expect(lines(language)).toHaveLength(1);
      expect(output.indexOf(lines(language)[0]!)).toBeLessThan(next);
      expect(lines(language)[0]).toContain("resolved name-based");
    }
    expect(lines("rust")[0]).toContain("`tmb tools install`");
    expect(lines("go")[0]).toContain("Install go's own toolchain");
  });

  test("a language's own toolchain line does not repeat the 'installs no language' clause", async () => {
    repoWith(GO);
    await init();
    const said = output.join("\n");
    expect(said).not.toContain("installs no language");
    expect(said.match(/name-based/g)).toHaveLength(1);
  });
});
