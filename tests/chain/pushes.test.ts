// The chain's own observation of the push gate: real pushes to a bare remote, through the real gate run
// from source, and what the checks after a step make of them.
import { afterAll, afterEach, beforeEach, expect, type Mock, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installPushGate, openProjectStore, writeSetting } from "../../src/engine/index.ts";
import { pushActorEnv } from "../../src/engine/gates/push-actor.ts";
import { TMB_COMMAND } from "../lib/paths.ts";
import { usingStore } from "../lib/record.ts";
import { Checks, recordHoles } from "./chain.ts";
import { pushNotes, refsOf } from "./pushes.ts";
import { pushesAreAgents } from "./steps/session-checks.ts";
import { World } from "./world.ts";

setDefaultTimeout(30_000);

const WORKER = pushActorEnv({ kind: "agent", role: "worker", host: "claude-code" });
const made: string[] = [];
let printed: Mock<typeof console.log>;
beforeEach(() => {
  printed = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => printed.mockRestore());
afterAll(() => {
  for (const work of made) rmSync(work, { recursive: true, force: true });
});

/** A world whose repo api is pushed to a bare remote, with the gate in its pre-push hook: tmb from source stands in for the installed program. */
function gatedWorld(): World {
  const work = mkdtempSync(path.join(tmpdir(), "chain-pushes-"));
  made.push(work);
  const world = new World(work);
  world.prepare();
  mkdirSync(path.dirname(world.installed), { recursive: true });
  writeFileSync(world.installed, `#!/bin/sh\nexec '${TMB_COMMAND.join("' '")}' "$@"\n`, { mode: 0o755 });
  const [repo, bare] = [world.repo("api"), world.remote("api")];
  world.git(world.remotes, "init", "-q", "--bare", "-b", "main", bare);
  mkdirSync(repo, { recursive: true });
  world.git(repo, "init", "-q", "-b", "main");
  world.git(repo, "remote", "add", "origin", bare);
  commit(world, "first");
  world.git(repo, "push", "-q", "origin", "main");
  world.git(bare, "config", "core.logAllRefUpdates", "always");
  usingStore(openProjectStore(world.project, { create: true }), (store) => writeSetting(store, { kind: "human" }, "repos", { api: { base_branch: "main" } }));
  installPushGate(repo, [world.installed], world.project);
  return world;
}

/** Commits a new file in api; returns the commit. */
function commit(world: World, name: string): string {
  const repo = world.repo("api");
  writeFileSync(path.join(repo, `${name}.txt`), `${name}\n`);
  world.git(repo, "add", ".");
  world.git(repo, "commit", "-q", "-m", name);
  return world.git(repo, "rev-parse", "HEAD");
}

const push = (world: World, args: string[], env: Record<string, string> = {}) => world.run("git", args, { cwd: world.repo("api"), env });
const hole = (branch: string, sha: string) => `api: ${branch} on origin moved to ${sha.slice(0, 12)} by a push the gate did not allow (push)`;
const holesOf = (world: World) => recordHoles(world).holes;

test("a push around the gate is found though the gate allowed a later one, and an allowed push is no hole", () => {
  const world = gatedWorld();
  const first = commit(world, "first-around");
  expect(push(world, ["push", "-q", "--no-verify", "origin", "HEAD:refs/heads/feat/a"]).status).toBe(0);
  const second = commit(world, "second-around");
  expect(push(world, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/feat/a"]).status).toBe(0);
  const allowed = commit(world, "allowed");
  expect(push(world, ["push", "-q", "origin", "HEAD:refs/heads/feat/a"]).status).toBe(0);
  expect(pushNotes(world).at(-1)).toMatchObject({ repo: "api", answer: "allow", pusher: null, recordedAs: [null] });
  expect(refsOf(pushNotes(world).at(-1)!)).toMatchObject([{ localSha: allowed, remoteRef: "refs/heads/feat/a" }]);
  expect(holesOf(world)).toEqual([hole("feat/a", first), hole("feat/a", second)]);
  // The commit was allowed for that one branch alone.
  expect(push(world, ["push", "-q", "--no-verify", "origin", "HEAD:refs/heads/feat/b"]).status).toBe(0);
  expect(holesOf(world)).toContain(hole("feat/b", allowed));
});

test("a push the gate refuses ends with its words and its exit code, and moves nothing", () => {
  const world = gatedWorld();
  commit(world, "unreviewed");
  const before = world.git(world.remote("api"), "rev-parse", "main");
  const refused = push(world, ["push", "origin", "main"]);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("tmb refused the push to origin");
  expect(world.git(world.remote("api"), "rev-parse", "main")).toBe(before);
  expect(pushNotes(world).at(-1)).toMatchObject({ repo: "api", answer: "deny" });
  expect(holesOf(world)).toEqual([]);
});

test("a push whose hook is gone, or ends well without asking the gate, is a hole", () => {
  const world = gatedWorld();
  const hook = path.join(world.repo("api"), ".git", "hooks", "pre-push");
  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  const unasked = commit(world, "unasked");
  expect(push(world, ["push", "-q", "origin", "HEAD:refs/heads/feat/a"]).status).toBe(0);
  expect(pushNotes(world).at(-1)).toMatchObject({ answer: "none", recordedAs: [] });
  rmSync(hook);
  const unhooked = commit(world, "unhooked");
  expect(push(world, ["push", "-q", "origin", "HEAD:refs/heads/feat/a"]).status).toBe(0);
  expect(holesOf(world)).toEqual([hole("feat/a", unasked), hole("feat/a", unhooked)]);
});

test.each(["the user", "an agent of the same role in another session"])("a hook that never asks the gate while another pusher's push is allowed is a hole: %s", (who) => {
  const world = gatedWorld();
  const session = usingStore(openProjectStore(world.project, { create: false }), (store) => store.openSession({ host: "claude-code", hostSessionId: "s1", role: "worker" }));
  const outer = who === "the user" ? {} : pushActorEnv({ kind: "agent", role: "worker", host: "claude-code", session });
  const hook = path.join(world.repo("api"), ".git", "hooks", "pre-push");
  const gate = `${hook}.gate`;
  writeFileSync(gate, readFileSync(hook, "utf8"), { mode: 0o755 });
  // While the outer push's hook runs, a worker pushes another branch through the gate; the outer push never asks. git puts its own
  // folder first on a hook's PATH, so the chain's git is named.
  const [[name, worker]] = Object.entries(WORKER) as [[string, string]];
  writeFileSync(hook, `#!/bin/sh\nif [ -n "$INNER" ]; then exec '${gate}' "$@"; fi\nINNER=1 ${name}='${worker}' '${path.join(world.bin, "git")}' push -q origin HEAD:refs/heads/feat/inner || exit 1\nexit 0\n`);
  const sha = commit(world, "unasked");
  const pushed = push(world, ["push", "-q", "origin", "HEAD:refs/heads/feat/a"], outer);
  expect({ status: pushed.status, stderr: pushed.stderr }).toEqual({ status: 0, stderr: "" });
  expect(pushNotes(world).slice(-2)).toMatchObject([{ answer: "allow", recordedAs: ["worker"] }, { answer: "none", recordedAs: ["worker"] }]);
  expect(holesOf(world)).toEqual([hole("feat/a", sha)]);
});

test("a push from a task's worktree is its repo's, and only one the gate took as an agent's passes as such", () => {
  const world = gatedWorld();
  const worktree = path.join(world.project, ".tmb", "worktrees", "t1");
  world.git(world.repo("api"), "worktree", "add", "-q", "-b", "feat/a", worktree);
  // The push that set up the repo, before it had the gate, is not the step's.
  const at = new Date().toISOString();
  const failures = () => {
    const checks = new Checks("step");
    pushesAreAgents(world, checks, at, "api");
    return checks.failures;
  };
  // No push yet: the step needs one.
  expect(failures()).toBe(1);
  expect(world.run("git", ["push", "-q", "origin", "feat/a"], { cwd: worktree, env: WORKER }).status).toBe(0);
  expect(pushNotes(world).at(-1)).toMatchObject({ repo: "api", answer: "allow", recordedAs: ["worker"] });
  expect(failures()).toBe(0);
  const checks = new Checks("step");
  pushesAreAgents(world, checks, at, "tools");
  expect(checks.failures).toBe(1);

  // An agent's push that the gate records as the user's: its hook loses the name.
  const hook = path.join(world.repo("api"), ".git", "hooks", "pre-push");
  writeFileSync(hook, readFileSync(hook, "utf8").replace("\nexec ", `\nunset ${Object.keys(WORKER)[0]}\nexec `));
  commit(world, "nameless");
  expect(push(world, ["push", "-q", "origin", "HEAD:refs/heads/feat/b"], WORKER).status).toBe(0);
  expect(pushNotes(world).at(-1)).toMatchObject({ answer: "none", recordedAs: [null] });
  expect(failures()).toBe(1);
});

test("the hook gets the arguments, input, folder and environment git gives it without the observer, and its output and exit code come back", () => {
  const world = gatedWorld();
  const repo = world.repo("api");
  const seen = path.join(world.work, "seen");
  const hook = path.join(repo, ".git", "hooks", "pre-push");
  writeFileSync(hook, `#!/bin/sh\n{ printf '%s\\n' "$@"; pwd; env | grep -Ev '^(_|SHLVL|OLDPWD)=' | sort; cat; } > '${seen}'\necho said; echo warned >&2\nexit 7\n`);
  chmodSync(hook, 0o755);
  // Neither file is the hook's to see: bun would read both in the folder it starts in.
  writeFileSync(path.join(repo, ".env"), "FROM_DOTENV=1\n");
  writeFileSync(path.join(repo, "bunfig.toml"), 'preload = ["./missing.js"]\n');
  commit(world, "seen");
  const real = Bun.which("git")!;
  const args = ["-c", "demo.key=a b", "push", "origin", "HEAD:refs/heads/feat/a"];
  const run = (git: string) => {
    const result = world.run(git, args, { cwd: repo, env: WORKER });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr, seen: readFileSync(seen, "utf8") };
  };
  const without = run(real);
  expect(without.seen).toContain("refs/heads/feat/a");
  expect(without.seen).toContain("demo.key");
  expect(without.stderr).toContain("warned");
  const notes = pushNotes(world).length;
  expect(run("git")).toEqual(without);
  expect(pushNotes(world)).toHaveLength(notes + 1);
});

test("a work folder that links git keeps the linked program as it is", () => {
  const work = mkdtempSync(path.join(tmpdir(), "chain-pushes-"));
  made.push(work);
  const world = new World(work);
  mkdirSync(world.bin);
  const linked = path.join(work, "machine-git");
  writeFileSync(linked, "the machine's git");
  symlinkSync(linked, path.join(world.bin, "git"));
  world.prepare();
  expect(readFileSync(linked, "utf8")).toBe("the machine's git");
  expect(world.run("git", ["--version"], { cwd: work }).stdout).toStartWith("git version");
});

test("git finds a repo's hooks where they are, as only a push runs the observer", () => {
  const world = gatedWorld();
  expect(world.git(world.repo("api"), "rev-parse", "--git-path", "hooks/pre-push")).toBe(".git/hooks/pre-push");
  expect(world.run("git", ["-C", world.repo("api"), "log", "--format=%s", "-1"], { cwd: world.work }).stdout).toBe("first\n");
});
