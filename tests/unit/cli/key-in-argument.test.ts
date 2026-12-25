// A key typed as an argument (trustmybot/tmb#1059): when the command fails on it, neither what tmb
// prints nor any file it writes, the last error kept for `tmb feedback` included, holds it.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { tmbProcesses } from "../../lib/tmb-processes.ts";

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
    expect(filesHolding("made-up-host-name")).toEqual([lastError]);
  });
});
