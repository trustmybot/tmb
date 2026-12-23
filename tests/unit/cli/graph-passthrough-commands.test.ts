// `tmb graph stats|edges|unresolved|dead|duplicates|impact|tests-for|path`: each passes its words and
// flags to the code-graph tool of the same name through tmb's passthrough, reads the view --task,
// --feature or --repo names, and prints the answer, as JSON with --json; the usage groups the actions.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { TOOLS, type ToolName } from "@trustmybot/code-graph/mcp";
import { GraphCommand } from "../../../src/cli/commands/index.ts";
import { graphDbPath, indexProject, openProjectStore, writeSetting } from "../../../src/engine/index.ts";
import type { Actor, Store } from "../../../src/engine/record/index.ts";
import { featureStart, graphAreaUpsert, issueCreate, taskStart } from "../../../src/engine/tools/handlers/index.ts";
import { actionUsage, UsageError } from "../../../src/cli/program/index.ts";
import { git } from "../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

let project: string;
let store: Store;

function commit(dir: string, files: Record<string, string>, message = "change"): string {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

const context = () => ({ projectDir: project });

async function graph(...args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await new GraphCommand({ output: { out: (text) => out.push(text), err: (text) => err.push(text) }, cwd: () => project }).run(args);
  return { code, out: out.join("\n"), err: err.join("\n") };
}

async function json(...args: string[]): Promise<Record<string, unknown> & { freshness: { task: { id: string } | null; feature: { name: string } | null } }> {
  const result = await graph(...args, "--json");
  expect(result.err).toBe("");
  expect(result.code).toBe(0);
  return JSON.parse(result.out);
}

beforeEach(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-graph-passthrough-commands-")));
  git(project, "init", "-q", "-b", "main");
  git(project, "config", "user.name", "t");
  git(project, "config", "user.email", "t@example.com");
  commit(project, {
    ".gitignore": ".tmb/\n",
    "src/pricing/discount.ts": "export function applyDiscount(total: number, percent: number): number {\n  return total - (total * percent) / 100;\n}\n",
    "src/cart.ts": 'import { applyDiscount } from "./pricing/discount";\n\nexport function cartTotal(items: number[]): number {\n  return applyDiscount(items.reduce((a, b) => a + b, 0), 10);\n}\n',
    "src/checkout.ts": 'import { cartTotal } from "./cart";\n\nexport function checkout(items: number[]): string {\n  return `total ${cartTotal(items)}`;\n}\n',
    "src/legacy.ts": "export function cartTotalOld(items: number[]): number {\n  return items.length;\n}\n",
    "tests/cart.test.ts": 'import { cartTotal } from "../src/cart";\n\nexport function testCart(): void {\n  cartTotal([1]);\n}\n',
  });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "branching_strategy", "feature-branch");
  writeSetting(store, HUMAN, "checks", ["true"]);
  await graphAreaUpsert(store, PLANNER, { name: "pricing", purpose: "Prices and discounts.", include: ["src/pricing/**"] }, context());
  await graphAreaUpsert(store, PLANNER, { name: "cart", purpose: "The cart.", include: ["src/cart.ts", "src/checkout.ts"] }, context());
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("each new action calls the code-graph tool of the same name", () => {
  test("stats prints code-graph's text after tmb's freshness line; --json gives it as text", async () => {
    const stats = await graph("stats");
    expect(stats.code).toBe(0);
    expect(stats.out).toContain("Code graph of main at");
    expect(stats.out).toContain("files");
    expect(typeof (await json("stats")).text).toBe("string");
  });

  test("edges maps --from, --to and --kind onto the tool's fields", async () => {
    const edges = await graph("edges", "--from", "cart", "--to", "pricing");
    expect(edges.code).toBe(0);
    expect(edges.out).toContain("from cart to pricing");
    expect(edges.out).toContain("src/cart.ts -> src/pricing/discount.ts");
    const answer = await json("edges", "--from", "cart", "--kind", "import");
    expect(answer).toMatchObject({ view: "from", from: "cart", kind: "import" });
  });

  test("unresolved, dead and duplicates answer, each with its flags passed through", async () => {
    const unresolved = await graph("unresolved", "--by", "name", "--limit", "5");
    expect(unresolved.code).toBe(0);
    expect(unresolved.out).toContain("Code graph of main at");
    expect(await json("unresolved", "--by", "name")).toMatchObject({ by: "name" });

    const dead = await graph("dead", "--category", "unused");
    expect(dead.code).toBe(0);
    expect(dead.out).toContain("Totals:");
    expect(dead.out).toContain("checkout");
    const deadAnswer = await json("dead", "--skip-area", "cart", "--limit", "3");
    expect((deadAnswer.rows as { qualifiedName: string }[]).map((row) => row.qualifiedName)).not.toContain("checkout");

    const duplicates = await graph("duplicates", "--min", "2");
    expect(duplicates.code).toBe(0);
    expect(duplicates.out).toContain("Code graph of main at");
    expect(Array.isArray((await json("duplicates", "--by", "signature")).groups)).toBe(true);
  });

  test("impact takes the name and maps --depth, --may and --limit", async () => {
    const impact = await graph("impact", "applyDiscount");
    expect(impact.code).toBe(0);
    expect(impact.out).toContain("Impact of");
    expect(impact.out).toContain("cartTotal");
    expect(impact.out).toContain("checkout");
    const shallow = await json("impact", "applyDiscount", "--depth", "1", "--may", "--limit", "10");
    expect((shallow.callers as { qualifiedName: string }[]).map((c) => c.qualifiedName)).toEqual(["cartTotal"]);
    const missing = await graph("impact", "nothingByThisName");
    expect(missing.code).toBe(0);
    expect(missing.out).toContain("nothingByThisName");
  });

  test("tests-for takes one or more names, and path takes from and to with --max-depth", async () => {
    const testsFor = await graph("tests-for", "applyDiscount", "cartTotal");
    expect(testsFor.code).toBe(0);
    expect(testsFor.out).toContain("Tests for");
    expect(testsFor.out).toContain("tests/cart.test.ts");
    expect(Array.isArray((await json("tests-for", "applyDiscount")).tests)).toBe(true);

    const callPath = await graph("path", "checkout", "applyDiscount");
    expect(callPath.code).toBe(0);
    expect(callPath.out).toContain("Path 1 (2 calls):");
    const tooShort = await json("path", "checkout", "applyDiscount", "--max-depth", "1");
    expect(tooShort.paths).toEqual([]);
  });
});

describe("--task, --feature and --repo read that view", () => {
  test("a task's commit and a feature branch's tip are read, and --repo reaches the tool", async () => {
    const issueId = issueCreate(store, HUMAN, { title: "Taxes" }).id;
    featureStart(store, HUMAN, { name: "feat/tax", area: "cart" }, context());
    const task = taskStart(
      store,
      PLANNER,
      { issue_id: issueId, kind: "code", intent: "Add tax\n\nAdd a tax step.", files: ["src"], criteria: ["SC1: tax is added"], feature: "feat/tax" },
      context(),
    );
    commit(task.worktree!, { "src/tax.ts": 'import { checkout } from "./checkout";\n\nexport function taxedCheckout(items: number[]): string {\n  return checkout(items);\n}\n' }, "tax");

    const onBase = await json("path", "taxedCheckout", "applyDiscount");
    expect(onBase.misses).toBeDefined();
    const onTask = await json("path", "taxedCheckout", "applyDiscount", "--task", task.id);
    expect(onTask.freshness.task).toMatchObject({ id: task.id });
    expect((onTask.paths as unknown[]).length).toBe(1);
    const readable = await graph("impact", "checkout", "--task", task.id);
    expect(readable.out).toContain(`with task ${task.id}`);
    expect(readable.out).toContain("taxedCheckout");

    const onFeature = await json("stats", "--feature", "feat/tax");
    expect(onFeature.freshness.feature).toMatchObject({ name: "feat/tax" });

    const repo = await graph("dead", "--repo", "no-such-repo");
    expect(repo.code).toBe(1);
    expect(repo.err).toContain("tmb graph:");
  });
});

describe("tmb graph map|find|symbol|scope", () => {
  test("each lookup answers through the passthrough, with tmb's freshness line", async () => {
    const map = await graph("map");
    expect(map.code).toBe(0);
    expect(map.out).toContain("Code graph of main at");
    expect(map.out).toContain("src/");
    const find = await graph("find", "applyDiscount");
    expect(find.code).toBe(0);
    expect(find.out).toContain("src/pricing/discount.ts");
    const symbol = await graph("symbol", "applyDiscount");
    expect(symbol.code).toBe(0);
    expect(symbol.out).toContain("called by:");
    expect(symbol.out).toContain("cartTotal");
    const scope = await graph("scope", "--anchor", "applyDiscount");
    expect(scope.code).toBe(0);
    expect(scope.out).toContain("src/pricing/discount.ts");
  });

  test("a refusal is printed as the command's error", async () => {
    const scope = await graph("scope");
    expect(scope.code).toBe(1);
    expect(scope.err).toContain("tmb graph:");
  });
});

describe("arguments", () => {
  test("a flag that is no whole number, a missing name and an unknown flag are usage errors", async () => {
    await expect(graph("edges", "--limit", "many")).rejects.toThrow(new UsageError("--limit must be a whole number, got many"));
    await expect(graph("impact")).rejects.toThrow(UsageError);
    await expect(graph("tests-for")).rejects.toThrow(UsageError);
    await expect(graph("path", "checkout")).rejects.toThrow(UsageError);
    await expect(graph("stats", "extra")).rejects.toThrow(UsageError);
    await expect(graph("dead", "--nope")).rejects.toThrow(UsageError);
  });

  test("unresolved, dead and duplicates take a repeatable --skip-area as skip_areas, and no --skip-areas", async () => {
    // Exposes the request the command builds, so the test sees the tool input the flags map to.
    class InputOf extends GraphCommand {
      inputOf(args: readonly string[]): unknown {
        return this.parse(args).input;
      }
    }
    const command = new InputOf({ output: { out: () => {}, err: () => {} }, cwd: () => project });
    for (const action of ["unresolved", "dead", "duplicates"]) {
      expect(command.inputOf([action, "--skip-area", "cart", "--skip-area", "pricing"])).toMatchObject({ skip_areas: ["cart", "pricing"] });
      expect(command.inputOf([action])).toMatchObject({ skip_areas: undefined });
      await expect(graph(action, "--skip-areas", "cart")).rejects.toThrow(UsageError);
      const line = command.usage().split("\n").find((text) => text.startsWith(`  tmb graph ${action} `));
      expect(line).toContain("[--skip-area <name>]...");
      expect(line).not.toContain("--skip-areas");
    }
  });

  test("a value the tool's schema refuses is printed as the command's error", async () => {
    const edges = await graph("edges", "--kind", "both");
    expect(edges.code).toBe(1);
    expect(edges.err).toContain("tmb graph:");
  });
});

describe("usage", () => {
  const ACTION_TOOLS: Record<string, ToolName> = {
    stats: "code_graph_stats",
    edges: "code_graph_edges",
    unresolved: "code_graph_unresolved",
    dead: "code_graph_dead",
    duplicates: "code_graph_duplicates",
    impact: "code_graph_impact",
    "tests-for": "code_graph_tests_for",
    path: "code_graph_path",
  };
  const HEADINGS = { planning: "Planning:", coding: "Coding:", "debugging-review": "Debugging and review:" } as const;

  test("each new action is an action, named after its tool, and listed under its tool's group", () => {
    const command = new GraphCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project });
    const usage = command.usage();
    const lines = usage.split("\n");
    for (const [action, tool] of Object.entries(ACTION_TOOLS)) {
      expect(command.actions as readonly string[]).toContain(action);
      expect(tool.replace(/^code_graph_/, "").replaceAll("_", "-")).toBe(action);
      const at = lines.findIndex((line) => line.startsWith(`  tmb graph ${action} `) || line === `  tmb graph ${action}` || line.startsWith(`  tmb graph ${action}  `));
      expect(at).toBeGreaterThan(-1);
      const heading = lines.slice(0, at).filter((line) => Object.values(HEADINGS).includes(line as never)).at(-1);
      expect(heading).toBe(HEADINGS[TOOLS[tool].group]);
    }
  });

  test("the usage opens with an entry, and one action's usage keeps no group heading", () => {
    const usage = new GraphCommand({ output: { out: () => {}, err: () => {} }, cwd: () => project }).usage();
    expect(usage).toStartWith("  tmb graph ");
    const symbol = actionUsage(usage, "graph", "symbol").split("\n");
    for (const heading of Object.values(HEADINGS)) expect(symbol).not.toContain(heading);
    expect(symbol[0]).toStartWith("  tmb graph symbol <name>");
    expect(symbol.filter((line) => line.startsWith("  tmb graph "))).toHaveLength(1);
    expect(symbol.at(-1)).toBe("  Add --json for JSON output.");
  });
});

// A graph that cannot be used: the command prints the line a lookup is refused with.
test("the graph commands print the lookups' line for a graph that cannot be built", async () => {
  await indexProject(project, store, { rebuild: false });
  const file = graphDbPath(project);
  rmSync(`${file}-wal`, { force: true });
  rmSync(`${file}-shm`, { force: true });
  writeFileSync(file, "not a database at all ".repeat(200));
  const result = await graph("find", "hello");
  expect(result.code).not.toBe(0);
  expect(result.err).toContain("The code graph of this project cannot be built");
});
