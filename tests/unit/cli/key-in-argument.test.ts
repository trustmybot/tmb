// A key typed as an argument (trustmybot/tmb#1059): when the command fails on it, neither what tmb
// prints nor any file it writes, the last error kept for `tmb feedback` included, holds it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { INIT_LOG_SHOWN } from "../../../src/adapters/index.ts";
import { CLI, tmbProcesses } from "../../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

// Made up and put together here, so no secret scanner reads one in the file.
const PIECE = "Ab1cAb1c";
const KEY = ["sk", "ant", "Ab1c".repeat(10)].join("-");
/** All small letters, as an action's name is. */
const PLAIN_KEY = ["sk", "abcdefgh".repeat(6)].join("-");

const processes = tmbProcesses("tmb-key-argument-");
const state = path.join(processes.scratch, "state");
const home = path.join(processes.scratch, "home");
const lastError = path.join(state, "feedback", "last-error.json");
let project: string;

beforeAll(() => {
  mkdirSync(home);
  Object.assign(processes.env, { TMB_STATE_DIR: state, HOME: home, USERPROFILE: home, TMB_NO_UPDATE: "1" });
  project = processes.setUpProject("true");
});
afterAll(processes.cleanup);

/** The files of the project, the state folder and the home folder that hold `text`. */
function filesHolding(text: string): string[] {
  return readdirSync(processes.scratch, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => readFileSync(file).includes(text));
}

function expectNowhere(args: string[], piece = PIECE): string {
  const { status, stdout, stderr } = processes.run(args, project);
  // A hook never blocks its host: it says what failed and exits 0.
  if (args[0] !== "hook") expect(status).not.toBe(0);
  expect(stderr).not.toBe("");
  expect(stdout + stderr).not.toContain(piece);
  expect(filesHolding(piece)).toEqual([]);
  return stderr;
}

describe("a key typed as an argument of a command that fails on it", () => {
  test("as an unknown --host is not printed, and the error is kept without it", () => {
    expect(expectNowhere(["init", "--host", KEY])).toContain("tmb: unknown host '<removed>'; tmb supports ");
    expect(JSON.parse(readFileSync(lastError, "utf8"))).toMatchObject({ command: "init", message: expect.stringContaining("unknown host '<removed>'"), stack: expect.stringContaining("<removed>") });
  });

  test("as a word that looks like an action is not kept as the command's name", () => {
    expectNowhere(["mcp", PLAIN_KEY], PLAIN_KEY);
    expect(JSON.parse(readFileSync(lastError, "utf8"))).toMatchObject({ command: "mcp <removed>", message: "mcp takes no arguments, got <removed>" });
  });

  test.each([
    ["init's host", ["init", "--host", KEY]],
    ["a command", [KEY]],
    ["a command's help", ["help", KEY]],
    ["an action", ["task", KEY]],
    ["an action's help", ["task", KEY, "--help"]],
    ["a flag", ["doctor", `--${KEY}`]],
    ["a record's id", ["issue", "show", KEY]],
    ["a repo", ["issue", "list", "--repo", KEY]],
    ["a word too many", ["config", KEY]],
    ["a hook's host", ["hook", "session-start", "--host", KEY]],
    ["a hook's event", ["hook", "session-start", KEY]],
    ["the explanation style", ["explain", KEY]],
    ["a feedback flag", ["feedback", `--${KEY}`]],
    ["a folder to remove", ["remove", KEY]],
    ["a role", ["role", "show", KEY]],
    ["a language", ["tools", "install", KEY]],
  ])("as %s is neither printed nor kept", (_, args) => {
    expectNowhere(args);
  });

  test("the search finds a word typed the same way that is no key", () => {
    const { stderr } = processes.run(["init", "--host", "made-up-host-name"], project);
    expect(stderr).toContain("made-up-host-name");
    expect(filesHolding("made-up-host-name").sort()).toEqual([lastError, path.join(project, INIT_LOG_SHOWN)].sort());
  });

  test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("the search fails on a file it cannot read", () => {
    const unreadable = path.join(home, "unreadable");
    writeFileSync(unreadable, "");
    chmodSync(unreadable, 0o000);
    try {
      expect(() => filesHolding("made-up")).toThrow("EACCES");
    } finally {
      rmSync(unreadable);
    }
  });
});

describe("a push to an address with credentials", () => {
  const SECRET = "made-up-secret";

  let bare: string;

  /** Sets whether a push to the bare repository starts git's maintenance there. */
  function setMaintenance(on: boolean): void {
    for (const key of ["receive.autogc", "maintenance.auto"]) processes.git(bare, "config", key, String(on));
  }

  beforeAll(() => {
    bare = `${project}-bare.git`;
    processes.git(processes.scratch, "init", "-q", "--bare", bare);
    // It would write and remove files there after the push has returned, while filesHolding reads them.
    setMaintenance(false);
  });

  /** Pushes `branch` to `address`, which git reads as a bare repository beside the project, so nothing goes to the network. */
  function push(address: string, branch: string, env: Record<string, string> = {}) {
    return spawnSync("git", ["-c", `url.${bare}.insteadOf=${address}`, "push", address, branch], { cwd: project, env: { ...processes.env, ...env }, encoding: "utf8", timeout: 30_000 });
  }

  test("starts no maintenance in the bare repository, by git's own trace of the commands it runs", () => {
    /** Whether a push of the new branch `name` starts maintenance. */
    function startsMaintenance(name: string): boolean {
      processes.git(project, "branch", name);
      const { status, stderr } = push("https://example.com/o/r.git", name, { GIT_TRACE: "1" });
      expect(status).toBe(0);
      expect(stderr).toContain("git-receive-pack");
      return /git maintenance run/.test(stderr);
    }
    expect(startsMaintenance("traced-off")).toBe(false);

    // In the foreground, so the maintenance this push does start has ended before the next test.
    for (const key of ["maintenance.autoDetach", "gc.autoDetach"]) processes.git(bare, "config", key, "false");
    setMaintenance(true);
    try {
      expect(startsMaintenance("traced-on")).toBe(true);
    } finally {
      setMaintenance(false);
    }
  });

  test.each([
    ["a password", `https://ana:${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    ["a token alone", `https://${SECRET}@example.com/o/r.git`, "https://example.com/o/r.git"],
    ["a password over ssh", `ssh://git:${SECRET}@example.com/o/r.git`, "ssh://git@example.com/o/r.git"],
  ])("with %s leaves them in no row, file or line, refused or taken", (_, address, shown) => {
    const refused = push(address, "main");
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toContain(`tmb refused the push to ${shown}: `);
    processes.git(project, "branch", "-f", "scratch");
    const taken = push(address, "scratch");
    expect(taken.status).toBe(0);
    for (const { stdout, stderr } of [refused, taken]) expect(stdout + stderr).not.toContain(SECRET);
    expect(filesHolding(SECRET)).toEqual([]);
    expect(filesHolding(`"remote":"${shown}"`.replaceAll('"', '\\"')).length).toBeGreaterThan(0);
  });
});

describe("a command that fails on an error of an odd shape", () => {
  test.each([
    ["whose message is an object", "Object.assign(new Error(), { message: { code: 7 } })", "[object Object]"],
    ["with no message", "Object.assign(new Error(), { message: undefined, stack: 7 })", "undefined"],
    ["that is no error and has no text", "Object.create(null)", "an error with no text"],
    ["whose parts cannot be read", "Object.defineProperties(new Error(), { message: { get() { throw 1; } }, stack: { get() { throw 1; } } })", "an error with no text"],
  ])("prints it, keeps it and exits 1: %s", (_, thrown, said) => {
    const preload = path.join(processes.scratch, "throws.ts");
    writeFileSync(preload, `Bun.stdin.text = () => { throw ${thrown}; };\n`);
    const { status, stderr } = spawnSync(process.execPath, ["--preload", preload, CLI, "pre-push", "origin"], { cwd: project, env: processes.env, input: "", encoding: "utf8", timeout: 30_000 });
    expect(stderr).toBe(`tmb: ${said}\n`);
    expect(status).toBe(1);
    expect(JSON.parse(readFileSync(lastError, "utf8"))).toMatchObject({ command: "pre-push origin", message: said });
  });
});
