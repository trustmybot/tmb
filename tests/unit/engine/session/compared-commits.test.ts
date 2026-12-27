// Which base commits count as compared once remembered, what `tmb index --new` compares, and what a planner's session start says is left.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { upsertArea } from "../../../../src/engine/graph/index.ts";
import { runningName } from "../../../../src/engine/platform/index.ts";
import { BUSY_TIMEOUT_MS } from "../../../../src/engine/record/index.ts";
import { AREAS_NAMED_MAX, commitsLeft, GROUPS_NAMED_MAX, notCompared, rememberCompared } from "../../../../src/engine/session/compared-commits.ts";
import { projectMapSection } from "../../../../src/engine/session/index.ts";
import { repoOfRow } from "../../../../src/engine/workspace/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { holdLocked } from "../../../lib/locked-writer.ts";
import { CLI_ENTRY } from "../../../lib/paths.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../../lib/record.ts";
import { TEST_AUTHOR } from "../../../lib/values.ts";

setDefaultTimeout(30_000);

const NOW = new Date("2026-06-30T12:00:00Z");
const HUMAN = { kind: "human" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const YOUNG = 0.5;
const OLD = 3;

let record: TestRecord;
let project: string;
beforeEach(() => {
  record = openRecord({ base_branch: "main" });
  project = record.dir;
});
afterEach(() => record.close());

/** Runs a git command that commits, `daysAgo` days before NOW; returns the new commit. */
function committed(daysAgo: number, ...args: string[]): string {
  const at = new Date(NOW.getTime() - daysAgo * 24 * 60 * 60 * 1000).toISOString();
  const { name, email } = TEST_AUTHOR;
  const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
  const { status, stderr } = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], { cwd: project, env, encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
  return git(project, "rev-parse", "HEAD");
}
let made = 0;
const commit = (daysAgo = YOUNG) => committed(daysAgo, "commit", "-q", "--allow-empty", "-m", `commit ${++made}`);

/** `main` with one commit for each age in days, oldest first. */
function branchOf(...ages: number[]): string[] {
  git(project, "init", "-q", "-b", "main");
  return ages.map((age) => commit(age));
}

/** Writes areas into a graph with no code read, each holding one file, and each with the area it is nested in. */
function withAreas(areas: Record<string, string | null>): void {
  const at = git(project, "rev-parse", "HEAD");
  record.builtAt(at);
  const db = record.openGraph();
  try {
    for (const [name, parent] of Object.entries(areas)) {
      db.query("INSERT OR IGNORE INTO files (layer, path, dir, blob, size, lane, parse_error) VALUES ('base', ?, ?, 'blob', 1, 'product', NULL)").run(`${name}/a.ts`, name);
      const area = { name, purpose: "An area.", include: [`${name}/**`], exclude: [], ...(parent === null ? {} : { parent }) };
      expect(upsertArea(db, HUMAN, area, at)).toMatchObject({ area: { name } });
    }
  } finally {
    db.close();
  }
}

const theRepo = () => repoOfRow(record.store, project, { repo: null });
const kept = () => record.store.comparedCommits.of(record.store.findRepo(null)!);
const compare = (from: string | null, to: string, area?: string, now = NOW) => rememberCompared(record.store, theRepo(), area, { from, to }, now);
/** One commit, as `--commits <commit>` compares it. */
const compareOne = (commit: string, area?: string) => compare(git(project, "rev-parse", `${commit}^1`), commit, area);
function line(now = NOW): string | null {
  const db = record.openGraph();
  try {
    return notCompared(db, record.store, theRepo(), now)?.line ?? null;
  } finally {
    db.close();
  }
}
/** The part of the line that counts, such as "2 for all areas". */
const counts = (now = NOW) => /yet: (.*?)\. Run /.exec(line(now) ?? "")?.[1] ?? null;
/** What `--new` compares; null with none left. */
const left = (area?: string, now = NOW) => commitsLeft(project, record.store, theRepo(), area, now);

describe("with nothing remembered", () => {
  test("counting starts at the last base commit older than a day, and the line gives the command", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    expect(line()).toBe(
      `Base commits not compared with the areas and concepts yet: 2 for all areas. ` +
        `Run \`${runningName()} index --new --area <your area>\`, update what it lists, then run the command it ends with.`,
    );
    expect(left("billing")).toEqual({ from: commits[1]!, to: commits[3]! });
  });

  test("a younger branch counts from its first commit", () => {
    const [first] = branchOf(0.9, 0.5, 0.1);
    withAreas({ billing: null });
    expect(counts()).toBe("2 for all areas");
    expect(left()?.from).toBe(first);
  });

  test("a branch whose newest commit is older than a day, or that has one commit, has none left", () => {
    branchOf(YOUNG);
    withAreas({ billing: null });
    expect(line()).toBeNull();
    expect(line(new Date("2027-01-01T00:00:00Z"))).toBeNull();
    expect(left()).toBeNull();
  });

  test("the first commits remembered fix the start, so it no longer moves with the date, also when they are older ones", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    expect(kept()).toEqual({ start: commits[1]!, all: [], areas: {} });
    expect(counts(new Date("2027-01-01T00:00:00Z"))).toBe("2 for all areas");
  });
});

describe("the stored start", () => {
  const DAYS_LATER = new Date("2026-07-20T12:00:00Z");
  const startAt = (start: string) => ({ start, all: [], areas: {} });
  /** Runs `before` once, where the next write to the record is about to take the write lock. */
  function beforeNextWrite(before: () => void): void {
    const { store } = record;
    const transaction = store.transaction.bind(store);
    store.transaction = (work) => {
      store.transaction = transaction;
      before();
      return transaction(work);
    };
  }

  test("stays as days pass, so every commit since the first session start still counts, and is written once", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null });
    expect(counts()).toBe("2 for all areas");
    expect(kept()).toEqual(startAt(commits[1]!));
    commit(-5);
    let writes = 0;
    beforeNextWrite(() => writes++);
    expect(counts(DAYS_LATER)).toBe("3 for all areas");
    expect(left("billing", DAYS_LATER)?.from).toBe(commits[1]!);
    expect(writes).toBe(0);
  });

  test("is stored with nothing left to compare, and not for a graph with no area and no concept", () => {
    const [only] = branchOf(OLD);
    withAreas({});
    expect(line()).toBeNull();
    expect(record.store.findRepo(null)).toBeNull();
    withAreas({ billing: null });
    expect(line()).toBeNull();
    expect(kept()).toEqual(startAt(only!));
    commit();
    expect(counts(DAYS_LATER)).toBe("1 for all areas");
  });

  test("moves back to the newest commit a rewritten base branch shares with it, and stays there", () => {
    const commits = branchOf(20, 10, OLD, YOUNG);
    withAreas({ billing: null });
    line();
    expect(kept()).toEqual(startAt(commits[2]!));
    git(project, "reset", "-q", "--hard", commits[1]!);
    commit(2);
    commit();
    expect(counts()).toBe("2 for all areas");
    expect(kept()).toEqual(startAt(commits[1]!));
    expect(counts(DAYS_LATER)).toBe("2 for all areas");
  });

  test("loses no commit while the base branch holds one of its own, which came and went between session starts", () => {
    const commits = branchOf(20, 10, OLD, YOUNG, YOUNG);
    withAreas({ billing: null });
    expect(counts()).toBe("2 for all areas");
    git(project, "reset", "-q", "--hard", commits[1]!);
    commit(OLD);
    expect(counts()).toBe("1 for all areas");
    git(project, "reset", "-q", "--hard", commits[4]!);
    expect(counts(DAYS_LATER)).toBe("3 for all areas");
    expect(left("billing", DAYS_LATER)).toEqual({ from: commits[1]!, to: commits[4]! });
  });

  test("on a local merge that was compared and then dropped moves back to the newest base commit that merge held", () => {
    const [first, , newest] = branchOf(20, 10, YOUNG);
    withAreas({ billing: null });
    git(project, "branch", "-q", "remote");
    git(project, "reset", "-q", "--hard", first!);
    commit();
    const merge = committed(YOUNG, "merge", "-q", "--no-ff", "-m", "merge", "remote");
    compare(first!, merge);
    expect(kept()).toEqual(startAt(merge));
    git(project, "reset", "-q", "--hard", newest!);
    expect(line()).toBeNull();
    expect(kept()).toEqual(startAt(newest!));
    commit();
    expect(counts(DAYS_LATER)).toBe("1 for all areas");
  });

  test("is a new one a day back when the base branch shares no commit with it", () => {
    branchOf(OLD, YOUNG);
    withAreas({ billing: null });
    line();
    git(project, "switch", "-q", "--orphan", "other");
    const [, old] = [commit(20), commit(OLD), commit()];
    git(project, "branch", "-q", "-M", "other", "main");
    expect(counts()).toBe("1 for all areas");
    expect(kept()).toEqual(startAt(old!));
  });

  test("of two session starts at once is the first one's, which both count from", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG);
    withAreas({ billing: null });
    beforeNextWrite(() => expect(counts()).toBe("2 for all areas"));
    expect(counts(DAYS_LATER)).toBe("2 for all areas");
    expect(kept()).toEqual(startAt(commits[0]!));
  });

  test("that cannot be written costs a session start neither its line nor a wait, and the next one stores it", async () => {
    const commits = branchOf(OLD, YOUNG);
    withAreas({ billing: null });
    const writer = await holdLocked(record.path, ["BEGIN IMMEDIATE"]);
    const began = performance.now();
    expect(counts()).toBe("1 for all areas");
    expect(performance.now() - began).toBeLessThan(BUSY_TIMEOUT_MS);
    expect(record.store.findRepo(null)).toBeNull();
    await writer.release();
    expect(counts()).toBe("1 for all areas");
    expect(kept()).toEqual(startAt(commits[0]!));
  });
});

describe("what counts as compared", () => {
  test("a run for one area leaves its commits for the areas outside it, and not for those nested in it", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null, refunds: "billing", invoices: "billing", shop: null });
    compare(commits[0]!, commits[2]!, "billing");
    expect(counts()).toBe("1 for billing, invoices, refunds; 3 for all other areas");
    expect([left("billing"), left("refunds"), left("shop"), left()].map((range) => range?.from)).toEqual([commits[2]!, commits[2]!, commits[0]!, commits[0]!]);
    compare(commits[2]!, commits[3]!, "refunds");
    expect(counts()).toBe("1 for billing, invoices; none for refunds; 3 for all other areas");
  });

  test("a run without an area leaves its commits for none, and with nothing left the line and the kept ranges go", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    compareOne(commits[1]!);
    expect(counts()).toBe("1 for all areas");
    compareOne(commits[2]!);
    expect(line()).toBeNull();
    expect(kept()).toEqual({ start: commits[2]!, all: [], areas: {} });
    expect(left()).toBeNull();
    const next = commit();
    expect(left()).toEqual({ from: commits[2]!, to: next });
  });

  test("once every area had a run of its own, no other area is named, and with none left the line goes", () => {
    const commits = branchOf(OLD, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    expect(counts()).toBe("none for billing; 1 for all other areas");
    compareOne(commits[1]!, "shop");
    expect(line()).toBeNull();
    expect(left()).toBeNull();
  });

  test("--new starts at the first commit left for its area, and without one at the first left for any area", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compare(commits[1]!, commits[4]!, "billing");
    compare(commits[0]!, commits[2]!, "shop");
    expect(counts()).toBe("2 for shop; 1 for billing");
    expect([left("shop"), left("billing"), left()]).toEqual([commits[2]!, commits[0]!, commits[0]!].map((from) => ({ from, to: commits[4]! })));
  });

  test("a commit compared after a gap is not counted again, and the older ones stay counted until compared", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null });
    compareOne(commits[3]!);
    expect(counts()).toBe("3 for all areas");
    compareOne(commits[1]!);
    expect(counts()).toBe("2 for all areas");
    compareOne(commits[2]!);
    expect(counts()).toBe("1 for all areas");
    expect(kept()).toEqual({ start: commits[3]!, all: [], areas: {} });
  });

  test("a merge is one base commit, and a commit inside the merged branch is none, so comparing it leaves nothing", () => {
    const [first] = branchOf(OLD);
    git(project, "switch", "-q", "-c", "work");
    commit();
    const inside = commit();
    git(project, "switch", "-q", "main");
    const beside = commit();
    const merge = committed(YOUNG, "merge", "-q", "--no-ff", "-m", "merge", "work");
    withAreas({ billing: null });
    compareOne(inside);
    expect(record.store.findRepo(null)).toBeNull();
    expect(counts()).toBe("2 for all areas");
    compareOne(merge);
    expect(counts()).toBe("1 for all areas");
    expect(kept()!.all).toEqual([{ after: beside, to: merge }]);
  });

  test("a range that starts inside a merged branch counts neither its merge nor one that also brought in what the range leaves out", () => {
    const [first] = branchOf(OLD);
    git(project, "switch", "-q", "-c", "work");
    commit();
    const tip = commit();
    git(project, "switch", "-q", "main");
    commit();
    const beside = commit();
    const merge = committed(YOUNG, "merge", "-q", "--no-ff", "-m", "merge", "work");
    withAreas({ billing: null });
    expect(compare(tip, merge)).toBe(1);
    expect(kept()!.all).toEqual([{ after: git(project, "rev-parse", `${beside}^`), to: beside }]);
    const next = commit();
    expect(compare(tip, next)).toBe(2);
    expect(counts()).toBe("2 for all areas");
    expect(compare(first!, next)).toBe(4);
    expect(line()).toBeNull();
  });

  test("two runs in turn on a branch that moved between them keep each other's commits", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[2]!, "billing");
    const next = commit();
    compareOne(next, "shop");
    expect(kept()!.areas).toEqual({ billing: [{ after: commits[1]!, to: commits[2]! }], shop: [{ after: commits[2]!, to: next }] });
  });
});

describe("a base branch that was rewritten", () => {
  test("counts from the newest commit it kept when it lost the one counted from, and a new run is kept", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null });
    compare(commits[1]!, commits[3]!);
    expect(line()).toBeNull();
    git(project, "reset", "-q", "--hard", commits[1]!);
    const [replaced, newest] = [commit(), commit()];
    expect(counts()).toBe("2 for all areas");
    compareOne(replaced);
    expect(kept()).toEqual({ start: replaced, all: [], areas: {} });
    expect(left()).toEqual({ from: replaced, to: newest });
  });

  test("counts an area from the start when only its commits are gone, and git no longer holding a commit is no error", () => {
    const commits = branchOf(OLD, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    git(project, "reset", "-q", "--hard", commits[0]!);
    commit();
    expect(counts()).toBe("1 for all areas");
    record.store.comparedCommits.change(record.store.findRepo(null)!, () => ({ start: "0".repeat(39) + "1", all: [], areas: {} }));
    expect(counts()).toBe("1 for all areas");
  });
});

describe("the line", () => {
  test("is not there for a graph with no area and no concept, a base branch git does not know, or a row that cannot be read", () => {
    branchOf(OLD, YOUNG);
    withAreas({});
    expect(line()).toBeNull();
    withAreas({ billing: null });
    expect(line()).not.toBeNull();
    record.set("base_branch", "gone");
    expect(line()).toBeNull();
    record.set("base_branch", "main");
    const repo = record.store.registerRepo(HUMAN, null);
    record.store.comparedCommits.change(repo, () => ({ start: git(project, "rev-parse", "HEAD^"), all: 1, areas: {} }) as never);
    expect(line()).toBeNull();
  });

  test("names a bounded number of areas and groups, counts the rest, and leaves out an area that is gone", () => {
    const groups = GROUPS_NAMED_MAX + 1;
    const commits = branchOf(OLD, ...Array(groups + 1).fill(YOUNG));
    const nested = Array.from({ length: AREAS_NAMED_MAX + 1 }, (_, at) => `nested${at}`);
    withAreas({ ...Object.fromEntries(Array.from({ length: groups }, (_, at) => [`area${at}`, null])), ...Object.fromEntries(nested.map((name) => [name, "area0"])), other: null });
    for (let at = 0; at < groups; at++) compare(commits[0]!, commits[at + 1]!, `area${at}`);
    compare(commits[0]!, commits[1]!, "removed");
    const said = counts()!;
    expect(said).toStartWith(`${groups} for area0, nested0, nested1, nested2, nested3 and 2 more; ${groups - 1} for area1; `);
    expect(said).toEndWith(`; ${groups + 1} for all other areas but 1 not named here`);
    expect(said).not.toContain("removed");
  });

  test("groups areas by their count alone, and claims no count for those past the groups it names", () => {
    const groups = GROUPS_NAMED_MAX + 1;
    const commits = branchOf(OLD, ...Array(groups).fill(YOUNG));
    const names = Array.from({ length: groups }, (_, at) => `area${at}`);
    withAreas({ ...Object.fromEntries(names.map((name) => [name, null])), tied: null });
    // area0, area2 and `tied` have as many commits left, and not the same ones.
    names.forEach((name, at) => at > 0 && compare(commits[0]!, commits[at]!, name));
    compare(commits[0]!, commits[1]!, "area0");
    compareOne(commits[2]!, "area0");
    compareOne(commits[groups]!, "tied");
    compare(commits[0]!, commits[1]!, "tied");
    const said = counts()!;
    expect(said).toContain("4 for area0, area2, tied;");
    expect(said).not.toContain("not named");

    for (const name of ["area0", "tied"]) compare(commits[0]!, commits[groups]!, name);
    expect(counts()).toBe("5 for area1; 4 for area2; 3 for area3; 2 for area4; 1 for area5; 2 more areas not named here");
  });
});

describe("the session start", () => {
  const conceptOn = (anchor: string, repo?: string) =>
    runTool("code_graph_concept_set", record.store, PLANNER, { name: "Price rule", kind: "rule", body: "A rule.", anchors: [anchor], ...(repo === undefined ? {} : { repo }) }, { projectDir: project });
  const printedCommand = (section: string) => /Run `(\S+) index ([^`]*)`/.exec(section)![2]!;
  const run = (command: string) => spawnSync(process.execPath, [CLI_ENTRY, "index", ...command.split(" ")], { cwd: project, encoding: "utf8" });

  test("gives a command that runs as printed once the area is filled in, and the line goes when that lists nothing", async () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "billing/price.ts": "export const price = 1;\n" });
    commitFiles(project, { "billing/price.ts": "export const price = 2;\n" });
    await buildFirstGraph(project, record.store);
    await runTool("code_graph_area_set", record.store, PLANNER, { name: "billing", purpose: "Payments.", include: ["billing/**"] }, { projectDir: project });
    const section = projectMapSection(project, record.store, 40);
    expect(section).toContain("yet: 1 for all areas.");
    expect(run(printedCommand(section).replace("<your area>", "billing"))).toMatchObject({ status: 0, stderr: "" });
    expect(projectMapSection(project, record.store, 40)).not.toContain("not compared");
  });

  test("of a workspace says it for each repo that has commits left, and names the repo in the command", async () => {
    const policy = { base_branch: "main", checks: [] };
    for (const name of ["api", "web", "empty"]) {
      mkdirSync(path.join(project, name));
      gitRepo(path.join(project, name), { "price.ts": "export const price = 1;\n" });
      commitFiles(path.join(project, name), { "price.ts": "export const price = 2;\n" });
    }
    record.set("repos", { api: policy, web: policy, empty: policy });
    for (const name of ["api", "web", "empty"]) await buildFirstGraph(project, record.store, name);
    for (const name of ["api", "web"]) await conceptOn("price.ts", name);

    const section = projectMapSection(project, record.store, 40);
    const lineOf = (name: string, told = section) => told.split("\n").find((each) => each.startsWith(`- ${name} on`))!;
    expect(lineOf("api")).toMatch(/yet: 1\. Run `\S+ index api --new`, update what it lists, then run the command it ends with\.$/);
    expect(lineOf("web")).toContain(" index web --new`");
    expect(lineOf("empty")).not.toContain("not compared");
    const listing = run(printedCommand(lineOf("api")));
    expect(listing).toMatchObject({ status: 0, stderr: "" });
    expect(lineOf("api", projectMapSection(project, record.store, 40))).toContain("yet: 1.");
    const [, done] = /run: \S+ index (api .* --done)\n$/.exec(listing.stdout)!;
    expect(run(done!)).toMatchObject({ status: 0, stderr: "" });
    const after = projectMapSection(project, record.store, 40);
    expect(lineOf("api", after)).not.toContain("not compared");
    expect(lineOf("web", after)).toContain("not compared");
  });
});
