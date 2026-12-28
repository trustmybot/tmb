// `tmb index` as a person, the planner's shell or the dashboard runs it: the real command brings the graph up to date
// and lists what the named commits made outdated. The runs only read, so most share one project, built once,
// and the command runs in this process; the tests of its own process, such as its signals, start it.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ENTRIES_AT_ONCE_MAX } from "../../../src/cli/commands/index-command.ts";
import type { IndexLine, IndexOutcome } from "../../../src/engine/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { git } from "../../lib/git.ts";
import { knowledgeOf } from "../../lib/graph-knowledge.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";
import { until } from "../../lib/stand-in-process.ts";
import { TEST_AUTHOR } from "../../lib/values.ts";
import { programThatEnds, tmbHere } from "./graph-project-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const newFolder = () => realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-")));

const index = (project: string, ...args: string[]) => tmbHere(project, ["index", ...args]);
/** The same command as a process of its own. */
function indexChild(project: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "index", ...args], { cwd: project, encoding: "utf8" });
  return { status, stdout, stderr };
}
/** What the record remembers as compared in the project's one repo. */
const comparedIn = ({ store }: TestRecord) => {
  const repo = store.findRepo(null);
  return repo === null ? null : store.comparedCommits.of(repo);
};
const linesOf = (stdout: string) => stdout.trimEnd().split("\n").map((line) => JSON.parse(line) as IndexLine);
/** The last line of a run on a project whose graph is current: a program that only ends stands in for its build, which has nothing to do; the runs of `index` start the real one. */
const outcomeOf = async (project: string, ...args: string[]) => linesOf((await tmbHere(project, ["index", ...args, "--json"], { main: programThatEnds() })).stdout).at(-1) as IndexOutcome;
const outcome = (over: Partial<IndexOutcome>): IndexOutcome => ({ event: "outcome", state: "done", compared: null, areas: [], concepts: [], inOtherAreas: 0, outdatedBefore: 0, newFiles: [], newFilesInOtherAreas: 0, reason: null, ...over });

const WRITTEN_SINCE = (name: string, at: string, written: string, files: string[]) => ({
  name,
  reason: `changed in place: ${at}; written again since, at ${written} UTC: check that it covers this change`,
  files,
});

const priceFile = ({ price = "1", tax = ["  const share = 2;", "  const extra = 3;"], rate = "4" } = {}) =>
  ["export function priceOf() {", `  return ${price};`, "}", "", "export function taxOf() {", ...tax, "  return share;", "}", "", `export const RATE = ${rate};`, ""].join("\n");
const FILES = {
  ".gitignore": RECORD_IGNORE,
  "price.ts": priceFile(),
  "old.ts": "export function oldRule() {}\n",
  "kept.ts": "export function kept() {\n  return 1;\n}\n",
  "docs/pay.md": "# Pay\n",
  "billing/pay.ts": "export function pay() {\n  return 1;\n}\n",
  "billing/refunds/refund.ts": "export function refund() {}\n",
  "shop/a.ts": "export function a() {\n  return 1;\n}\n",
};

describe("the entries commits made outdated", () => {
  let project: string;
  let record: TestRecord;
  const commits: Record<"first" | "beside" | "inside" | "deletion" | "gone" | "grown" | "later" | "unmerged", string> = {} as never;
  /** Merges `files`, committed on a branch, as a pull request's merge commit. */
  const merge = (files: Record<string, string>, remove: string[] = []) => {
    git(project, "switch", "-q", "-c", "work");
    if (remove.length > 0) git(project, "rm", "-q", ...remove);
    commitFiles(project, files, "work");
    git(project, "switch", "-q", "main");
    git(project, "merge", "-q", "--no-ff", "-m", "merge", "work");
    git(project, "branch", "-q", "-D", "work");
    return git(project, "rev-parse", "HEAD");
  };

  beforeAll(async () => {
    project = newFolder();
    commits.first = gitRepo(project, FILES);
    record = openRecord({ base_branch: "main" }, project);
    await buildFirstGraph(project, record.store);
    const call = (name: string, input: Record<string, unknown>) => runTool(name, record.store, PLANNER, input, { projectDir: project });
    const concept = (name: string, anchor: string, more: object = {}) => call("code_graph_concept_set", { name, kind: "rule", body: "A rule.", anchors: [anchor], ...more });
    await call("code_graph_area_set", { name: "billing", purpose: "Payments.", include: ["billing/**"] });
    await call("code_graph_area_set", { name: "refunds", purpose: "Refunds.", include: ["billing/refunds/**"], parent: "billing" });
    await call("code_graph_area_set", { name: "shop", purpose: "The shop.", include: ["shop/**"] });
    await concept("Price rule", "price.ts#priceOf");
    await concept("Price rule, written again", "price.ts#priceOf");
    await concept("Tax rule", "price.ts#taxOf");
    await concept("Old rule", "old.ts#oldRule");
    await concept("Paid page", "kept.ts#kept", { design_page: "docs/pay.md" });
    await concept("Kept file", "kept.ts");
    await concept("Pay rule", "billing/pay.ts#pay");
    await concept("Shop rule", "shop/a.ts#a");
    // The texts are older than every commit but one, which is newer than them all.
    const db = record.openGraph();
    db.query("UPDATE concepts SET updated_at = CASE name WHEN 'Price rule, written again' THEN '2100-01-01T00:00:00.000Z' ELSE '2020-01-01T00:00:00.000Z' END").run();
    db.close();

    commits.beside = merge({ "price.ts": priceFile({ rate: "5" }) });
    commits.inside = merge({ "price.ts": priceFile({ rate: "5", price: "10" }) });
    commits.deletion = merge({ "price.ts": priceFile({ rate: "5", price: "10", tax: ["  const share = 2;"] }) });
    commits.gone = merge({}, ["old.ts", "docs/pay.md", "billing/refunds/refund.ts"]);
    commits.grown = merge({ "shop/b.ts": "export const b = 1;\n", "shop/a.ts": "export function a() {\n  return 2;\n}\n", "billing/pay.ts": "export function pay() {\n  return 2;\n}\n" });
    // Moves every line of price.ts down, and is a change of its own to it and to kept.ts.
    commits.later = merge({ "price.ts": `export const FIRST = 1;\nexport const SECOND = 2;\n${priceFile({ rate: "6", price: "10", tax: ["  const share = 2;"] })}`, "kept.ts": "export function kept() {\n  return 2;\n}\n" });
    git(project, "switch", "-q", "-c", "unmerged");
    commits.unmerged = commitFiles(project, { "new.ts": "export const n = 1;\n" });
    git(project, "switch", "-q", "main");
    await buildFirstGraph(project, record.store);
  });
  afterAll(() => {
    record.close();
    rmSync(project, { recursive: true, force: true });
  });

  /** All the graph marks: the areas billing, refunds and shop, and the concepts Old rule and Paid page. */
  const MARKED = 5;
  const CHANGED = (name: string, at: string, file: string) => ({ name, reason: `changed in place: ${at}; its text may still be true`, files: [file] });

  test("a merge older than the tip lists the concepts whose symbol it changed, one written again since with that time, and no later merge's change", async () => {
    expect(await outcomeOf(project, "--commits", commits.inside)).toEqual(
      outcome({
        compared: { from: commits.beside, to: commits.inside },
        concepts: [CHANGED("Price rule", "price.ts#priceOf", "price.ts"), WRITTEN_SINCE("Price rule, written again", "price.ts#priceOf", "2100-01-01 00:00", ["price.ts"])],
        outdatedBefore: MARKED,
      }),
    );
  });

  test("a line deleted inside a symbol is a change of it", async () => {
    expect((await outcomeOf(project, "--commits", commits.deletion)).concepts).toEqual([CHANGED("Tax rule", "price.ts#taxOf", "price.ts")]);
  });

  test("a change beside every anchored symbol of a file outdates nothing, which the text says, and earlier marks are a count", async () => {
    expect(await index(project, "--commits", commits.beside)).toEqual({
      status: 0,
      stdout: `Bringing the code graph up to date.\nCompared ${commits.first.slice(0, 12)}..${commits.beside.slice(0, 12)}.\nThese commits made no area or concept outdated.\nOutdated before these commits: ${MARKED} entries.\n`,
      stderr: "",
    });
  });

  test("a gone anchor, a gone design page and an area whose file was deleted are listed with the graph's reason", async () => {
    const { status, stdout } = await index(project, "--commits", commits.gone);
    expect(status).toBe(0);
    const tip = commits.later.slice(0, 12);
    expect(stdout).toEndWith(
      "Areas outdated by these commits:\n" +
        `- billing: holds 1 files at ${tip}, 2 when it was written; look at its patterns\n  Files: billing/refunds/refund.ts\n` +
        `- refunds: matches no file at ${tip}\n  Files: billing/refunds/refund.ts\n` +
        "Concepts outdated by these commits:\n" +
        `- Old rule: gone at ${tip}: old.ts#oldRule\n  Files: old.ts\n` +
        `- Paid page: design page gone at ${tip}: no file docs/pay.md\n  Files: docs/pay.md\n` +
        "Outdated before these commits: 1 entry.\n" +
        `Once they are settled, run: tmb index --commits ${commits.deletion}..${commits.gone} --done\n`,
    );
  });

  test("an area for review is listed with the files that came, and a file anchor with any change of its file", async () => {
    const grown = await outcomeOf(project, "--commits", commits.grown);
    expect(grown.areas).toEqual([{ name: "shop", reason: expect.stringMatching(/\S/) as unknown as string, files: ["shop/b.ts"] }]);
    expect(grown.concepts.map(({ name }) => name)).toEqual(["Pay rule", "Shop rule"]);
    // The mark of Paid page is an earlier one, but these commits changed its anchor, so it is listed with both.
    expect((await outcomeOf(project, "--commits", commits.later)).concepts).toEqual([
      { name: "Paid page", reason: expect.stringMatching(/^design page gone .*; changed in place: kept\.ts#kept$/) as unknown as string, files: ["kept.ts"] },
      CHANGED("Kept file", "kept.ts", "kept.ts"),
    ]);
  });

  test("--area lists its own entries, those nested in it and those in no area, and counts the others", async () => {
    const { areas, concepts, inOtherAreas, outdatedBefore, compared } = await outcomeOf(project, "--commits", `${commits.first}..main`, "--area", "billing");
    expect(compared).toEqual({ from: commits.first, to: commits.later });
    expect(areas.map(({ name }) => name)).toEqual(["billing", "refunds"]);
    expect(concepts.map(({ name }) => name).sort()).toEqual(["Kept file", "Old rule", "Paid page", "Pay rule", "Price rule", "Price rule, written again", "Tax rule"]);
    expect({ inOtherAreas, outdatedBefore }).toEqual({ inOtherAreas: 2, outdatedBefore: 0 });
    expect((await index(project, "--commits", commits.grown, "--area", "billing")).stdout).toContain("\nLeft to the planners of other areas: 2 entries.\nOutdated before these commits in the area billing: 4 entries.\n");
  });

  test("a root commit is compared against the empty tree", async () => {
    const { compared, concepts } = await outcomeOf(project, "--commits", commits.first);
    expect(compared).toEqual({ from: null, to: commits.first });
    expect(concepts.map(({ name }) => name)).toContain("Price rule");
  });

  test("with no commits it counts what is marked, in the whole repo or the area, and says how to name commits", async () => {
    const HOW = "To list what commits made outdated, name them: tmb index --commits <commit>, or <old>..<new>.\n";
    expect(indexChild(project)).toEqual({ status: 0, stdout: `Bringing the code graph up to date.\n${MARKED} entries are marked outdated.\n${HOW}`, stderr: "" });
    expect((await index(project, "--area", "shop")).stdout).toEndWith(`\n3 entries in the area shop are marked outdated.\n${HOW}`);
    expect(linesOf((await index(project, "--json")).stdout)).toEqual([{ event: "step", step: "building" }, outcome({ outdatedBefore: MARKED })]);
  });

  test("a commit git does not know, one that is not on the base branch and an unknown area are refused in one line", async () => {
    const refused = async (reason: string, ...args: string[]) => {
      const { status, stderr } = await index(project, ...args);
      expect({ status, stderr }).toEqual({ status: 1, stderr: `tmb index: ${reason}\n` });
    };
    await refused('git knows no commit "nope" in this repo', "--commits", "nope");
    await refused('git knows no commit "nope" in this repo', "--commits", "nope..main");
    await refused(`the commit "unmerged" is not on the base branch as the code graph holds it, at ${commits.later.slice(0, 12)}`, "--commits", "main..unmerged");
    await refused('no area "nope" in the code graph; its areas are tests, billing, refunds, shop', "--area", "nope");
    const { stdout } = await index(project, "--commits", "nope", "--json");
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", reason: 'git knows no commit "nope" in this repo' })]);
  });

  test("a worker's session may run it, as it may any lookup, and no run starts", () => {
    record.store.openSession({ host: "claude-code", hostSessionId: "inside", role: "worker" });
    const { status } = spawnSync(process.execPath, [CLI_ENTRY, "index"], { cwd: project, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "inside" } });
    expect(status).toBe(0);
    expect(record.store.unendedRuns()).toEqual([]);
  });
});

describe("concepts written after a later merge", () => {
  let project: string;
  let record: TestRecord;
  let first: string;
  let second: string;
  const source = (name: string, value: number) => `export function ${name}() {\n  return ${value};\n}\n`;
  const mergeAt = (at: string, files: Record<string, string>) => {
    git(project, "switch", "-q", "-c", "work");
    commitFiles(project, files, "work");
    git(project, "switch", "-q", "main");
    const { name, email } = TEST_AUTHOR;
    const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: at };
    expect(spawnSync("git", ["-c", "commit.gpgsign=false", "merge", "-q", "--no-ff", "-m", "merge", "work"], { cwd: project, env }).status).toBe(0);
    git(project, "branch", "-q", "-D", "work");
    return git(project, "rev-parse", "HEAD");
  };

  beforeAll(async () => {
    project = newFolder();
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "price.ts": source("priceOf", 1), "tax.ts": source("taxOf", 1) });
    first = mergeAt("2026-01-01T00:00:00Z", { "price.ts": source("priceOf", 2) });
    second = mergeAt("2026-01-03T00:00:00Z", { "price.ts": source("priceOf", 3) });
    mergeAt("2026-01-05T00:00:00Z", { "tax.ts": source("taxOf", 2) });
    record = openRecord({ base_branch: "main" }, project);
    await buildFirstGraph(project, record.store);
    const conceptAt = async (name: string, updatedAt: string, anchors: string[]) => {
      await runTool("code_graph_concept_set", record.store, PLANNER, { name, kind: "rule", body: "A rule.", anchors }, { projectDir: project });
      const db = record.openGraph();
      db.query("UPDATE concepts SET updated_at = ? WHERE name = ?").run(updatedAt, name);
      db.close();
    };
    await conceptAt("Price rule", "2026-01-04T07:19:42.000Z", ["price.ts#priceOf"]);
    await conceptAt("Total, after one file", "2026-01-04T07:19:42.000Z", ["price.ts#priceOf", "tax.ts#taxOf"]);
    await conceptAt("Total, after both files", "2026-01-06T23:59:59.000Z", ["price.ts#priceOf", "tax.ts#taxOf"]);
  });
  afterAll(() => {
    record.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("of two merges that change one symbol, each lists the concept written after both", async () => {
    for (const merged of [first, second]) {
      expect((await outcomeOf(project, "--commits", merged)).concepts).toContainEqual(WRITTEN_SINCE("Price rule", "price.ts#priceOf", "2026-01-04 07:19", ["price.ts"]));
    }
  });

  test("a concept of several changed files is written again since only when its text is newer than the change of each", async () => {
    const { concepts } = await outcomeOf(project, "--commits", `${first}..main`);
    const [after, one] = ["Total, after both files", "Total, after one file"].map((name) => concepts.find((each) => each.name === name));
    const files = ["price.ts", "tax.ts"];
    expect(after).toEqual(WRITTEN_SINCE("Total, after both files", "price.ts#priceOf, tax.ts#taxOf", "2026-01-06 23:59", files));
    expect(one).toEqual({ name: "Total, after one file", reason: "changed in place: price.ts#priceOf, tax.ts#taxOf; its text may still be true", files });
  });
});

describe("what counts as compared", () => {
  let project: string;
  let record: TestRecord;
  let commits: [string, string, string, string];
  const SHOP = "the shop's";
  const PRICE = "export const price = 1;\n";

  beforeEach(async () => {
    project = newFolder();
    const first = gitRepo(project, { ".gitignore": RECORD_IGNORE, "billing/pay.ts": "export const pay = 0;\n", "shop/price.ts": PRICE });
    const pay = (value: number) => commitFiles(project, { "billing/pay.ts": `export const pay = ${value};\n` });
    commits = [first, pay(1), pay(2), pay(3)];
    record = openRecord({ base_branch: "main" }, project);
    await buildFirstGraph(project, record.store);
    const call = (name: string, input: Record<string, unknown>) => runTool(name, record.store, PLANNER, input, { projectDir: project });
    await call("code_graph_area_set", { name: "billing", purpose: "Payments.", include: ["billing/**"] });
    await call("code_graph_area_set", { name: SHOP, purpose: "The shop.", include: ["shop/**"] });
    await call("code_graph_concept_set", { name: "Pay rule", kind: "rule", body: "A rule.", anchors: ["billing/pay.ts"] });
  });
  afterEach(() => {
    record.close();
    rmSync(project, { recursive: true, force: true });
  });

  /** Runs the last line's command in a shell, as printed but for the program, which is this checkout. */
  const runDone = (stdout: string) => {
    const [, args] = /\nOnce they are settled, run: tmb (index .* --done)\n$/.exec(stdout)!;
    const { status, stdout: said, stderr } = spawnSync("sh", ["-c", `"$0" "$1" ${args}`, process.execPath, CLI_ENTRY], { cwd: project, encoding: "utf8" });
    return { status, stdout: said, stderr };
  };
  const short = (commit: string) => commit.slice(0, 12);

  test("a run without commits stores nothing, one that lists entries only where counting starts; the --done it prints is remembered, for the area or for all", async () => {
    const [first, second, third, newest] = commits;
    expect((await index(project)).status).toBe(0);
    expect(comparedIn(record)).toBeNull();
    const listing = await index(project, "--commits", third, "--area", "billing");
    expect(listing).toMatchObject({ status: 0, stderr: "" });
    expect((await index(project, "--commits", "nope")).status).toBe(1);
    expect(comparedIn(record)).toEqual({ start: first, all: [], areas: {} });

    expect(runDone(listing.stdout)).toEqual({ status: 0, stdout: `Remembered ${short(second)}..${short(third)} as compared for the area billing.\n`, stderr: "" });
    expect(comparedIn(record)).toEqual({ start: first, all: [], areas: { billing: [{ after: second, to: third }] } });
    expect(runDone((await index(project, "--commits", `${first}..main`)).stdout)).toEqual({ status: 0, stdout: `Remembered ${short(first)}..${short(newest)} as compared for all areas.\n`, stderr: "" });
    expect(comparedIn(record)).toEqual({ start: newest, all: [], areas: {} });
  });

  test("--new stores where counting starts too, with nothing marked as compared", async () => {
    expect(await index(project, "--new")).toMatchObject({ status: 0, stderr: "" });
    expect(comparedIn(record)).toEqual({ start: commits[0], all: [], areas: {} });
  });

  test("a commit inside a merged branch lists its entries and prints no --done, but why there is none; the merge prints one that runs", async () => {
    git(project, "switch", "-q", "-c", "work");
    const inside = commitFiles(project, { "billing/pay.ts": "export const pay = 4;\n" });
    git(project, "switch", "-q", "main");
    git(project, "-c", "user.name=t", "-c", "user.email=t@example.com", "merge", "-q", "--no-ff", "-m", "merge", "work");

    const listing = await index(project, "--commits", inside);
    expect(listing).toMatchObject({ status: 0, stderr: "" });
    expect(listing.stdout).toContain("- Pay rule: ");
    expect(listing.stdout).not.toContain("--done");
    expect(listing.stdout).toEndWith("\nA session start does not count these commits, so there is nothing to mark as compared.\n");
    expect((await index(project, "--commits", inside, "--done")).status).toBe(1);

    expect(runDone((await index(project, "--commits", "main")).stdout).status).toBe(0);
  });

  test("the --done of an area whose name starts with a dash runs as printed", async () => {
    await runTool("code_graph_area_set", record.store, PLANNER, { name: "-old pay", purpose: "Payments.", include: ["billing/**"] }, { projectDir: project });
    expect(runDone((await index(project, "--commits", "main", "--area=-old pay")).stdout)).toMatchObject({ status: 0, stderr: "" });
  });

  test("a run that lists none is remembered by itself, also when it counts entries of other areas", async () => {
    const [first, , , newest] = commits;
    const { status, stdout, stderr } = await index(project, "--commits", `${first}..${newest}`, "--area", SHOP);
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout).toEndWith("Left to the planners of other areas: 1 entry.\n");
    expect(comparedIn(record)!.areas).toEqual({ [SHOP]: [{ after: first, to: newest }] });
  });

  test("what lies in no area but the built-in tests area is listed for every area, and its commit counts for each until its own --done", async () => {
    const call = (name: string, input: Record<string, unknown>) => runTool(name, record.store, PLANNER, input, { projectDir: project });
    const server = (port: number) => ({ "tests/lib/server.ts": `export function standIn() {\n  return ${port};\n}\n` });
    const before = commitFiles(project, { ...server(1), "qa/a.ts": "export function a() {}\n" });
    await buildFirstGraph(project, record.store);
    await call("code_graph_concept_set", { name: "Stand-in server", kind: "rule", body: "A rule.", anchors: ["tests/lib/server.ts#standIn"] });
    await call("code_graph_area_set", { name: "tests", purpose: "The tests.", include: [], symbols: [{ path: "qa/a.ts", name: "a" }] });
    expect((await index(project, "--commits", `${commits[0]}..${before}`, "--done")).status).toBe(0);
    git(project, "rm", "-q", "qa/a.ts");
    const changed = commitFiles(project, server(2));

    for (const area of ["billing", SHOP]) {
      const listing = await index(project, "--new", "--area", area);
      expect(listing.stdout).toContain("\n- tests: ");
      expect(listing.stdout).toContain("\n- Stand-in server: changed in place: tests/lib/server.ts#standIn;");
      expect(listing.stdout).not.toContain("Left to the planners");
      expect((await outcomeOf(project, "--new", "--area", area)).compared).toEqual({ from: before, to: changed });
      expect(runDone(listing.stdout)).toMatchObject({ status: 0, stderr: "" });
      expect((await outcomeOf(project, "--new", "--area", area)).compared).toBeNull();
    }
    expect((await outcomeOf(project, "--new")).compared).toBeNull();
  });

  test("--new compares from the first commit left for the area, or for any area, to the newest, and says when none is left", async () => {
    const [first, second, , newest] = commits;
    expect((await index(project, "--commits", second, "--area", "billing", "--done")).status).toBe(0);
    expect((await outcomeOf(project, "--new", "--area", "billing")).compared).toEqual({ from: second, to: newest });
    const all = await index(project, "--new");
    expect(all.stdout).toContain(`Compared ${short(first)}..${short(newest)}.\n`);

    expect(runDone(all.stdout).status).toBe(0);
    expect(await index(project, "--new")).toEqual({ status: 0, stdout: "Bringing the code graph up to date.\nNo base commit is left to compare.\n", stderr: "" });
    expect((await index(project, "--new", "--area", "billing")).stdout).toEndWith("\nNo base commit is left to compare for the area billing.\n");
    expect(linesOf((await index(project, "--new", "--json")).stdout)).toEqual([{ event: "step", step: "building" }, outcome({})]);
    expect((await index(project, "--new", "--area", "nope")).status).toBe(1);
  });

  test("--done lists and builds nothing, and refuses an unknown area or commit and a range with no base commit", async () => {
    const [first, , , newest] = commits;
    const refused = async (reason: string, ...args: string[]) => expect(await index(project, ...args, "--done")).toEqual({ status: 1, stdout: "", stderr: `tmb index: ${reason}\n` });
    await refused('git knows no commit "nope" in this repo', "--commits", "nope");
    await refused(`no area "nope" in the code graph; its areas are tests, billing, ${SHOP}`, "--commits", newest, "--area", "nope");
    await refused(`nothing to remember: "${newest}..${newest}" holds no base commit with its whole change`, "--commits", `${newest}..${newest}`);
    expect(comparedIn(record)).toBeNull();
    expect(linesOf((await index(project, "--commits", `${first}..main`, "--done", "--json")).stdout)).toEqual([outcome({ compared: { from: first, to: newest } })]);
    expect(comparedIn(record)).toEqual({ start: newest, all: [], areas: {} });
  });

  test("--done without --commits or with --new, and --new with --commits, are usage errors", async () => {
    for (const args of [["--done"], ["--new", "--done"], ["--new", "--commits", "main"]]) expect(await index(project, ...args)).toMatchObject({ status: 2, stdout: "" });
  });

  test("a list over the limit says that it can be worked off in parts, before its --done", async () => {
    const PARTS = "They can be worked off in parts:";
    expect((await index(project, "--commits", "main")).stdout).not.toContain(PARTS);
    for (let count = 0; count < ENTRIES_AT_ONCE_MAX; count++) {
      await runTool("code_graph_concept_set", record.store, PLANNER, { name: `Rule ${count}`, kind: "rule", body: "A rule.", anchors: ["billing/pay.ts"] }, { projectDir: project });
    }
    const lines = (await index(project, "--commits", "main")).stdout.trimEnd().split("\n");
    expect(lines.at(-2)).toStartWith(`These are ${ENTRIES_AT_ONCE_MAX + 1} entries. ${PARTS}`);
    expect(lines.at(-1)).toEndWith(" --done");
  });
});

describe("the code files commits added that no concept covers", () => {
  let project: string;
  let record: TestRecord;
  let first: string;
  let added: string;
  const rule = (name: string) => `export function ${name}(${name}Given: number) {\n  return ${name}Given > ${name.length};\n}\n`;
  const call = (name: string, input: Record<string, unknown>) => runTool(name, record.store, PLANNER, input, { projectDir: project });
  const short = (commit: string) => commit.slice(0, 12);
  const doneOf = (stdout: string) => /\nOnce they are settled, run: tmb index (.* --done)\n$/.exec(stdout)![1]!.split(" ");

  /** A project of `files` with an area for each folder given, by its name, and its parent. */
  const projectOf = async (files: Record<string, string>, areas: Record<string, { include: string; parent?: string }>) => {
    project = newFolder();
    first = gitRepo(project, { ".gitignore": RECORD_IGNORE, ...files });
    record = openRecord({ base_branch: "main" }, project);
    await buildFirstGraph(project, record.store);
    for (const [name, { include, ...parent }] of Object.entries(areas)) await call("code_graph_area_set", { name, purpose: "An area.", include: [include], ...parent });
  };
  afterEach(() => {
    record.close();
    rmSync(project, { recursive: true, force: true });
  });

  describe("in areas that keep their size", () => {
    beforeEach(async () => {
      const old = (folder: string, count: number) => Object.fromEntries(Array.from({ length: count }, (_, at) => [`${folder}/old${at}.ts`, rule(`${folder.replace("/", "")}Old${at}`)]));
      await projectOf(
        { ...old("billing", 20), ...old("billing/refunds", 8), ...old("shop", 8), ...old("tests", 8) },
        { billing: { include: "billing/**" }, "billing/refunds": { include: "billing/refunds/**", parent: "billing" }, shop: { include: "shop/**" } },
      );
      added = commitFiles(project, {
        "billing/discount.ts": rule("discount"),
        "billing/refunds/limit.ts": rule("limit"),
        "shop/shipping.ts": rule("shipping"),
        "billing/covered.ts": rule("covered"),
        "billing/index.ts": 'export { discount } from "./discount.ts";\n',
        "billing/types.ts": "export interface Bill {\n  total(tax: number): number;\n}\n",
        "tests/pay.test.ts": rule("payTest"),
      });
      await buildFirstGraph(project, record.store);
      await call("code_graph_concept_set", { name: "Covered", kind: "rule", body: "A rule.", anchors: ["billing/covered.ts#covered"] });
    });

    const compared = () => ({ from: first, to: added });

    test("are named with --commits and --new, apart from the entries, and in --json", async () => {
      const newFiles = ["billing/discount.ts", "billing/refunds/limit.ts", "shop/shipping.ts"];
      const listing = await index(project, "--commits", added);
      expect(listing).toMatchObject({ status: 0, stderr: "" });
      expect(listing.stdout).toEndWith(
        `\nNew files with no concept:\n${newFiles.map((file) => `- ${file}\n`).join("")}Once they are settled, run: tmb index --commits ${first}..${added} --done\n`,
      );
      for (const args of [["--commits", added], ["--new"]]) expect(await outcomeOf(project, ...args)).toMatchObject({ compared: compared(), areas: [], newFiles, newFilesInOtherAreas: 0 });
    });

    test("with --area are those of the area and the ones nested in it, with the others only counted", async () => {
      expect(await outcomeOf(project, "--commits", added, "--area", "billing")).toMatchObject({ newFiles: ["billing/discount.ts", "billing/refunds/limit.ts"], newFilesInOtherAreas: 1 });
      expect(await outcomeOf(project, "--commits", added, "--area", "billing/refunds")).toMatchObject({ newFiles: ["billing/refunds/limit.ts"], newFilesInOtherAreas: 2 });
      const { stdout } = await index(project, "--commits", added, "--area", "billing");
      expect(stdout).toContain("\nNew files with no concept in other areas: 1.\n");
      expect(stdout).not.toContain("shipping");
    });

    test("in no area are named for every area", async () => {
      const loose = commitFiles(project, { "loose.ts": rule("loose") });
      await buildFirstGraph(project, record.store);
      for (const area of ["billing", "shop"]) expect(await outcomeOf(project, "--commits", loose, "--area", area)).toMatchObject({ newFiles: ["loose.ts"], newFilesInOtherAreas: 0 });
    });

    test("keep a run from being remembered until its --done, after which --new names them no more", async () => {
      const listing = await index(project, "--new", "--area", "shop");
      expect(comparedIn(record)).toEqual({ start: first, all: [], areas: {} });
      expect(await index(project, ...doneOf(listing.stdout))).toMatchObject({ status: 0, stdout: `Remembered ${short(first)}..${short(added)} as compared for the area shop.\n` });
      expect(await outcomeOf(project, "--new", "--area", "shop")).toEqual(outcome({}));
    });
  });

  test("a run that only counts new files of other areas is remembered by itself", async () => {
    await projectOf({ "billing/pay.ts": rule("pay"), "shop/a.ts": rule("a"), "shop/b.ts": rule("b"), "shop/c.ts": rule("c"), "shop/d.ts": rule("d") }, { billing: { include: "billing/**" }, shop: { include: "shop/**" } });
    added = commitFiles(project, { "shop/shipping.ts": rule("shipping") });
    await buildFirstGraph(project, record.store);
    const { stdout } = await index(project, "--commits", added, "--area", "billing");
    expect(stdout).toEndWith("\nThese commits made no area or concept in the area billing outdated.\nNew files with no concept in other areas: 1.\n");
    expect(comparedIn(record)!.areas).toEqual({ billing: [{ after: first, to: added }] });
  });

  test("stand apart from the warning that their area's size moved", async () => {
    await projectOf({ "shop/a.ts": rule("a") }, { shop: { include: "shop/**" } });
    added = commitFiles(project, { "shop/shipping.ts": rule("shipping") });
    await buildFirstGraph(project, record.store);
    const found = await outcomeOf(project, "--commits", added);
    expect(found).toMatchObject({ areas: [{ name: "shop", files: ["shop/shipping.ts"] }], newFiles: ["shop/shipping.ts"] });
    expect((await index(project, "--commits", added)).stdout).toMatch(/\nAreas outdated by these commits:\n- shop: .*\n {2}Files: shop\/shipping\.ts\nNew files with no concept:\n- shop\/shipping\.ts\nOnce they are settled, run: /);
  });

  test("count towards the advice to work a long list off in parts", async () => {
    await projectOf({ "a.ts": rule("a") }, {});
    added = commitFiles(project, Object.fromEntries(Array.from({ length: ENTRIES_AT_ONCE_MAX + 1 }, (_, at) => [`rule${at}.ts`, rule(`rule${at}`)])));
    await buildFirstGraph(project, record.store);
    expect((await index(project, "--commits", added)).stdout).toContain(`\nThese are ${ENTRIES_AT_ONCE_MAX + 1} entries and new files. They can be worked off in parts:`);
  });
});

describe("the build", () => {
  let project: string;
  let record: TestRecord;
  afterEach(() => {
    record.close();
    rmSync(project, { recursive: true, force: true });
  });

  test("a repo with no commit has no graph to read, which fails", () => {
    project = newFolder();
    git(project, "init", "-q", "-b", "main");
    record = openRecord({ base_branch: "main" }, project);
    const { status, stdout } = indexChild(project, "--json");
    expect(status).toBe(1);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", reason: expect.stringMatching(/\S/) as unknown as string })]);
  });

  test.skipIf(process.platform === "win32").each([["SIGINT", 130], ["SIGTERM", 143]] as const)("%s ends it, and the outcome is the last line", async (signal, code) => {
    project = newFolder();
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.ts": "export const a = 1;\n" });
    record = openRecord({ base_branch: "main" }, project);
    // Another process holds the claim, so the build waits for it until it is stopped.
    writeFileSync(path.join(project, ".tmb", "graph-tools.claim"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const child = spawn(process.execPath, [CLI_ENTRY, "index", "--commits", "main", "--json"], { cwd: project, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
    await until(() => stdout.includes('"building"'));
    child.kill(signal);
    expect(await ended).toBe(code);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "stopped" })]);
    expect(comparedIn(record)).toBeNull();
  });

  test("a workspace needs a repo's name and builds that one alone; a project of one repo takes none", async () => {
    project = newFolder();
    const files = { "a.ts": "export const a = 1;\n" };
    for (const name of ["api", "web"]) mkdirSync(path.join(project, name));
    const head = gitRepo(path.join(project, "api"), files);
    gitRepo(path.join(project, "web"), files);
    const policy = { base_branch: "main", checks: [] };
    record = openRecord({ repos: { api: policy, web: policy } }, project);
    expect(await index(project)).toMatchObject({ status: 1, stderr: expect.stringContaining("name one of its repos: api, web") });
    expect(await index(project, "nope")).toMatchObject({ status: 1, stderr: expect.stringContaining('no repo "nope" in this workspace; its repos are api, web') });
    expect((await index(project, "api", "web")).status).toBe(2);
    expect(await index(project, "api")).toMatchObject({ status: 0, stdout: expect.stringContaining("No area or concept is marked outdated.") });
    expect(knowledgeOf(record, "api").commit).toBe(head);
    expect(knowledgeOf(record, "web").commit).toBeUndefined();
  });
});
