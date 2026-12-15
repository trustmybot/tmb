// `tmb feature order`: the open feature branches in integration order per repo and base branch, ready or
// why not, with the next safe one marked; read only (IP-14, IP-15).
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATIONS, openProjectStore, type Store, writeSetting } from "../../../src/engine/index.ts";
import { FeatureCommand } from "../../../src/cli/commands/feature.ts";
import { UsageError } from "../../../src/cli/program/index.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let dir: string;
let store: Store;

function git(cwd: string, ...args: string[]): string {
  const ran = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (ran.status !== 0) throw new Error(`git ${args.join(" ")}: ${ran.stderr}`);
  return ran.stdout.trim();
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "tmb-feature-order-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  writeFileSync(join(dir, ".gitignore"), ".tmb/\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "first");
  const opened = openProjectStore(dir, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

async function run(...args: string[]): Promise<{ code: number; out: string }> {
  const out: string[] = [];
  const command = new FeatureCommand({ output: { out: (text) => out.push(text), err: (text) => out.push(text) }, cwd: () => dir });
  const code = await command.run(args);
  return { code, out: out.join("\n") };
}

const start = (name: string) => OPERATIONS.feature_start.run(store, HUMAN, { name }, { projectDir: dir });

describe("tmb feature order", () => {
  test("says so when no feature branch is open", async () => {
    expect(await run("order")).toEqual({ code: 0, out: "No open feature branches." });
  });

  test("prints one line per branch with its position, ready or the reasons, and marks the next safe one", async () => {
    start("feat/first");
    start("feat/second");
    const first = store.findFeature("feat/first")!;
    store.appendReview(HUMAN, { featureId: first.id, commitSha: git(dir, "rev-parse", "feat/first"), verdict: "pass" });
    const before = store.newestEventId();
    const { code, out } = await run("order");
    expect(code).toBe(0);
    expect(out).toBe(["Integration order into main (next safe: feat/first):", "-> 1. feat/first  ready", "   2. feat/second  not ready: not reviewed at its tip"].join("\n"));
    expect(store.newestEventId()).toBe(before);
  });

  test("gives the order as JSON with --json, takes no arguments, and is in the help", async () => {
    start("feat/only");
    const { out } = await run("order", "--json");
    expect(JSON.parse(out)).toEqual([{ repo: null, baseBranch: "main", entries: [{ feature: "feat/only", position: 1, ready: false, reasons: ["not reviewed at its tip"] }], nextSafe: null }]);
    await expect(run("order", "extra")).rejects.toThrow(UsageError);
    const command = new FeatureCommand({ output: { out: () => {}, err: () => {} }, cwd: () => dir });
    expect(command.usage()).toContain("tmb feature order");
    expect(command.actions).toContain("order");
  });
});
