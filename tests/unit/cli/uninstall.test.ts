// `tmb uninstall` (trustmybot/tmb#498): the plan it shows before the yes, the Human gate it runs
// behind, what it deletes, and the deferred delete Windows needs. Every path is a temporary folder.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { UninstallCommand, removeProgram, uninstallPlan, uninstallPlanLines, windowsDeferredDelete } from "../../../src/cli/commands/uninstall.ts";
import { HumanGate } from "../../../src/cli/dispatch/human-gate.ts";
import { type ProcessPorts, Runtime } from "../../../src/cli/program/runtime.ts";
import { humanOnlyStep } from "../../../src/engine/gates/human-only.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

let root: string;
let program: string;
let stateDir: string;
let other: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "tmb-uninstall-"));
  mkdirSync(path.join(root, "bin"));
  program = path.join(root, "bin", "tmb");
  writeFileSync(program, "program");
  other = path.join(root, "bin", "other-tool");
  writeFileSync(other, "keep me");
  stateDir = path.join(root, "state", "tmb");
  mkdirSync(path.join(stateDir, "builds", "1.2.3"), { recursive: true });
  writeFileSync(path.join(stateDir, "builds", "1.2.3", "tmb"), "old build");
  mkdirSync(path.join(stateDir, "code-graph"));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A runtime for a compiled tmb at `program`, or one run from source; `attended` puts a person at the terminal, who answers `answer`. */
function runtimeFor(options: { compiled?: boolean; attended?: boolean; answer?: string; state?: string } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const tty = options.attended ?? true;
  const stream = (lines: string[]) => ({ isTTY: tty, write: (text: string) => (lines.push(text), true) });
  const ports = {
    env: { TMB_STATE_DIR: options.state ?? stateDir, HOME: root, TMB_NO_UPDATE: "1" },
    stdin: { isTTY: tty },
    stdout: stream(out),
    stderr: stream(err),
    cwd: () => root,
    main: options.compiled === false ? "/src/main.ts" : "/$bunfs/root/tmb",
    execPath: program,
    pid: 4242,
    ppid: 1,
    platform: "darwin",
  } as unknown as ProcessPorts;
  const runtime = new Runtime(ports);
  Object.assign(runtime, { openTerminal: () => ({ ask: async (question: string) => (asked.push(question), options.answer ?? "yes"), close: () => {} }) });
  return { runtime, out, err, asked };
}

/** Runs `tmb uninstall` as the command line does: the Human gate, then the command. */
async function uninstall(runtime: Runtime): Promise<number> {
  if (!(await new HumanGate(runtime).allows(["uninstall"]))) return 1;
  return new UninstallCommand(runtime).run([]);
}

describe("tmb uninstall", () => {
  test("is the Human's own step, tmb.uninstall", () => {
    expect(humanOnlyStep(["uninstall"])).toMatchObject({ permission: "tmb.uninstall", command: "tmb uninstall" });
  });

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
    expect(shown).toContain("keeps no list of the projects");
    expect(shown).toMatch(/remove <project-name>/);
    expect(shown).toMatch(/purge <project-name>/);
  });

  test("the plan lists only paths that exist", () => {
    rmSync(stateDir, { recursive: true });
    const found = uninstallPlan(runtimeFor().runtime);
    expect(found).toEqual({ ok: true, plan: { program, stateDir: null, builds: [] } });
    expect(uninstallPlanLines(found.ok ? found.plan : (undefined as never)).join("\n")).not.toContain("state folder");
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
    expect(err.join("")).toContain("does not delete");
    expect(existsSync(program)).toBe(true);
  });

  test("refuses when the running program is a build kept in the state folder", () => {
    const { runtime } = runtimeFor();
    Object.assign(runtime.ports, { execPath: path.join(stateDir, "builds", "1.2.3", "tmb") });
    const found = uninstallPlan(runtime);
    expect(found.ok).toBe(false);
    expect(found.ok ? "" : found.reason).toContain("is a build kept in the state folder");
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

  test("on win32 the program is renamed aside and the plan is started detached; elsewhere it is deleted at once", () => {
    const started: { command: string; args: readonly string[] }[] = [];
    const line = removeProgram(program, "win32", 4242, (command, args) => started.push({ command, args }));
    expect(existsSync(program)).toBe(false);
    expect(existsSync(`${program}.uninstalled-4242`)).toBe(true);
    expect(started).toEqual([{ command: "powershell.exe", args: windowsDeferredDelete(program, 4242).args }]);
    expect(line).toContain("deleted once this tmb exits");

    writeFileSync(program, "program");
    const none: unknown[] = [];
    removeProgram(program, "linux", 4242, () => none.push(1));
    expect(existsSync(program)).toBe(false);
    expect(none).toEqual([]);
  });
});
