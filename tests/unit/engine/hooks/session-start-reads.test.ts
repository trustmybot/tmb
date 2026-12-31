// A planner's session start reads each thing once: the graph and each repo's HEAD whatever the number
// of list sizes it tries, and git in a number of processes that the branches do not change.
import { afterEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { handleEvent, writeSetting } from "../../../../src/engine/index.ts";
import * as graph from "../../../../src/engine/graph/index.ts";
import type { Store } from "../../../../src/engine/record/index.ts";
import { listSizes } from "../../../../src/engine/session/index.ts";
import { git } from "../../../lib/git.ts";
import { commitOne, gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openRecord } from "../../../lib/record.ts";
import { HUMAN, onboarded, setUpEachTest, withStore } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);
let project: string;
setUpEachTest({
  get project() {
    return project;
  },
  set project(value) {
    project = value;
  },
});

const scratch: string[] = [];
afterEach(() => {
  for (const folder of scratch.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function scratchFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "tmb-start-reads-"));
  scratch.push(folder);
  return folder;
}

/** What `run` returns, and the arguments of each git process it started, read from a git first on PATH that notes them and runs the real one. */
function countingGit<T>(run: () => T): { result: T; calls: string[] } {
  const bin = scratchFolder();
  const log = path.join(bin, "calls");
  writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho "$*" >> '${log}'\nexec '${Bun.which("git")}' "$@"\n`);
  chmodSync(path.join(bin, "git"), 0o755);
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  try {
    const result = run();
    return { result, calls: existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [] };
  } finally {
    process.env.PATH = before;
  }
}

/** A planner's start; with a budget it tries every list size, with none only the longest. */
const start = (budget?: number): string => handleEvent({ type: "session-start", projectDir: project, unattended: false, host: "host-a", hostSessionId: "s1", texts: { withRole: false, ...(budget === undefined ? {} : { budget }) } }).context;

const headReads = (calls: readonly string[]): string[] => calls.filter((call) => call === "rev-parse --verify --quiet HEAD");

describe.skipIf(process.platform === "win32")("the project map is read once for every list size", () => {
  /** How often a start opens a code graph, and its git calls. */
  function reads(budget?: number): { opened: number; calls: string[]; told: string } {
    const open = spyOn(graph, "openGraphDb");
    try {
      const { result, calls } = countingGit(() => start(budget));
      return { opened: open.mock.calls.length, calls, told: result };
    } finally {
      open.mockRestore();
    }
  }

  test("a start that tries every size opens the graph and asks for HEAD as often as one that tries one", () => {
    const commit = gitRepo(project, { ".gitignore": RECORD_IGNORE });
    withStore(onboarded);
    const record = openRecord({}, project);
    record.builtAt(commit);
    record.close();
    const one = reads();
    const every = reads(200);
    expect(listSizes().length).toBeGreaterThan(2);
    expect(one.told).toContain("## The project, from the code graph");
    expect(one.opened).toBeGreaterThan(0);
    expect(every.opened).toBe(one.opened);
    expect(headReads(every.calls)).toHaveLength(1);
    expect(every.calls).toEqual(one.calls);
  });

  test("in a workspace each repo's HEAD is read once", () => {
    for (const name of ["api", "web"]) gitRepo(path.join(project, name), { "a.txt": name });
    withStore((store) => {
      onboarded(store);
      writeSetting(store, HUMAN, "repos", { api: { base_branch: "main", checks: ["true"] }, web: { base_branch: "main", checks: ["true"] } });
    });
    const { calls, told } = reads(200_000);
    expect(told).toContain("This project is a workspace of 2 repos");
    expect(headReads(calls)).toHaveLength(2);
  });
});

/** What stands on each open feature branch, one kind for each path a start takes through its branches. */
const KINDS = ["reviewed", "approved", "pull request open", "task in progress", "task dropped"] as const;

describe.skipIf(process.platform === "win32")("the git processes of a start do not grow with the branches", () => {
  /** A project with `origin` whose base moved on after its `open` feature branches were cut, and `merged` merged ones. */
  function projectWith(kind: (typeof KINDS)[number], open: number, merged: number): void {
    rmSync(project, { recursive: true, force: true });
    const base = gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.txt": "a\n" });
    git(project, "remote", "add", "origin", scratchFolder());
    git(git(project, "remote", "get-url", "origin"), "init", "-q", "--bare");
    // One commit per branch that adds a file, so no base holds its work.
    git(project, "checkout", "-q", "-b", "work");
    commitOne(project, "work.txt", "work\n");
    const branches = Array.from({ length: open }, (_, at) => ({ name: `feat/open-${at}`, tip: git(project, "commit-tree", "work^{tree}", "-p", base, "-m", `work ${at}`), at }));
    for (const { name, tip } of branches) git(project, "branch", name, tip);
    if (kind === "task dropped") for (const { tip, at } of branches) git(project, "branch", `tmb/dropped-${at}`, tip);
    git(project, "checkout", "-q", "main");
    commitOne(project, "later.txt", "later\n");
    git(project, "push", "-q", "origin", "main");
    withStore((store) => {
      onboarded(store);
      if (kind === "pull request open") writeSetting(store, HUMAN, "sync", { pull_requests: { enabled: false } });
      const feature = (name: string, tip: string): { id: string; issueId: string } => {
        const issueId = store.createIssue(HUMAN, { title: name });
        const id = store.createFeature(HUMAN, { name, baseBranch: "main", baseCommit: base });
        store.appendTask(HUMAN, { issueId, title: "work", state: "done", featureId: id, commitSha: tip, baseCommit: base, branch: `tmb/${name}`, worktree: path.join(project, ".tmb", "worktrees", name) });
        store.appendReview(HUMAN, { featureId: id, commitSha: tip, verdict: "pass" });
        return { id, issueId };
      };
      store.transaction(() => {
        for (const { name, tip, at } of branches) addWork(store, kind, { ...feature(name, tip), at, base });
        for (let at = 0; at < merged; at++) store.updateFeature(HUMAN, feature(`feat/merged-${at}`, String(at).padStart(40, "a")).id, { state: "merged" });
      });
    });
  }

  function addWork(store: Store, kind: (typeof KINDS)[number], { id, issueId, at, base }: { id: string; issueId: string; at: number; base: string }): void {
    if (kind === "approved") store.updateFeature(HUMAN, id, { state: "approved" });
    if (kind === "pull request open") store.updateFeature(HUMAN, id, { state: "pr_open", prUrl: `https://github.com/o/r/pull/${at}` });
    if (kind === "task in progress") store.appendTask(HUMAN, { issueId, title: "more", state: "in_progress", featureId: id, baseCommit: base, branch: `tmb/more-${at}`, worktree: project });
    if (kind === "task dropped") store.appendTask(HUMAN, { issueId, title: "dropped", state: "abandoned", featureId: id, baseCommit: base, branch: `tmb/dropped-${at}`, worktree: path.join(project, ".tmb", "worktrees", `dropped-${at}`) });
  }

  /** The git commands of a start on that project, by name alone, since their arguments name the branches. */
  function commands(kind: (typeof KINDS)[number], open: number, merged: number): string[] {
    projectWith(kind, open, merged);
    const full = countingGit(() => start());
    const { result, calls } = countingGit(() => start(9_500));
    expect(full.result).toContain(`- feat/open-${open - 1} (repo project folder)`);
    expect(result).toContain("- feat/open-0 (repo project folder)");
    expect(result).toContain("base moved since the review");
    if (open === 20) {
      expect(result).not.toContain("- feat/open-19 (repo project folder)");
      expect(result).toMatch(/…and \d+ newer open feature branches; feature_list shows them all/);
    }
    // git's version is asked once in the life of the process, by whichever start first needs it.
    const recurring = (calls: string[]) => calls.filter((call) => call !== "version");
    expect(recurring(calls)).toEqual(recurring(full.calls));
    return recurring(calls).map((call) => call.split(" ")[0]!);
  }

  test.each([...KINDS])("%s: the same with 2 and with 20 open, and with 0 and 50 merged", (kind) => {
    const few = commands(kind, 2, 0);
    expect(few.length).toBeGreaterThan(0);
    expect(commands(kind, 20, 0)).toEqual(few);
    expect(commands(kind, 2, 50)).toEqual(few);
  });
});
