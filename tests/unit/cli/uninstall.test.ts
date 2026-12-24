// `tmb uninstall` (trustmybot/tmb#498): the plan it shows before the yes, the Human gate it runs
// behind, what it deletes, and the deferred delete Windows needs. Every path is a temporary folder.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { type Detach, UninstallCommand, removeProgram, uninstallPlan, uninstallPlanLines, windowsDeferredDelete } from "../../../src/cli/commands/uninstall.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { isStateFolderEntry, STATE_FOLDER_ENTRIES, Updater } from "../../../src/cli/updates/index.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { isolateCodexHome } from "../../lib/codex-home.ts";
import { setUpRealHost } from "../../lib/real-host.ts";
import { writeEngineState } from "../../lib/state-writers.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);
isolateCodexHome();

let root: string;
let program: string;
let stateDir: string;
let other: string;

beforeEach(() => {
  // Real, as Bun gives the program's path: macOS's temporary folder is reached through a symlink.
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-uninstall-")));
  mkdirSync(path.join(root, "bin"));
  program = path.join(root, "bin", "tmb");
  writeFileSync(program, "program");
  other = path.join(root, "bin", "other-tool");
  writeFileSync(other, "keep me");
  stateDir = path.join(root, "state", "tmb");
  mkdirSync(path.join(stateDir, "builds", "1.2.3"), { recursive: true });
  writeFileSync(path.join(stateDir, "builds", "1.2.3", "tmb"), "old build");
  mkdirSync(path.join(stateDir, "projects"));
});

afterEach(() => {
  // A test may have made a folder read-only to make a delete fail.
  for (const dir of [root, path.join(root, "bin"), path.join(root, "state")]) if (existsSync(dir)) chmodSync(dir, 0o755);
  rmSync(root, { recursive: true, force: true });
});

/** A runtime for a compiled tmb at `program`, or one run from source; `attended` puts a person at the terminal, who answers `answer`. */
function runtimeFor(options: { compiled?: boolean; attended?: boolean; answer?: string; state?: string; home?: string; platform?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const tty = options.attended ?? true;
  const stream = (lines: string[]) => ({ isTTY: tty, write: (text: string) => (lines.push(text), true) });
  const ports = {
    env: { TMB_STATE_DIR: options.state ?? stateDir, HOME: options.home ?? root, TMB_NO_UPDATE: "1" },
    stdin: { isTTY: tty },
    stdout: stream(out),
    stderr: stream(err),
    cwd: () => root,
    main: options.compiled === false ? "/src/main.ts" : "/$bunfs/root/tmb",
    execPath: program,
    pid: 4242,
    ppid: 1,
    platform: options.platform ?? "darwin",
  } as unknown as ProcessPorts;
  const runtime = new Runtime(ports);
  Object.assign(runtime, { openTerminal: () => ({ ask: async (question: string) => (asked.push(question), options.answer ?? "yes"), close: () => {} }) });
  return { runtime, out, err, asked };
}

/** Runs `tmb uninstall` as the command line does: the Human gate, then the command. */
async function uninstall(runtime: Runtime, start?: Detach): Promise<number> {
  if (!(await new HumanGate(runtime).allows(["uninstall"]))) return 1;
  return new UninstallCommand(runtime, start).run([]);
}

/** The reason uninstallPlan refuses with; fails the test when it does not refuse. */
function refusal(runtime: Runtime): string {
  const found = uninstallPlan(runtime);
  if (found.ok) throw new Error("expected a refusal, got a plan");
  return found.reason;
}

describe("tmb uninstall", () => {
  test("after a typed yes on a terminal it deletes the program, the state folder and its kept builds, and nothing else", async () => {
    const { runtime, asked } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    expect(asked).toHaveLength(1);
    expect(existsSync(program)).toBe(false);
    expect(existsSync(stateDir)).toBe(false);
    expect(existsSync(other)).toBe(true);
    expect(readdirSync(path.join(root, "bin"))).toEqual(["other-tool"]);
    expect(existsSync(path.join(root, "state"))).toBe(true);
  });

  test("before the yes it lists each path it deletes and how a project's wiring is undone", async () => {
    const { runtime, out, asked } = runtimeFor({ answer: "no" });
    await uninstall(runtime);
    const shown = out.join("");
    expect(asked).toHaveLength(1);
    expect(shown).toContain(program);
    expect(shown).toContain(stateDir);
    expect(shown).toContain(path.join(stateDir, "builds", "1.2.3"));
    expect(shown).toContain("Each project wired to this program keeps tmb's files in it and its record");
    expect(shown).toMatch(/remove <project-name>/);
    expect(shown).toMatch(/purge <project-name>/);
  });

  test("the plan lists only paths that exist", () => {
    rmSync(stateDir, { recursive: true });
    const found = uninstallPlan(runtimeFor().runtime);
    expect(found).toEqual({ ok: true, plan: { program, stateDir: null, builds: [], codeGraph: null, wiring: [] } });
    expect(uninstallPlanLines(found.ok ? found.plan : (undefined as never)).join("\n")).not.toContain("state folder");
  });

  /** Puts one project on tmb's shared Codex entry, which runs `command`, beside a config of the Human's; returns the entry's three files. */
  function shareCodexEntry(command: string): string[] {
    const home = process.env.CODEX_HOME!;
    writeFileSync(path.join(home, "config.toml"), 'model = "o3"\n');
    const project = path.join(root, "shared-project");
    mkdirSync(project);
    setUpRealHost("codex", project, [command]);
    return ["config.toml", "hooks.json", "tmb-projects.json"].map((name) => path.join(home, name));
  }

  test("a shared Codex entry that runs this program is named before the yes and taken out, and the rest of the config stays", async () => {
    const [config, hooks, list] = shareCodexEntry(program) as [string, string, string];
    const { runtime, out } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    const shown = out.join("");
    const plan = shown.slice(0, shown.indexOf("Nothing else is deleted"));
    for (const file of [config, hooks, list]) expect(plan).toContain(file);
    expect(readFileSync(config, "utf8")).toBe('model = "o3"\n');
    expect([existsSync(hooks), existsSync(list), existsSync(program)]).toEqual([false, false, false]);
  });

  test("a shared Codex entry that runs another program is neither named nor touched", async () => {
    const files = shareCodexEntry(path.join(root, "bin", "tmb-dev"));
    const before = files.map((file) => readFileSync(file, "utf8"));
    const { runtime, out } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    for (const file of files) expect(out.join("")).not.toContain(file);
    expect(files.map((file) => readFileSync(file, "utf8"))).toEqual(before);
  });

  test("a Codex config it cannot read is named before the yes, and nothing is deleted", async () => {
    const [config] = shareCodexEntry(program) as [string];
    writeFileSync(config, "not = = toml");
    const { runtime, err, asked } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(asked).toEqual([]);
    expect(err.join("")).toContain(`${config} is not valid TOML`);
    expect(existsSync(program)).toBe(true);
  });

  test("refuses without the typed yes, and deletes nothing", async () => {
    const { runtime, err } = runtimeFor({ answer: "y" });
    expect(await uninstall(runtime)).toBe(1);
    expect(err.join("")).toContain("needs yes typed on the terminal");
    expect(existsSync(program)).toBe(true);
    expect(existsSync(stateDir)).toBe(true);
  });

  test("refuses off a terminal, asks nothing, and deletes nothing", async () => {
    const { runtime, err, asked } = runtimeFor({ attended: false });
    expect(await uninstall(runtime)).toBe(1);
    expect(asked).toEqual([]);
    expect(err.join("")).toContain("There is no terminal here");
    expect(existsSync(program)).toBe(true);
    expect(existsSync(stateDir)).toBe(true);
  });

  test("refuses when tmb runs from source, asks nothing, and deletes nothing", async () => {
    const { runtime, err, asked } = runtimeFor({ compiled: false });
    expect(await uninstall(runtime)).toBe(1);
    expect(asked).toEqual([]);
    expect(err.join("")).toContain("runs from source");
    expect(existsSync(stateDir)).toBe(true);
    // The command refuses on its own too, should it ever run without the gate.
    expect(await new UninstallCommand(runtime).run([])).toBe(1);
    expect(existsSync(stateDir)).toBe(true);
  });

  test("refuses a state folder that is the home folder", async () => {
    const { runtime, err } = runtimeFor({ state: root });
    expect(await uninstall(runtime)).toBe(1);
    expect(err.join("")).toContain("is the home folder, which tmb never deletes");
    expect(existsSync(program)).toBe(true);
  });

  test("refuses a state folder that is a regular file, before the yes, and deletes nothing", async () => {
    const file = path.join(root, ".bashrc");
    writeFileSync(file, "keep me");
    const { runtime, err, asked } = runtimeFor({ state: file });
    expect(await uninstall(runtime)).toBe(1);
    expect(err.join("")).toContain("is a file, not a folder");
    expect(asked).toEqual([]);
    expect(existsSync(file)).toBe(true);
    expect(existsSync(program)).toBe(true);
  });

  test("a state folder that is the program's own folder is refused naming the path once", () => {
    const { runtime } = runtimeFor({ state: path.join(root, "bin") });
    const reason = refusal(runtime);
    expect(reason).toContain(`the state folder ${path.join(root, "bin")} is the program's own folder`);
    expect(reason.split(path.join(root, "bin")).length - 1).toBe(1);
  });

  test("refuses when the running program is a build kept in the state folder", () => {
    const { runtime } = runtimeFor();
    Object.assign(runtime.ports, { execPath: path.join(stateDir, "builds", "1.2.3", "tmb") });
    const found = uninstallPlan(runtime);
    expect(found.ok).toBe(false);
    expect(found.ok ? "" : found.reason).toContain("is a build kept in the state folder");
  });
});

describe.skipIf(process.platform === "win32")("the code-graph command", () => {
  const link = () => path.join(root, "bin", "code-graph");

  /** Puts a copy of code-graph `version` in the state folder `state`; returns its binary. */
  function copyIn(state: string, version: string): string {
    const binary = path.join(state, "code-graph", version, "code-graph");
    mkdirSync(path.dirname(binary), { recursive: true });
    writeFileSync(binary, version);
    return binary;
  }

  /** Another tmb program's state folder, where the runtime's environment has them. */
  const devState = () => path.join(root, ".local", "state", "tmb-dev");

  test("this program's own link is listed before the yes and deleted", async () => {
    symlinkSync(copyIn(stateDir, "0.2.0"), link());
    const { runtime, out } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    expect(out[0]).toContain("tmb uninstall deletes:");
    expect(out.join("")).toContain(`  ${link()} (the code-graph command it installed)`);
    expect(out.join("")).toContain(`Deleted ${link()}.`);
    expect(readdirSync(path.join(root, "bin"))).toEqual(["other-tool"]);
  });

  test("it is handed to another tmb program's copy, and the plan says to which", async () => {
    symlinkSync(copyIn(stateDir, "0.2.0"), link());
    const devs = copyIn(devState(), "0.1.0");
    const { runtime, out } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    expect(out.join("")).toContain(`It hands ${link()} to tmb-dev, whose code-graph 0.1.0 it then runs.`);
    expect(out.join("")).not.toContain(`  ${link()} (the code-graph`);
    expect(realpathSync(link())).toBe(devs);
    expect(existsSync(stateDir)).toBe(false);
  });

  test.each([["another tmb program's", () => copyIn(devState(), "0.3.0")], ["the user's", () => other]])("%s is neither listed nor touched", async (_, make) => {
    const target = make();
    symlinkSync(target, link());
    const { runtime, out } = runtimeFor();
    expect(await uninstall(runtime)).toBe(0);
    expect(out.join("")).not.toContain(link());
    expect(realpathSync(link())).toBe(target);
  });

  test("a link that cannot be deleted is reported with the rest, and the state folder still goes", async () => {
    symlinkSync(copyIn(stateDir, "0.2.0"), link());
    chmodSync(path.join(root, "bin"), 0o555);
    const { runtime, err } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(err.join("")).toContain(`  ${link()} (the code-graph command): `);
    expect(existsSync(stateDir)).toBe(false);
  });
});

describe("only tmb's own state folder is deleted", () => {
  test("a state folder holding a folder tmb does not write, such as a project, is refused before the yes, naming it, and nothing is deleted", async () => {
    mkdirSync(path.join(stateDir, "my-project", "src"), { recursive: true });
    writeFileSync(path.join(stateDir, "notes.txt"), "mine");
    const { runtime, err, asked } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(asked).toEqual([]);
    expect(err.join("")).toContain("holds my-project, notes.txt, which tmb does not write there");
    expect(existsSync(program)).toBe(true);
    expect(existsSync(path.join(stateDir, "my-project", "src"))).toBe(true);
    // The command refuses on its own too, should it ever run without the gate.
    expect(await new UninstallCommand(runtime).run([])).toBe(1);
    expect(existsSync(path.join(stateDir, "my-project"))).toBe(true);
  });

  test("every entry tmb writes there is accepted, as is an empty state folder", () => {
    for (const name of STATE_FOLDER_ENTRIES) mkdirSync(path.join(stateDir, name), { recursive: true });
    writeFileSync(path.join(stateDir, "last-check.json.4242.tmp"), "");
    writeFileSync(path.join(stateDir, "tmb-darwin-arm64.4242.tmp"), "");
    expect(uninstallPlan(runtimeFor().runtime).ok).toBe(true);
    rmSync(stateDir, { recursive: true });
    mkdirSync(stateDir);
    expect(uninstallPlan(runtimeFor().runtime)).toEqual({ ok: true, plan: { program, stateDir, builds: [], codeGraph: null, wiring: [] } });
  });

  // code-graph writes these from its native code, which the source scan below cannot read.
  test("a state folder holding what code-graph or a crash leaves there is not refused, and an unknown entry beside it still is", () => {
    mkdirSync(path.join(stateDir, "tools"));
    writeFileSync(path.join(stateDir, "tools.json"), "{}");
    mkdirSync(path.join(stateDir, "scratch"));
    // And what a crash while it took over the updater's lock leaves.
    writeFileSync(path.join(stateDir, "update.lock.takeover"), "");
    expect(uninstallPlan(runtimeFor().runtime).ok).toBe(true);
    writeFileSync(path.join(stateDir, "notes.txt"), "mine");
    expect(refusal(runtimeFor().runtime)).toContain("holds notes.txt, which tmb does not write there");
  });

  test("tmb's writers put into a state folder only entries in STATE_FOLDER_ENTRIES", () => {
    const state = path.join(root, "written");
    new Updater({ version: "1.2.3", target: null, stateDir: state, releasesUrl: "http://127.0.0.1:9", releasesApi: "http://127.0.0.1:9", enabled: true }).startSession(root, 4242);
    writeEngineState(state);
    const written = readdirSync(state).sort();
    expect(written).toEqual(["explanation.json", "feedback", "feedback.json", "projects", "sessions"]);
    expect(written.filter((name) => !isStateFolderEntry(name))).toEqual([]);
  });

  test("every name the source joins onto a state folder is in STATE_FOLDER_ENTRIES", () => {
    const named = stateFolderNamesInSource(path.join(import.meta.dir, "..", "..", "..", "src"));
    // The scan must still see the writers it was written against, or it proves nothing.
    for (const known of ["builds", "sessions", "projects", "staged", "staged.json", "update.lock", "check.json", "last-check.json", "feedback", "feedback.json", "explanation.json"]) {
      expect(named).toContain(known);
    }
    expect(named.filter((name) => !isStateFolderEntry(name))).toEqual([]);
  });
});

/**
 * The literal names the source joins onto a state folder: the updater's `this.file("…")`, and
 * `path.join(<…stateDir…>, "…" or NAME)` anywhere, a NAME read from its `const NAME = "…"` in the same file.
 */
function stateFolderNamesInSource(dir: string): string[] {
  const names = new Set<string>();
  const joined = /path\.join\(\s*(?:[\w.]*stateDir|programStateDir\((?:[^()]|\([^()]*\))*\))\s*,\s*(?:["'`]([^"'`$]+)["'`]|([A-Z][A-Z0-9_]*))\s*[,)]/g;
  for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    const text = readFileSync(path.join(dir, file), "utf8");
    for (const match of text.matchAll(joined)) {
      if (match[1] !== undefined) names.add(match[1]);
      else {
        const value = new RegExp(`const ${match[2]}\\b[^=]*=\\s*["']([^"']+)["']`).exec(text)?.[1];
        names.add(value ?? `unresolved constant ${match[2]} in ${file}`);
      }
    }
    if (file.endsWith(path.join("updates", "updater.ts"))) for (const match of text.matchAll(/this\.file\(\s*["'`]([^"'`$]+)["'`]/g)) names.add(match[1]!);
  }
  return [...names].sort();
}

describe("the guards compare real paths", () => {
  test("a home reached through a symlink is still refused as the state folder", () => {
    const linkedHome = path.join(root, "linked-home");
    symlinkSync(root, linkedHome);
    expect(refusal(runtimeFor({ state: root, home: linkedHome }).runtime)).toContain("is the home folder, which tmb never deletes");
    expect(refusal(runtimeFor({ state: linkedHome, home: root }).runtime)).toContain("is the home folder, which tmb never deletes");
  });

  test("~/.local named through a symlinked home is refused as the bin folder's parent", () => {
    const local = path.join(root, ".local");
    mkdirSync(path.join(local, "bin"), { recursive: true });
    const installed = path.join(local, "bin", "tmb");
    writeFileSync(installed, "program");
    const linkedHome = path.join(root, "linked-home");
    symlinkSync(root, linkedHome);
    const { runtime } = runtimeFor({ state: path.join(linkedHome, ".local"), home: linkedHome });
    Object.assign(runtime.ports, { execPath: installed });
    expect(refusal(runtime)).toContain(`holds the program's own folder ${path.join(local, "bin")}`);
    expect(existsSync(installed)).toBe(true);
  });
});

describe("each refusal states its own reason and fix", () => {
  test("a state folder holding the bin folder says so, not to run another program's uninstall", () => {
    const reason = refusal(runtimeFor({ state: root, home: path.join(root, "elsewhere") }).runtime);
    expect(reason).toContain(`the state folder ${root} holds the program's own folder ${path.join(root, "bin")}`);
    expect(reason).toContain("point TMB_STATE_DIR at a folder of tmb's own");
    expect(reason).not.toContain("installed program");
  });

  test("a kept build says it is not an installed program, and what to do when none is left", () => {
    const { runtime } = runtimeFor();
    Object.assign(runtime.ports, { execPath: path.join(stateDir, "builds", "1.2.3", "tmb") });
    const reason = refusal(runtime);
    expect(reason).toContain("not an installed program");
    expect(reason).toContain(`delete ${stateDir} by hand when no installed program is left`);
  });

  test("a kept build in use by a running session is refused before the yes: end those sessions first", async () => {
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, project: "/work/shop", build: "1.2.3" }));
    const { runtime, err, asked } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(asked).toEqual([]);
    expect(err.join("")).toContain(`1.2.3 by session ${process.pid} in /work/shop`);
    expect(err.join("")).toContain("end those sessions first");
    expect(existsSync(program)).toBe(true);
    expect(existsSync(path.join(stateDir, "builds", "1.2.3"))).toBe(true);
  });

  test("a session that has ended does not hold its build", () => {
    mkdirSync(path.join(stateDir, "sessions"));
    writeFileSync(path.join(stateDir, "sessions", "999999.json"), JSON.stringify({ pid: 2 ** 22 + 7, project: "/work/shop", build: "1.2.3" }));
    expect(uninstallPlan(runtimeFor().runtime).ok).toBe(true);
  });
});

describe("a failure deleting one path does not stop the other", () => {
  test("the program goes first; a state folder that cannot be deleted is reported as left, and the exit is 1", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    chmodSync(path.join(root, "state"), 0o555);
    const { runtime, out, err } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(existsSync(program)).toBe(false);
    expect(out.join("")).toContain(`Deleted ${program}.`);
    expect(existsSync(stateDir)).toBe(true);
    expect(err.join("")).toContain("could not delete everything; still on disk:");
    expect(err.join("")).toContain(`${stateDir} (the state folder, perhaps in part)`);
  });

  test("a program that cannot be deleted is reported as left; the state folder is still deleted, and the exit is 1", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    chmodSync(path.join(root, "bin"), 0o555);
    const { runtime, out, err } = runtimeFor();
    expect(await uninstall(runtime)).toBe(1);
    expect(existsSync(program)).toBe(true);
    expect(existsSync(stateDir)).toBe(false);
    expect(out.join("")).toContain(`Deleted ${stateDir}.`);
    expect(err.join("")).toContain(`${program} (the program):`);
  });
});

describe("Windows removes the running .exe by a deferred delete", () => {
  test("the plan renames it aside and starts a hidden PowerShell that waits for this process, then deletes the renamed file", () => {
    const plan = windowsDeferredDelete("C:\\Users\\o'neil\\.local\\bin\\tmb.exe", 4242);
    expect(plan.aside).toBe("C:\\Users\\o'neil\\.local\\bin\\tmb.exe.uninstalled-4242");
    expect(plan.command).toBe("powershell.exe");
    expect(plan.args.slice(0, -1)).toEqual(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command"]);
    expect(plan.args.at(-1)).toBe("Wait-Process -Id 4242 -ErrorAction SilentlyContinue; Remove-Item -LiteralPath 'C:\\Users\\o''neil\\.local\\bin\\tmb.exe.uninstalled-4242' -Force");
  });

  test("on win32 the program is renamed aside and the plan is started detached; elsewhere it is deleted at once", async () => {
    const started: { command: string; args: readonly string[] }[] = [];
    const line = await removeProgram(program, "win32", 4242, async (command, args) => (started.push({ command, args }), null));
    expect(existsSync(program)).toBe(false);
    expect(existsSync(`${program}.uninstalled-4242`)).toBe(true);
    expect(started).toEqual([{ command: "powershell.exe", args: windowsDeferredDelete(program, 4242).args }]);
    expect(line).toContain("deleted once this tmb exits");

    writeFileSync(program, "program");
    const none: unknown[] = [];
    await removeProgram(program, "linux", 4242, async () => (none.push(1), null));
    expect(existsSync(program)).toBe(false);
    expect(none).toEqual([]);
  });

  test("when PowerShell cannot start, the program is renamed back and the failure is reported", async () => {
    const cannotStart: Detach = async () => new Error("Executable not found in $PATH: \"powershell.exe\"");
    await expect(removeProgram(program, "win32", 4242, cannotStart)).rejects.toThrow(/PowerShell could not start.*Executable not found.*put back/);
    expect(readFileSync(program, "utf8")).toBe("program");
    expect(existsSync(`${program}.uninstalled-4242`)).toBe(false);
  });

  test("the uninstall then exits 1, names the program as left, and still deletes the state folder", async () => {
    const { runtime, err } = runtimeFor({ platform: "win32" });
    expect(await uninstall(runtime, async () => new Error("spawn powershell.exe ENOENT"))).toBe(1);
    expect(readFileSync(program, "utf8")).toBe("program");
    expect(existsSync(stateDir)).toBe(false);
    expect(err.join("")).toContain(`${program} (the program): PowerShell could not start to delete it (spawn powershell.exe ENOENT)`);
  });

  test("the real spawn reports a program that cannot start instead of crashing", async () => {
    const { runtime, err } = runtimeFor({ platform: "win32" });
    // No PowerShell named so exists: the default Detach must hear the spawn's error event.
    const plan = windowsDeferredDelete(program, 4242);
    expect(plan.command).toBe("powershell.exe");
    if (Bun.which("powershell.exe") !== null) return;
    expect(await uninstall(runtime)).toBe(1);
    expect(readFileSync(program, "utf8")).toBe("program");
    expect(err.join("")).toContain("PowerShell could not start");
  });
});
