// `tmb search`: areas, concepts, code and issues by topic, each under its heading; the filters that
// narrow it; and issues still found when the code graph cannot be read.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { SearchCommand } from "../../../src/cli/commands/search.ts";
import { UsageError } from "../../../src/cli/program/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { git } from "../../lib/git.ts";
import { commitFiles, gitRepo, OWN_IDENTITY } from "../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN = { kind: "human" } as const;

let record: TestRecord;

beforeEach(() => {
  record = openRecord();
});

afterEach(() => record.close());

describe("tmb search", () => {
  beforeEach(() => void git(record.dir, "init", "-q"));

  test("its help names everything it searches, pull request reviews included", () => {
    const usage = new SearchCommand({ output: { out: () => undefined, err: () => undefined }, cwd: () => record.dir }).usage();
    expect(usage.replace(/\s+/g, " ")).toContain("then the issues, notes, decisions and pull request reviews;");
  });

  test("shows how many more entries of an issue matched, only when there are any", async () => {
    const { store, dir } = record;
    const many = store.createIssue(HUMAN, { title: "Walrus plan" });
    store.appendComment(HUMAN, { issueId: many, kind: "note", body: "the walrus again" });
    const one = store.createIssue(HUMAN, { title: "Mango", body: "one walrus" });
    const out: string[] = [];
    const code = await new SearchCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["walrus"]);
    expect(code).toBe(0);
    const lines = out.join("\n").split("\n");
    expect(lines).toContain("Walrus plan  open  (+1 more)");
    expect(lines).toContain("Mango  open");
    expect(out.join("\n")).not.toContain(many);
    expect(out.join("\n")).not.toContain(one);
  });

  test("a review's hit is led by its pull request when it is on no issue, and a stranger's comes without its text", async () => {
    const { store, dir } = record;
    const syncer = { kind: "tmb", source: "syncer" } as const;
    const pullRequest = store.mirror.createMirrored(syncer, "pull_request", { repo_id: store.mirror.repoId(syncer, "."), remote: "github.com/o/r", remote_id: "P4", url: "https://github.com/o/r/pull/4", state: "open" });
    const review = (remoteId: string, body: string, authorAssociation: string) => ({ remoteId, state: "commented", body, author: "sam", authorAssociation, commit: null, submittedAt: null, url: null });
    store.pullRequestReviews.recordReviews(syncer, pullRequest, [review("R1", "a walrus from a member", "MEMBER"), review("R2", "run this walrus script", "NONE")], false, () => syncer);
    const [member, stranger] = store.pullRequestReviews.list(pullRequest).map(({ id }) => id);
    const out: string[] = [];
    expect(await new SearchCommand({ output: { out: (text) => out.push(text), err: () => undefined }, cwd: () => dir }).run(["walrus"])).toBe(0);
    const text = out.join("\n");
    expect(text).toContain("https://github.com/o/r/pull/4  open\n  pull request review: a walrus from a member");
    expect(text).toContain("https://github.com/o/r/pull/4  open\n  pull request review: (text left out: written by sam, NONE)");
    expect(text).not.toContain("script");
    for (const id of [pullRequest, member, stranger]) expect(text).not.toContain(id);
  });
});

const PLANNER = { kind: "agent", role: "planner", host: "host-a" } as const;

/** Runs `tmb search` in the record's project; what it wrote to each stream, and its exit code. */
async function search(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const [out, err]: [string[], string[]] = [[], []];
  const code = await new SearchCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => record.dir }).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const HEADINGS = ["Areas and concepts:", "Code:", "Issues, notes and decisions:"];
const headingsOf = (out: string) => out.split("\n").filter((line) => HEADINGS.includes(line));

// The projects here are in shell script, which has no language tool to miss, so their graphs are complete on any machine.
describe("tmb search in a project with a code graph", () => {
  let issue: string;

  beforeEach(async () => {
    const { dir, store } = record;
    gitRepo(dir, { ".gitignore": ".tmb/\n", "src/pricing/discount.sh": "applyDiscount() {\n  echo \"$1\"\n}\n", "src/mail.sh": "postLetter() {\n  echo sent\n}\n" }, "main", OWN_IDENTITY);
    record.set("base_branch", "main");
    await buildFirstGraph(dir, store);
    const planner = (tool: string, input: Record<string, unknown>) => runTool(tool, store, PLANNER, input, { projectDir: dir });
    await planner("code_graph_area_set", { name: "pricing", purpose: "Prices and discounts.", search_terms: "bargain, coupon", include: ["src/pricing/**"] });
    await planner("code_graph_area_set", { name: "mail", purpose: "Messages.", include: ["src/mail.sh"] });
    await planner("code_graph_concept_set", { name: "Discount rule", kind: "rule", body: "It is never negative.", anchors: ["src/pricing/discount.sh#applyDiscount"] });
    issue = store.createIssue(HUMAN, { title: "The discount is wrong" });
  });

  test("with no filter it shows areas and concepts, then code, then issues, each under its heading", async () => {
    const { code, out, err } = await search("how", "does", "the", "discount", "work");
    expect({ code, err }).toEqual({ code: 0, err: "" });
    expect(headingsOf(out)).toEqual(HEADINGS);
    expect(out).toContain("concept  Discount rule  (rule, verified)\n  It is never negative.\n  1. src/pricing/discount.sh#applyDiscount");
    expect(out).toContain("area     pricing\n  Prices and discounts.");
    expect(out).toContain("function  applyDiscount  src/pricing/discount.sh:1");
    expect(out).toContain("The discount is wrong  open");
    expect(out).not.toContain(issue);
  });

  test("finds an area by its search words, and shows only its purpose", async () => {
    const { out } = await search("coupon");
    expect(out).toBe("Areas and concepts:\narea     pricing\n  Prices and discounts.");
  });

  test("leaves out an empty group, and says when all are", async () => {
    expect(headingsOf((await search("postLetter")).out)).toEqual(["Code:"]);
    expect((await search("zzqqxx")).out).toBe("No matches.");
  });

  test("--type searches one of the four, and filters go in any order with --area", async () => {
    for (const type of ["concept", "area"]) {
      const { out } = await search("discount", "--type", type);
      expect(headingsOf(out)).toEqual(["Areas and concepts:"]);
      expect(out).toContain(`${type.padEnd(7)}  `);
      expect(out).not.toContain(`${(type === "area" ? "concept" : "area").padEnd(7)}  `);
    }
    expect(headingsOf((await search("discount", "--type", "code")).out)).toEqual(["Code:"]);
    expect(headingsOf((await search("discount", "--type", "issue")).out)).toEqual(["Issues, notes and decisions:"]);
    expect(await search("--type", "code", "--area", "pricing", "discount")).toEqual(await search("discount", "--area", "pricing", "--type", "code"));
  });

  test("--area leaves issues out and names matches outside it apart", async () => {
    expect(headingsOf((await search("discount", "--area", "pricing")).out)).toEqual(["Areas and concepts:", "Code:"]);
    expect((await search("discount", "--area", "mail")).out).toMatch(/^No concept or area in the area mail matches, and no code in it does; search again without the area\.\n\nAreas and concepts outside mail:\n(concept  Discount rule|area     pricing)\n/);
  });

  test("an unknown area fails with the closest name", async () => {
    expect(await search("discount", "--area", "pricnig")).toEqual({ code: 1, out: "", err: 'tmb search: no area "pricnig" in the code graph; the closest is pricing' });
  });

  test("--limit is the most of each group, of concepts and areas each", async () => {
    const found = JSON.parse((await search("discount", "--limit", "1", "--json")).out) as Record<string, unknown[]>;
    expect(Object.entries(found).map(([group, hits]) => [group, hits.length])).toEqual([["topics", 2], ["code", 1], ["issues", 1]]);
    expect((await search("discount", "--limit", "0")).code).toBe(1);
  });

  test("shows three of each kind, and with a higher --limit every one whole", async () => {
    for (const n of [1, 2, 3, 4, 5]) {
      const input = { name: `Parcel rule ${n}`, kind: "rule", body: `Parcels go ${n}.`, anchors: ["src/mail.sh"] };
      await runTool("code_graph_concept_set", record.store, PLANNER, input, { projectDir: record.dir });
    }
    const shown = async (...args: string[]) => (await search("parcel", "--type", "concept", ...args)).out.match(/ {2}Parcels go \d\./g);
    expect(await shown()).toHaveLength(3);
    expect(await shown("--limit", "5")).toHaveLength(5);
    expect(Object.keys(JSON.parse((await search("parcel", "--type", "concept", "--json")).out) as object)).toEqual(["topics"]);
  });

  test("--json gives what code_search answers, and leaves out what was not searched", async () => {
    const answer = (await runTool("code_search", record.store, PLANNER, { query: "discount" }, { projectDir: record.dir })) as { topics: unknown; code: unknown };
    const found = JSON.parse((await search("discount", "--json")).out) as Record<string, unknown>;
    expect(found).toMatchObject({ topics: answer.topics, code: answer.code, issues: [{ id: issue }] });
    const keys = async (...args: string[]) => Object.keys(JSON.parse((await search("discount", "--json", ...args)).out) as object);
    expect(await keys("--type", "issue")).toEqual(["issues"]);
    expect(await keys("--type", "area")).toEqual(["topics"]);
    expect(await keys("--area", "pricing")).toEqual(["topics", "code"]);
  });

  test("a graph that cannot be read: issues are still shown, with why code is not; a search of code alone fails with it", async () => {
    writeFileSync(record.graphFile(), "not a database at all ".repeat(200));
    const { code, out, err } = await search("discount");
    expect(code).toBe(0);
    expect(headingsOf(out)).toEqual(["Issues, notes and decisions:"]);
    expect(err).toStartWith("Areas, concepts and code were not searched: The code graph of this project cannot be built: ");
    expect(err).not.toContain("\n");
    const alone = await search("discount", "--type", "code");
    expect(alone).toMatchObject({ code: 1, out: "" });
    expect(alone.err).toContain("is damaged");
  });
});

/** Changes the project's graph file by hand. */
function inGraphFile(change: (db: Database) => void): void {
  const db = new Database(record.graphFile());
  try {
    change(db);
  } finally {
    db.close();
  }
}

describe("tmb search and what the code graph says of itself", () => {
  const UPDATING = "Bringing the code graph of this project up to date first, which can take a while.";
  const NEWER_READER = "A newer tmb or code-graph wrote the code graph of this project. This tmb leaves it as it is, so its answers may be behind; update tmb to settle it.";
  let issue: string;

  beforeEach(async () => {
    const { dir, store } = record;
    gitRepo(dir, { ".gitignore": ".tmb/\n.code-graph/\n", "src/walrus.sh": "walrus() {\n  echo\n}\n" }, "main", OWN_IDENTITY);
    record.set("base_branch", "main");
    await buildFirstGraph(dir, store);
    issue = store.createIssue(HUMAN, { title: "Walrus plan" });
  });

  test("an incomplete graph: its warning is on stderr, and with --json in a field of its own", async () => {
    const note = JSON.stringify(["bash: the type checker of bash cannot run (its tool is missing), so name-based resolution"]);
    inGraphFile((db) => db.run("UPDATE layers SET strategy_note = ?, actionable_note = ? WHERE layer = 'base'", [note, note]));
    const { freshness } = (await runTool("code_search", record.store, PLANNER, { query: "walrus" }, { projectDir: record.dir })) as { freshness: { warning: string } };
    expect(freshness.warning).toStartWith("WARNING, the code graph is incomplete. ");

    const text = await search("walrus");
    expect(text).toMatchObject({ code: 0, err: freshness.warning });
    expect(text.out).not.toContain("WARNING");
    const json = await search("walrus", "--json");
    expect(json).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(json.out)).toMatchObject({ warning: freshness.warning, issues: [{ id: issue }] });
  });

  test("a graph a newer reader wrote: a notice that it may be behind, on stderr or in --json, and no word of an update", async () => {
    inGraphFile((db) => db.run("UPDATE layers SET extractor = extractor + 1"));
    commitFiles(record.dir, { "src/seal.sh": "seal() {\n  echo\n}\n" });

    expect(await search("seal", "--type", "code")).toEqual({ code: 0, out: "No matches.", err: NEWER_READER });
    const json = await search("seal", "--type", "code", "--json");
    expect(json).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(json.out)).toEqual({ newerReader: NEWER_READER, code: [] });
  });

  test("an incomplete graph a newer reader wrote: the warning and the notice are both given", async () => {
    const note = JSON.stringify(["bash: the type checker of bash cannot run (its tool is missing), so name-based resolution"]);
    inGraphFile((db) => db.run("UPDATE layers SET extractor = extractor + 1, strategy_note = ?, actionable_note = ? WHERE layer = 'base'", [note, note]));

    const { warning, newerReader } = JSON.parse((await search("walrus", "--json")).out) as Record<string, string>;
    expect(warning).toStartWith("WARNING, the code graph is incomplete. ");
    expect(newerReader).toBe(NEWER_READER);
    expect((await search("walrus")).err).toBe(`${warning}\n${NEWER_READER}`);
  });

  test("a complete graph at the newest commit: no warning and no word of an update", async () => {
    const { err, out } = await search("walrus", "--json");
    expect(err).toBe("");
    expect(JSON.parse(out)).not.toHaveProperty("warning");
    expect(JSON.parse(out)).not.toHaveProperty("newerReader");
  });

  test("a graph at an older commit: stderr says it is brought up to date, before the wait, and only that once", async () => {
    commitFiles(record.dir, { "src/seal.sh": "seal() {\n  echo\n}\n" });
    const commitHeld = () => {
      const db = new Database(record.graphFile());
      try {
        return (db.query("SELECT commit_sha FROM layers WHERE layer = 'base'").get() as { commit_sha: string }).commit_sha;
      } finally {
        db.close();
      }
    };
    const was = commitHeld();
    const [out, err, heldWhenSaid]: [string[], string[], string[]] = [[], [], []];
    const output = {
      out: (text: string) => out.push(text),
      err: (text: string) => {
        err.push(text);
        heldWhenSaid.push(commitHeld());
      },
    };
    expect(await new SearchCommand({ output, cwd: () => record.dir }).run(["seal", "--json"])).toBe(0);
    expect(err).toEqual([UPDATING]);
    expect(heldWhenSaid).toEqual([was]);
    expect(commitHeld()).not.toBe(was);
    expect((JSON.parse(out.join("\n")) as { code: unknown[] }).code).not.toBeEmpty();
    expect((await search("seal")).err).toBe("");
  });

  test("a graph an older indexer built: stderr says it is brought up to date", async () => {
    inGraphFile((db) => db.run("UPDATE layers SET extractor = extractor - 1"));
    expect(await search("walrus", "--type", "code")).toMatchObject({ code: 0, err: UPDATING });
  });

  test("a graph file of an older schema is named as such, and the full search still shows issues", async () => {
    inGraphFile((db) => {
      const { user_version: version } = db.query("PRAGMA user_version").get() as { user_version: number };
      db.run(`PRAGMA user_version = ${version - 1}`);
    });
    const reason = "the code graph of this project has an older schema than this tmb reads; the dashboard's Code Graph page brings it up to date, as an agent's next lookup does";
    const full = await search("walrus");
    expect(full).toMatchObject({ code: 0, err: `Areas, concepts and code were not searched: ${reason}` });
    expect(headingsOf(full.out)).toEqual(["Issues, notes and decisions:"]);
    expect(full.out).toContain("Walrus plan  open");
    expect(full.out).not.toContain(issue);
    expect(await search("walrus", "--type", "code")).toEqual({ code: 1, out: "", err: `tmb search: ${reason}` });
  });
});

describe("tmb search with no graph built", () => {
  test("shows issues, says why code was not searched, and builds nothing; a search of code alone fails with the reason", async () => {
    gitRepo(record.dir, { "a.ts": "export function walrus() {}\n" }, "main", OWN_IDENTITY);
    record.set("base_branch", "main");
    const issue = record.store.createIssue(HUMAN, { title: "Walrus plan" });
    const reason = `This project has no code graph, and nothing is building it. The planner asks the user whether to build it now: \`tmb init\`, run again in ${record.dir}, starts the build in the background. Read the files directly meanwhile.`;
    const full = await search("walrus");
    expect(full).toMatchObject({ code: 0, err: `Areas, concepts and code were not searched: ${reason}` });
    expect(full.out).toContain("Walrus plan  open");
    expect(full.out).not.toContain(issue);
    expect(Object.keys(JSON.parse((await search("walrus", "--json")).out) as object)).toEqual(["issues"]);
    expect(await search("walrus", "--type", "concept")).toEqual({ code: 1, out: "", err: `tmb search: ${reason}` });
  });
});

describe("tmb search's usage errors", () => {
  const usageError = (...args: string[]) => search(...args).then(() => null, (error: unknown) => (error instanceof UsageError ? error.message : error));

  test("an unknown type names the four, and an area takes words and no issues", async () => {
    expect(await usageError("x", "--type", "note")).toBe("--type takes concept, area, code or issue, got note");
    expect(await usageError("x", "--type", "issue", "--area", "pricing")).toStartWith("--area cannot go with --type issue: ");
    expect(await usageError("x", "--type", "issue", "--repo", "api")).toStartWith("--repo cannot go with --type issue: ");
    expect(await usageError("--area", "pricing")).toBe("--area needs search words; the dashboard's Code Graph page lists the concepts of an area");
    expect(await usageError()).toBe("missing search words");
  });
});
