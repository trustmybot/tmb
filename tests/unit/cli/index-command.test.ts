// `tmb index` as a person, the planner's shell or the dashboard runs it: the real command brings the graph up to date
// and lists what the named commits made outdated. The runs only read, so most share one project, built once.
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { IndexLine, IndexOutcome } from "../../../src/engine/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { git } from "../../lib/git.ts";
import { knowledgeOf } from "../../lib/graph-knowledge.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";
import { until } from "../../lib/stand-in-process.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
const newFolder = () => realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-index-")));

function index(project: string, ...args: string[]) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [CLI_ENTRY, "index", ...args], { cwd: project, encoding: "utf8" });
  return { status, stdout, stderr };
}
const linesOf = (stdout: string) => stdout.trimEnd().split("\n").map((line) => JSON.parse(line) as IndexLine);
const outcomeOf = (project: string, ...args: string[]) => linesOf(index(project, ...args, "--json").stdout).at(-1) as IndexOutcome;
const outcome = (over: Partial<IndexOutcome>): IndexOutcome => ({ event: "outcome", state: "done", compared: null, areas: [], concepts: [], inOtherAreas: 0, outdatedBefore: 0, reason: null, ...over });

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

  test("a merge older than the tip lists the concept whose symbol it changed, not one written again since, and no later merge's change", () => {
    expect(outcomeOf(project, "--commits", commits.inside)).toEqual(
      outcome({ compared: { from: commits.beside, to: commits.inside }, concepts: [CHANGED("Price rule", "price.ts#priceOf", "price.ts")], outdatedBefore: MARKED }),
    );
  });

  test("a line deleted inside a symbol is a change of it", () => {
    expect(outcomeOf(project, "--commits", commits.deletion).concepts).toEqual([CHANGED("Tax rule", "price.ts#taxOf", "price.ts")]);
  });

  test("a change beside every anchored symbol of a file outdates nothing, which the text says, and earlier marks are a count", () => {
    expect(index(project, "--commits", commits.beside)).toEqual({
      status: 0,
      stdout: `Bringing the code graph up to date.\nCompared ${commits.first.slice(0, 12)}..${commits.beside.slice(0, 12)}.\nThese commits made no area or concept outdated.\nOutdated before these commits: ${MARKED} entries.\n`,
      stderr: "",
    });
  });

  test("a gone anchor, a gone design page and an area whose file was deleted are listed with the graph's reason", () => {
    const { status, stdout } = index(project, "--commits", commits.gone);
    expect(status).toBe(0);
    const tip = commits.later.slice(0, 12);
    expect(stdout).toEndWith(
      "Areas outdated by these commits:\n" +
        `- billing: holds 1 files at ${tip}, 2 when it was written; look at its patterns\n  Files: billing/refunds/refund.ts\n` +
        `- refunds: matches no file at ${tip}\n  Files: billing/refunds/refund.ts\n` +
        "Concepts outdated by these commits:\n" +
        `- Old rule: gone at ${tip}: old.ts#oldRule\n  Files: old.ts\n` +
        `- Paid page: design page gone at ${tip}: no file docs/pay.md\n  Files: docs/pay.md\n` +
        "Outdated before these commits: 1 entry.\n",
    );
  });

  test("an area for review is listed with the files that came, and a file anchor with any change of its file", () => {
    const grown = outcomeOf(project, "--commits", commits.grown);
    expect(grown.areas).toEqual([{ name: "shop", reason: expect.stringMatching(/\S/) as unknown as string, files: ["shop/b.ts"] }]);
    expect(grown.concepts.map(({ name }) => name)).toEqual(["Pay rule", "Shop rule"]);
    // The mark of Paid page is an earlier one, but these commits changed its anchor, so it is listed with both.
    expect(outcomeOf(project, "--commits", commits.later).concepts).toEqual([
      { name: "Paid page", reason: expect.stringMatching(/^design page gone .*; changed in place: kept\.ts#kept$/) as unknown as string, files: ["kept.ts"] },
      CHANGED("Kept file", "kept.ts", "kept.ts"),
    ]);
  });

  test("--area lists its own entries, those nested in it and those in no area, and counts the others", () => {
    const { areas, concepts, inOtherAreas, outdatedBefore, compared } = outcomeOf(project, "--commits", `${commits.first}..main`, "--area", "billing");
    expect(compared).toEqual({ from: commits.first, to: commits.later });
    expect(areas.map(({ name }) => name)).toEqual(["billing", "refunds"]);
    expect(concepts.map(({ name }) => name).sort()).toEqual(["Kept file", "Old rule", "Paid page", "Pay rule", "Price rule", "Tax rule"]);
    expect({ inOtherAreas, outdatedBefore }).toEqual({ inOtherAreas: 2, outdatedBefore: 0 });
    expect(index(project, "--commits", commits.grown, "--area", "billing").stdout).toContain("\nLeft to the planners of other areas: 2 entries.\nOutdated before these commits in the area billing: 4 entries.\n");
  });

  test("a root commit is compared against the empty tree", () => {
    const { compared, concepts } = outcomeOf(project, "--commits", commits.first);
    expect(compared).toEqual({ from: null, to: commits.first });
    expect(concepts.map(({ name }) => name)).toContain("Price rule");
  });

  test("with no commits it counts what is marked, in the whole repo or the area, and says how to name commits", () => {
    const HOW = "To list what commits made outdated, name them: tmb index --commits <commit>, or <old>..<new>.\n";
    expect(index(project)).toEqual({ status: 0, stdout: `Bringing the code graph up to date.\n${MARKED} entries are marked outdated.\n${HOW}`, stderr: "" });
    expect(index(project, "--area", "shop").stdout).toEndWith(`\n3 entries in the area shop are marked outdated.\n${HOW}`);
    expect(linesOf(index(project, "--json").stdout)).toEqual([{ event: "step", step: "building" }, outcome({ outdatedBefore: MARKED })]);
  });

  test("a commit git does not know, one that is not on the base branch and an unknown area are refused in one line", () => {
    const refused = (reason: string, ...args: string[]) => {
      const { status, stderr } = index(project, ...args);
      expect({ status, stderr }).toEqual({ status: 1, stderr: `tmb index: ${reason}\n` });
    };
    refused('git knows no commit "nope" in this repo', "--commits", "nope");
    refused('git knows no commit "nope" in this repo', "--commits", "nope..main");
    refused(`the commit "unmerged" is not on the base branch as the code graph holds it, at ${commits.later.slice(0, 12)}`, "--commits", "main..unmerged");
    refused('no area "nope" in the code graph; its areas are tests, billing, refunds, shop', "--area", "nope");
    const { stdout } = index(project, "--commits", "nope", "--json");
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", reason: 'git knows no commit "nope" in this repo' })]);
  });

  test("a worker's session may run it, as it may any lookup, and no run starts", () => {
    record.store.openSession({ host: "claude-code", hostSessionId: "inside", role: "worker" });
    const { status } = spawnSync(process.execPath, [CLI_ENTRY, "index"], { cwd: project, env: { ...process.env, CLAUDE_CODE_SESSION_ID: "inside" } });
    expect(status).toBe(0);
    expect(record.store.unendedRuns()).toEqual([]);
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
    const { status, stdout } = index(project, "--json");
    expect(status).toBe(1);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "failed", reason: expect.stringMatching(/\S/) as unknown as string })]);
  });

  test.skipIf(process.platform === "win32").each([["SIGINT", 130], ["SIGTERM", 143]] as const)("%s ends it, and the outcome is the last line", async (signal, code) => {
    project = newFolder();
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "a.ts": "export const a = 1;\n" });
    record = openRecord({ base_branch: "main" }, project);
    // Another process holds the claim, so the build waits for it until it is stopped.
    writeFileSync(path.join(project, ".tmb", "graph-tools.claim"), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const child = spawn(process.execPath, [CLI_ENTRY, "index", "--json"], { cwd: project, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (text: string) => (stdout += text));
    const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
    await until(() => stdout.includes('"building"'));
    child.kill(signal);
    expect(await ended).toBe(code);
    expect(linesOf(stdout)).toEqual([{ event: "step", step: "building" }, outcome({ state: "stopped" })]);
  });

  test("a workspace needs a repo's name and builds that one alone; a project of one repo takes none", () => {
    project = newFolder();
    const files = { "a.ts": "export const a = 1;\n" };
    for (const name of ["api", "web"]) mkdirSync(path.join(project, name));
    const head = gitRepo(path.join(project, "api"), files);
    gitRepo(path.join(project, "web"), files);
    const policy = { base_branch: "main", checks: [] };
    record = openRecord({ repos: { api: policy, web: policy } }, project);
    expect(index(project)).toMatchObject({ status: 1, stderr: expect.stringContaining("name one of its repos: api, web") });
    expect(index(project, "nope")).toMatchObject({ status: 1, stderr: expect.stringContaining('no repo "nope" in this workspace; its repos are api, web') });
    expect(index(project, "api", "web").status).toBe(2);
    expect(index(project, "api")).toMatchObject({ status: 0, stdout: expect.stringContaining("No area or concept is marked outdated.") });
    expect(knowledgeOf(record, "api").commit).toBe(head);
    expect(knowledgeOf(record, "web").commit).toBeUndefined();
  });
});
