// What `tmb index --commits` remembers as compared, and what a planner's session start says is left.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { upsertArea } from "../../../../src/engine/graph/index.ts";
import { runningName } from "../../../../src/engine/platform/index.ts";
import { AREAS_NAMED_MAX, GROUPS_NAMED_MAX, notComparedLine, rememberCompared, WITHOUT_AREA_NOTE } from "../../../../src/engine/session/compared-commits.ts";
import { projectMapSection } from "../../../../src/engine/session/index.ts";
import { repoOfRow } from "../../../../src/engine/workspace/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { CLI_ENTRY } from "../../../lib/paths.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../../lib/record.ts";
import { TEST_AUTHOR } from "../../../lib/values.ts";

setDefaultTimeout(30_000);

const NOW = new Date("2026-06-30T12:00:00Z");
const HUMAN = { kind: "human" } as const;
const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const YOUNG = 1;
const OLD = 10;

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
    return notComparedLine(db, record.store, theRepo(), now);
  } finally {
    db.close();
  }
}
/** The part of the line that counts, such as "2 for all areas since <commit>". */
const counts = (now = NOW) => /yet: (.*?)\. Run /.exec(line(now) ?? "")?.[1] ?? null;
const short = (commit: string | undefined) => commit!.slice(0, 12);

describe("with nothing remembered", () => {
  test("counting starts at the last base commit older than a week, and the line gives the command", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    expect(line()).toBe(
      `Base commits not compared with the areas and concepts yet: 2 for all areas since ${short(commits[1])}. ` +
        `Run \`${runningName()} index --commits ${short(commits[1])}..${short(commits[3])} --area <your area>\` and update what it lists.`,
    );
  });

  test("a younger branch counts from its first commit", () => {
    const [first] = branchOf(3, 2, 1);
    withAreas({ billing: null });
    expect(counts()).toBe(`2 for all areas since ${short(first)}`);
  });

  test("a branch whose newest commit is older than a week, or that has one commit, has none left", () => {
    branchOf(YOUNG);
    withAreas({ billing: null });
    expect(line()).toBeNull();
    expect(line(new Date("2027-01-01T00:00:00Z"))).toBeNull();
  });

  test("the first run fixes the start, so it no longer moves with the date, also when it compared only older commits", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    expect(kept()).toEqual({ start: commits[1]!, all: [], areas: {} });
    expect(counts(new Date("2027-01-01T00:00:00Z"))).toBe(`2 for all areas since ${short(commits[1])}`);
  });
});

describe("what counts as compared", () => {
  test("a run for one area leaves its commits for the areas outside it, and not for those nested in it", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null, refunds: "billing", invoices: "billing", shop: null });
    compare(commits[0]!, commits[2]!, "billing");
    expect(counts()).toBe(`1 for billing, invoices, refunds since ${short(commits[2])}; 3 for all other areas since ${short(commits[0])}`);
    expect(line()).toContain(`--commits ${short(commits[0])}..${short(commits[3])} --area <your area>\` and update what it lists; the commit named for your area may start the range instead.`);
    compare(commits[2]!, commits[3]!, "refunds");
    expect(counts()).toBe(`1 for billing, invoices since ${short(commits[2])}; 0 for refunds; 3 for all other areas since ${short(commits[0])}`);
  });

  test("a run without an area leaves its commits for none, and with nothing left the line and the kept ranges go", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    compareOne(commits[1]!);
    expect(counts()).toBe(`1 for all areas since ${short(commits[1])}`);
    compareOne(commits[2]!);
    expect(line()).toBeNull();
    expect(kept()).toEqual({ start: commits[2]!, all: [], areas: {} });
    const next = commit();
    expect(line()).toContain(`${short(commits[2])}..${short(next)}`);
  });

  test("once every area had a run of its own, no other area is named, and with none left the line goes", () => {
    const commits = branchOf(OLD, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    expect(counts()).toBe(`0 for billing; 1 for all other areas since ${short(commits[0])}`);
    compareOne(commits[1]!, "shop");
    expect(line()).toBeNull();
  });

  test("the command starts at the earliest commit left for any area, also when that area has fewer left", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null, shop: null });
    compare(commits[1]!, commits[4]!, "billing");
    compare(commits[0]!, commits[2]!, "shop");
    expect(counts()).toBe(`2 for shop since ${short(commits[2])}; 1 for billing since ${short(commits[0])}`);
    expect(line()).toContain(`--commits ${short(commits[0])}..${short(commits[4])} `);
  });

  test("a commit compared after a gap is not counted again, and the older ones stay counted until compared", () => {
    const commits = branchOf(OLD, YOUNG, YOUNG, YOUNG, YOUNG);
    withAreas({ billing: null });
    compareOne(commits[3]!);
    expect(counts()).toBe(`3 for all areas since ${short(commits[0])}`);
    compareOne(commits[1]!);
    expect(counts()).toBe(`2 for all areas since ${short(commits[1])}`);
    compareOne(commits[2]!);
    expect(counts()).toBe(`1 for all areas since ${short(commits[3])}`);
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
    expect(counts()).toBe(`2 for all areas since ${short(first)}`);
    compareOne(merge);
    expect(counts()).toBe(`1 for all areas since ${short(first)}`);
    expect(kept()!.all).toEqual([{ after: beside, to: merge }]);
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
  test("counts from the never compared start again when it lost the commit counted from, and a new run is kept", () => {
    const commits = branchOf(20, OLD, YOUNG, YOUNG);
    withAreas({ billing: null });
    compare(commits[1]!, commits[3]!);
    expect(line()).toBeNull();
    git(project, "reset", "-q", "--hard", commits[1]!);
    const [replaced, newest] = [commit(), commit()];
    expect(counts()).toBe(`2 for all areas since ${short(commits[1])}`);
    compareOne(replaced);
    expect(kept()).toEqual({ start: replaced, all: [], areas: {} });
    expect(line()).toContain(`${short(replaced)}..${short(newest)}`);
  });

  test("counts an area from the start when only its commits are gone, and git no longer holding a commit is no error", () => {
    const commits = branchOf(OLD, YOUNG);
    withAreas({ billing: null, shop: null });
    compareOne(commits[1]!, "billing");
    git(project, "reset", "-q", "--hard", commits[0]!);
    commit();
    expect(counts()).toBe(`1 for all areas since ${short(commits[0])}`);
    record.store.comparedCommits.change(record.store.findRepo(null)!, () => ({ start: "0".repeat(39) + "1", all: [], areas: {} }));
    expect(counts()).toBe(`1 for all areas since ${short(commits[0])}`);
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
    expect(said).toStartWith(`${groups} for area0, nested0, nested1, nested2, nested3 and 2 more since ${short(commits[1])}; ${groups - 1} for area1 since`);
    expect(said).toEndWith(`; fewer for 1 more area; ${groups + 1} for all other areas since ${short(commits[0])}`);
    expect(said).not.toContain("removed");
  });
});

describe("the session start", () => {
  const conceptOn = (anchor: string, repo?: string) =>
    runTool("code_graph_concept_set", record.store, PLANNER, { name: "Price rule", kind: "rule", body: "A rule.", anchors: [anchor], ...(repo === undefined ? {} : { repo }) }, { projectDir: project });
  const printedCommand = (section: string) => /Run `(\S+) index ([^`]*)`/.exec(section)![2]!;
  const run = (command: string) => spawnSync(process.execPath, [CLI_ENTRY, "index", ...command.split(" ")], { cwd: project, encoding: "utf8" });

  test("gives a command that runs as printed once the area is filled in, and the line goes when none is left", async () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "billing/price.ts": "export const price = 1;\n" });
    commitFiles(project, { "billing/price.ts": "export const price = 2;\n" });
    await buildFirstGraph(project, record.store);
    await runTool("code_graph_area_set", record.store, PLANNER, { name: "billing", purpose: "Payments.", include: ["billing/**"] }, { projectDir: project });
    const section = projectMapSection(project, record.store, 40);
    expect(section).toContain("1 for all areas since");
    expect(section).toEndWith(WITHOUT_AREA_NOTE);
    expect(run(printedCommand(section).replace("<your area>", "billing"))).toMatchObject({ status: 0, stderr: "" });
    expect(projectMapSection(project, record.store, 40)).not.toContain("not compared");
  });

  test("of a workspace says it for each repo that has commits left, names the repo in the command, and says the note once", async () => {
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
    const lineOf = (name: string) => section.split("\n").find((each) => each.startsWith(`- ${name} on`))!;
    expect(lineOf("api")).toMatch(/yet: 1 since \w{12}\. Run `\S+ index api --commits \w{12}\.\.\w{12}` and update what it lists\.$/);
    expect(lineOf("web")).toContain(" index web --commits ");
    expect(lineOf("empty")).not.toContain("not compared");
    expect(section.split(WITHOUT_AREA_NOTE)).toHaveLength(2);
    expect(run(printedCommand(lineOf("api")))).toMatchObject({ status: 0, stderr: "" });
    const after = projectMapSection(project, record.store, 40);
    expect(after).not.toContain(" index api ");
    expect(after).toContain(" index web ");
  });
});
