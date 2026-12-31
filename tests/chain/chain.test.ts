// The check after every step that tmb's printed commands name the program that runs (trustmybot/tmb#268),
// and the end check's decision to skip its feature-branch checks.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, type Mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Checks, plainCommands, sessionStepsRan } from "./chain.ts";
import { openState, saveState } from "./states.ts";
import { endCheck } from "./steps/end.ts";
import { NO_MODEL_STEPS } from "./steps/no-model.ts";
import { SESSION_STEPS } from "./steps/session.ts";
import { SETUP_STEPS } from "./steps/setup.ts";
import { World } from "./world.ts";

setDefaultTimeout(30_000);

const STEPS = [...SETUP_STEPS, ...SESSION_STEPS, ...NO_MODEL_STEPS, endCheck];
const SETUP = SETUP_STEPS.map((step) => step.n);
const SESSION = SESSION_STEPS.map((step) => step.n);

// The end check prints its checks; the tests read what it printed.
let printed: Mock<typeof console.log>;
beforeEach(() => {
  printed = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => printed.mockRestore());

test("a printed plain `tmb <command>` is found; tmb-dev, a path and the product's name are not", () => {
  const world = new World(mkdtempSync(path.join(tmpdir(), "chain-plain-")));
  world.printed.push(
    { run: "tmb-dev doctor", text: "fix: run tmb-dev init in the project folder\nthe binary is ~/.local/bin/tmb --version\ntmb is not set up here" },
    { run: "git push", text: "remote: refused; run tmb feature waive F1 in your terminal" },
    { run: "tool task_start", text: "start with tmb --help" },
  );
  expect(plainCommands(world)).toEqual(["git push: remote: refused; run tmb feature waive F1 in your terminal", "tool task_start: start with tmb --help"]);
  expect(world.printed).toEqual([]);
  expect(plainCommands(world)).toEqual([]);
});

test("the session steps are the steps that use the model", () => {
  expect(SESSION.length).toBeGreaterThan(0);
  expect(STEPS.filter((step) => step.model).map((step) => step.n)).toEqual(SESSION);
});

test("no session step ran: only the steps without the model", () => {
  expect(sessionStepsRan([], STEPS)).toBe(false);
  expect(sessionStepsRan(STEPS.filter((step) => !step.model).map((step) => step.n), STEPS)).toBe(false);
});

test("a session step ran in this run", () => {
  expect(sessionStepsRan([...SETUP, SESSION[0]!], STEPS)).toBe(true);
});

test("the session steps ran only in the saved state the run opened, as --from 17 or --only 17 opens it", () => {
  const work = mkdtempSync(path.join(tmpdir(), "chain-ran-"));
  for (const part of ["home", "todo", "remotes"]) mkdirSync(path.join(work, part));
  const states = path.join(work, "states");
  const before = STEPS.filter((step) => step.n < endCheck.n).map((step) => step.n);
  saveState(work, states, endCheck, "0.1.0-dev.1", before);
  expect(sessionStepsRan(openState(work, states, endCheck.n).ran, STEPS)).toBe(true);
  saveState(work, states, endCheck, "0.1.0-dev.1", SETUP);
  expect(sessionStepsRan(openState(work, states, endCheck.n).ran, STEPS)).toBe(false);
});

/** A world whose record holds only feature branches, each in api and abandoned. */
function worldWithAbandonedFeatures(): World {
  const world = new World(mkdtempSync(path.join(tmpdir(), "chain-end-")));
  mkdirSync(path.join(world.project, ".tmb"), { recursive: true });
  const db = new Database(path.join(world.project, ".tmb", "trajectory.db"));
  db.run("CREATE TABLE repos (id TEXT, path TEXT)");
  db.run("CREATE TABLE runs (id TEXT, task_id TEXT, feature_id TEXT, role TEXT, started_at TEXT, ended_at TEXT, outcome TEXT, usage_source TEXT, tool_calls INTEGER, created_by TEXT)");
  db.run("CREATE TABLE features (id TEXT, name TEXT, repo_id TEXT, state TEXT, pr_url TEXT, created_at TEXT)");
  db.run("CREATE TABLE tasks (id TEXT, title TEXT, repo_id TEXT, state TEXT, pr_url TEXT, created_at TEXT)");
  db.run("INSERT INTO repos VALUES ('r1', 'api')");
  db.run("INSERT INTO features VALUES ('f1', 'probe', 'r1', 'abandoned', NULL, '1'), ('f2', 'feature', 'r1', 'abandoned', NULL, '2')");
  db.close();
  return world;
}

test("step 17 skips its feature-branch checks when no session step ran", async () => {
  const checks = new Checks("step 17");
  await endCheck.run(worldWithAbandonedFeatures(), checks, SETUP);
  expect(checks.failures).toBe(0);
  expect(printed.mock.calls.flat()).toContain("   no session step ran, so there is no feature branch to check");
});

test("step 17's feature-branch checks run and fail when a session step ran and every feature branch ended abandoned", async () => {
  const checks = new Checks("step 17");
  await endCheck.run(worldWithAbandonedFeatures(), checks, [...SETUP, ...SESSION]);
  const lines = printed.mock.calls.flat();
  expect(lines).not.toContain("   no session step ran, so there is no feature branch to check");
  expect(lines).toContain("FAIL step 17: api's feature branch ended merged, by its pull request");
  expect(checks.failures).toBe(3);
});
