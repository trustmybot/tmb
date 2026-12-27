// tmb init and the tools a repo's languages miss (CODE_GRAPH.md, "Where a language's tool comes
// from"; 2_ONBOARD.md): init asks nothing and reads no input, on a terminal or not
// (trustmybot/tmb#414). It names the tools the repo's languages miss and `tmb tools install`, whose
// run is the yes; it downloads nothing. A language's own toolchain is never offered. init takes only
// the places to look in. Its build installs a language's missing tool itself (code-graph's `installTools`),
// so each test runs with installs turned off in the state folder's tools.json, or with the tool found,
// and shows nothing was downloaded by the state folder's tools folder staying absent.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInit, type SetupOptions } from "../../../src/cli/commands/setup.ts";
import { setEnv, restoreEnv } from "../../lib/env.ts";
import { standInForBuild } from "../../lib/graph-build.ts";
import { initLogLines } from "../../lib/init-log.ts";
import { HOST } from "../../lib/workspace.ts";

setDefaultTimeout(30_000);

let scratch: string;
let project: string;
let state: string;
let userBin: string;
let output: string[];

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
  // Installs off: init's build asks to install, and must download nothing in a test.
  writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: false }));
});

afterEach(() => {
  restoreEnv();
  rmSync(scratch, { recursive: true, force: true });
});

/** The places init looks for a tool in: the test's user bin folder and state folder. */
const places = (): SetupOptions["tools"] => ({ places: { searchPath: userBin, stateDir: state } });

async function init(tools: SetupOptions["tools"] = places(), startGraphBuild?: SetupOptions["startGraphBuild"]): Promise<void> {
  await runInit({ projectDir: project, tmbCommand: ["tmb"], adapters: [HOST], supportedHostIds: ["a"], flags: {}, out: () => {}, tools, startGraphBuild });
  output = initLogLines(project);
}
/** Whether anything was downloaded: an install is the only thing that makes the state folder's tools folder. */
const downloaded = () => existsSync(path.join(state, "tools"));

describe("tmb init and the tools a repo misses", () => {
  test("nothing is downloaded, and the missing tool is named", async () => {
    repoWith(RUST);
    await init();
    expect(downloaded()).toBe(false);
    expect(output.join("\n")).toContain("rust-analyzer");
  });

  test("init's build asks to install the tools its languages miss", async () => {
    repoWith(RUST);
    const build = standInForBuild();
    try {
      await init();
    } finally {
      build.restore();
    }
    expect(build.installAsked.length).toBeGreaterThan(0);
    for (const asked of build.installAsked) expect(asked).toBe(true);
  });

  test("a tool the machine has is not offered: no line names it or `tools install`", async () => {
    repoWith(RUST);
    // A copy on the user's PATH that answers a version code-graph supports; the find order keeps it, so no build installs one.
    writeFileSync(path.join(userBin, "rust-analyzer"), "#!/bin/sh\necho 'rust-analyzer 1.93.0 (abcdef0123 2026-01-05)'\n", { mode: 0o755 });
    await init();
    expect(output.join("\n")).not.toContain("tools install");
    expect(output.filter((line) => line.startsWith("rust: "))).toEqual([]);
  });

  test("with installs turned off, nothing is downloaded, and init says installs are off", async () => {
    repoWith(RUST);
    await init();
    expect(downloaded()).toBe(false);
    expect(output.join("\n")).toContain("installs are off");
  });

  test("a tool the build installed is named in one line", async () => {
    repoWith(RUST);
    rmSync(path.join(state, "tools.json"));
    // The build's install, without a download: a copy the find order then finds.
    const build = standInForBuild({
      install: () => writeFileSync(path.join(userBin, "rust-analyzer"), "#!/bin/sh\necho 'rust-analyzer 1.93.0 (abcdef0123 2026-01-05)'\n", { mode: 0o755 }),
    });
    try {
      await init();
    } finally {
      build.restore();
    }
    expect(output.filter((line) => line.startsWith("Installed "))).toEqual(["Installed rust-analyzer, a language tool the code graph uses."]);
  });

  test("with installs off, a missing tool's line is one sentence with one fix", async () => {
    repoWith(RUST);
    await init();
    expect(output.filter((line) => line.startsWith("rust: "))).toEqual(["rust: rust-analyzer is missing, so its calls are resolved name-based; installs are off on this machine, so install rust-analyzer yourself."]);
    expect(output.join("\n")).not.toContain("tools install");
    expect(output.filter((line) => line.startsWith("Installed "))).toEqual([]);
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
    expect(lines("rust")[0]).toContain("installs are off");
    expect(lines("go")[0]).toContain("Install go's own toolchain");
  });

  test.each([
    ["not installed yet", null],
    ["whose install failed", "rust-analyzer is missing: the build's install failed: it could not be downloaded; `tmb tools install` installs it"],
  ])("with installs on, the line for a tool %s gives the `tools install` advice once", async (_, why) => {
    repoWith(RUST);
    writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: true }));
    // The build's install is left out, so the test downloads nothing.
    const build = standInForBuild({ offerWhy: why });
    try {
      await init();
    } finally {
      build.restore();
    }
    const [line, ...rest] = output.filter((each) => each.startsWith("rust: "));
    expect(rest).toEqual([]);
    expect(line?.match(/tools install/g)).toHaveLength(1);
    if (why !== null) expect(line).toContain("the build's install failed: it could not be downloaded; ");
  });

  test("a tool the background build installs gets no `tools install` advice, and a language's own toolchain is still named", async () => {
    repoWith({ ...RUST, ...GO });
    const build = standInForBuild();
    try {
      await init();
      output = [];
      writeFileSync(path.join(state, "tools.json"), JSON.stringify({ install: true }));
      repoWith({ "src/more.rs": "pub fn more() {}\n" });
      // A background process that has not built anything yet.
      await init(places(), () => process.pid);
    } finally {
      build.restore();
    }
    expect(output.join("\n")).toContain("Updating the code graph in the background");
    expect(output.join("\n")).not.toContain("tools install");
    expect(output.filter((line) => line.startsWith("go: "))).toHaveLength(1);
  });

  test("a language's own toolchain line does not repeat the 'installs no language' clause", async () => {
    repoWith(GO);
    await init();
    const said = output.join("\n");
    expect(said).not.toContain("installs no language");
    expect(said.match(/name-based/g)).toHaveLength(1);
  });

  test("one missing TypeScript compiler is one line for its languages, and one more says nothing can run it", async () => {
    repoWith({ "a.ts": "export const a = 1;\n", "b.js": "export const b = 2;\n" });
    await init();
    const lines = output.filter((line) => line.startsWith("typescript and javascript: ") || line.startsWith("javascript and typescript: "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain("installs are off");
    expect(lines[1]).toContain("no `node` or `bun` on PATH to run the TypeScript compiler");
    expect(lines[1]).toContain("Install Node.js or Bun; the next lookup of the code graph then rebuilds it");
  });
});
