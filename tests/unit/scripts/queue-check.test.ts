import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

setDefaultTimeout(30_000);

const script = path.resolve(import.meta.dir, "../../../scripts/queue-check.ts");
const scratchDirs: string[] = [];

afterEach(() => {
  for (const dir of scratchDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

type Selection = {
  args: string[];
  runner: string;
  child: string;
  cwd: string;
  head: string;
  branchFile: string;
  baseFile: string;
};

function fixture({ conflict = false } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "queue-check-test-"));
  scratchDirs.push(dir);
  const origin = path.join(dir, "origin");
  const repo = path.join(dir, "repo");
  const scratch = path.join(dir, "scratch");
  const bin = path.join(dir, "bin");
  const log = path.join(dir, "selections.jsonl");
  mkdirSync(origin);
  mkdirSync(scratch);
  mkdirSync(bin);
  writeFileSync(path.join(bin, "bun"), "#!/bin/sh\necho wrong-bun\nexit 7\n");
  chmodSync(path.join(bin, "bun"), 0o755);

  git(origin, "init", "-b", "dev");
  git(origin, "config", "user.name", "Queue check test");
  git(origin, "config", "user.email", "queue-check@example.com");
  git(origin, "config", "commit.gpgsign", "false");
  writeFileSync(path.join(origin, ".bun-version"), `${Bun.version}\n`);
  writeFileSync(path.join(origin, "package.json"), JSON.stringify({
    name: "queue-check-fixture", scripts: { "test:changed": "bun selector.ts" },
  }));
  writeFileSync(path.join(origin, "selector.ts"), `
import { appendFileSync, readFileSync } from "node:fs";
const text = (args) => Bun.spawnSync(args).stdout.toString().trim();
appendFileSync(process.env.QUEUE_CHECK_TEST_LOG, JSON.stringify({
  args: process.argv.slice(2),
  runner: Bun.version,
  child: text(["bun", "--version"]),
  cwd: process.cwd(),
  head: text(["git", "rev-parse", "HEAD"]),
  branchFile: readFileSync("branch.txt", "utf8"),
  baseFile: readFileSync("base.txt", "utf8"),
}) + "\\n");
if (process.env.QUEUE_CHECK_TEST_MODE === "fail") process.exit(9);
if (process.env.QUEUE_CHECK_TEST_MODE === "wait") await Bun.sleep(30000);
`);
  writeFileSync(path.join(origin, "base.txt"), "common\n");
  git(origin, "add", ".");
  git(origin, "commit", "-m", "common history");
  git(dir, "clone", origin, repo);
  git(repo, "config", "user.name", "Queue check test");
  git(repo, "config", "user.email", "queue-check@example.com");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "switch", "-c", "feature");
  writeFileSync(path.join(repo, "branch.txt"), "feature\n");
  if (conflict) writeFileSync(path.join(repo, "base.txt"), "conflicting branch\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "feature change");
  const head = git(repo, "rev-parse", "HEAD");
  const staleBase = git(repo, "rev-parse", "origin/dev");

  writeFileSync(path.join(origin, "base.txt"), "latest dev\n");
  git(origin, "commit", "-am", "new on dev");
  const base = git(origin, "rev-parse", "HEAD");

  function start(mode = "") {
    return Bun.spawn([process.execPath, script], {
      cwd: repo,
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`, TMPDIR: scratch, QUEUE_CHECK_TEST_LOG: log, QUEUE_CHECK_TEST_MODE: mode },
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  function selections(): Selection[] {
    if (!existsSync(log)) return [];
    return readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Selection);
  }

  function expectClean() {
    expect(readdirSync(scratch)).toEqual([]);
    expect(git(repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expect(git(repo, "rev-parse", "HEAD")).toBe(head);
  }

  return { repo, head, base, staleBase, log, start, selections, expectClean };
}

async function result(run: ReturnType<ReturnType<typeof fixture>["start"]>) {
  const [code, stdout, stderr] = await Promise.all([
    run.exited, new Response(run.stdout).text(), new Response(run.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

test("merges the fresh base and runs both selections with the pinned Bun", async () => {
  const f = fixture();
  writeFileSync(path.join(f.repo, "untracked.txt"), "allowed\n");
  const outcome = await result(f.start());
  expect(outcome.code).toBe(0);
  const [queue, afterMerge] = f.selections();
  expect(f.selections()).toHaveLength(2);
  expect(queue!.head).not.toBe(f.head);
  expect(queue!.head).not.toBe(f.base);
  expect(queue!.args).toEqual([f.base, "--cli"]);
  expect(afterMerge!.args).toEqual([f.base, queue!.head, "--deep", "--after-merge"]);
  for (const selection of [queue!, afterMerge!]) {
    expect(selection).toMatchObject({ head: queue!.head, runner: Bun.version, child: Bun.version, branchFile: "feature\n", baseFile: "latest dev\n" });
    expect(selection.cwd).not.toBe(f.repo);
    expect(existsSync(selection.cwd)).toBe(false);
  }
  expect(outcome.stdout).toContain(`HEAD ${f.head}, origin/dev ${f.base}, merged ${queue!.head}, Bun ${Bun.version}`);
  expect(outcome.stdout).toMatch(/merge queue \d+\.\d+s, after merge \d+\.\d+s/);
  f.expectClean();
});

test("refuses uncommitted tracked changes before fetching or testing", async () => {
  const f = fixture();
  writeFileSync(path.join(f.repo, "branch.txt"), "dirty\n");
  const outcome = await result(f.start());
  expect(outcome.code).not.toBe(0);
  expect(outcome.stderr).toContain("commit or stash changes to tracked files");
  expect(git(f.repo, "rev-parse", "origin/dev")).toBe(f.staleBase);
  expect(f.selections()).toEqual([]);
  f.expectClean();
});

test("reports conflicting files and cleans up without testing", async () => {
  const f = fixture({ conflict: true });
  const outcome = await result(f.start());
  expect(outcome.code).not.toBe(0);
  expect(outcome.stderr).toContain("merge of origin/dev has conflicts:\nbase.txt");
  expect(f.selections()).toEqual([]);
  f.expectClean();
});

test("refuses a failed fetch even when a previous origin/dev exists", async () => {
  const f = fixture();
  git(f.repo, "remote", "set-url", "origin", path.join(f.repo, "missing-remote"));
  const outcome = await result(f.start());
  expect(outcome.code).not.toBe(0);
  expect(outcome.stderr).toContain("fetching origin/dev failed");
  expect(git(f.repo, "rev-parse", "origin/dev")).toBe(f.staleBase);
  expect(f.selections()).toEqual([]);
  f.expectClean();
});

test("removes the worktree and skips the after-merge selection if the queue fails", async () => {
  const f = fixture();
  const outcome = await result(f.start("fail"));
  expect(outcome.code).not.toBe(0);
  expect(outcome.stderr).toContain("merge queue selection failed: exit 9");
  expect(f.selections().map(({ args }) => args)).toEqual([[f.base, "--cli"]]);
  f.expectClean();
});

test("removes the worktree after an interrupt during the queue selection", async () => {
  const f = fixture();
  const run = f.start("wait");
  const outcome = result(run);
  try {
    const deadline = Date.now() + 10_000;
    while (!existsSync(f.log) && run.exitCode === null && Date.now() < deadline) await Bun.sleep(20);
    expect(existsSync(f.log)).toBe(true);
  } finally {
    run.kill("SIGTERM");
    await outcome;
  }
  const stopped = await outcome;
  expect(stopped.code).not.toBe(0);
  expect(stopped.stderr).toContain("interrupted by SIGTERM");
  expect(f.selections().map(({ args }) => args)).toEqual([[f.base, "--cli"]]);
  f.expectClean();
});
