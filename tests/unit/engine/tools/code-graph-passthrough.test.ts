// code-graph's read tools served from tmb's tool server: tools/list passes GraphSession.listTools()
// through with tmb's fields added, and tools/call runs GraphSession.call on tmb's view of the graph,
// answering with tmb's freshness, the issues on each symbol card, and the misses recorded.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GraphSession } from "@trustmybot/code-graph/mcp";
import { EXTRACTOR_VERSION, featureLayer, graphDbPath, openGraphDb, UNTRUSTED_NOTE } from "../../../../src/engine/graph/index.ts";
import { defaultPermissions, toolsOutOfReach, writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store, TaskMove } from "../../../../src/engine/record/index.ts";
import {
  CODE_GRAPH_TITLES,
  EXCLUDED_CODE_GRAPH_TOOLS,
  featureBrief,
  featureStart,
  graphAreaUpsert,
  graphConceptUpsert,
  HandlerError,
  isOperationName,
  issueCreate,
  OPERATIONS,
  runTool,
  taskStart,
  WRITING_CODE_GRAPH_TOOLS,
} from "../../../../src/engine/tools/handlers/index.ts";
import { ANSWER_CUT_FIELD, capAnswer, TOOL_ANSWER_CAP } from "../../../../src/engine/tools/answer-cap.ts";
import { codeGraphInputFields } from "../../../../src/engine/tools/handlers/code-graph-passthrough.ts";
import { listTools, ToolSession } from "../../../../src/engine/tools/server.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";
import { makeWorkspaceRepo } from "../../../lib/workspace.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };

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

type Answer = Record<string, unknown> & { freshness: { task: { id: string; commit: string } | null; feature: { name: string; commit: string } | null }; untrusted: string };
const call = (name: string, input: Record<string, unknown>, actor: Actor = PLANNER) => runTool(name, store, actor, input, context()) as Promise<Answer>;

async function refusal(promise: Promise<unknown>): Promise<HandlerError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

/** The misses the graph keeps, oldest first. */
function misses(): { lookup: string; query: string; detail: string }[] {
  const db: Database = openGraphDb(project);
  try {
    return db.query("SELECT lookup, query, detail FROM misses ORDER BY id").all() as { lookup: string; query: string; detail: string }[];
  } finally {
    db.close();
  }
}

/** A graph holding an area and a concept, so code-graph lists every tool it has. */
async function fullGraph(): Promise<void> {
  await graphAreaUpsert(store, PLANNER, { name: "pricing", purpose: "Prices and discounts.", include: ["src/pricing/**"] }, context());
  await graphConceptUpsert(store, PLANNER, { name: "Discount", kind: "rule", body: "A discount never makes a total negative.", anchors: ["src/pricing/discount.ts#applyDiscount"] }, context());
}

/** The project's listing, as the tool server answers tools/list. */
function servedListing(): ReturnType<typeof listTools> {
  const session = new ToolSession(project, "host-a");
  try {
    return listTools(session.listing());
  } finally {
    session.close();
  }
}

beforeEach(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-graph-passthrough-")));
  gitRepo(project, {
    ".gitignore": ".tmb/\n",
    "src/pricing/discount.ts": "/** Discounts for loyal customers. */\nexport function applyDiscount(total: number, percent: number): number {\n  return total - (total * percent) / 100;\n}\n",
    "src/cart.ts": 'import { applyDiscount } from "./pricing/discount";\n\nexport function cartTotal(items: number[]): number {\n  return applyDiscount(items.reduce((a, b) => a + b, 0), 10);\n}\n',
  }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
  await buildFirstGraph(project, store);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

describe("tools/list serves code-graph's read tools", () => {
  test("every read-only tool of GraphSession.listTools(), and each named writing tool, is served unless excluded, its name, description, annotations and _meta unchanged", async () => {
    await call("code_graph_map", {});
    await fullGraph();
    const theirs = new GraphSession(project, { db: graphDbPath(project) })
      .listTools()
      .filter((tool) => tool.annotations?.readOnlyHint === true || Object.hasOwn(WRITING_CODE_GRAPH_TOOLS, tool.name));
    const listed = servedListing();
    const served = listed.filter((tool) => !isOperationName(tool.name));
    expect(served.map((tool) => tool.name).sort()).toEqual(theirs.map((tool) => tool.name).filter((name) => !Object.hasOwn(EXCLUDED_CODE_GRAPH_TOOLS, name)).sort());
    for (const tool of served) {
      const original = theirs.find((each) => each.name === tool.name)!;
      expect(tool.annotations).toEqual(original.annotations!);
      expect(tool._meta).toEqual(original._meta!);
      if (tool.name !== "code_graph_symbol") expect(tool.description).toBe(original.description!);
    }
  });

  test("a workspace of two repos, neither indexed, lists code_graph_edges", () => {
    const scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-code-graph-listing-")));
    try {
      const workspace = path.join(scratch, "workspace");
      mkdirSync(workspace);
      makeWorkspaceRepo(scratch, workspace, "a", "main");
      makeWorkspaceRepo(scratch, workspace, "b", "main");
      const opened = openCopiedProjectStore(workspace);
      if (!opened.ok) throw opened.error;
      writeSetting(opened.store, HUMAN, "repos", { a: { base_branch: "main", checks: ["true"] }, b: { base_branch: "main", checks: ["true"] } });
      opened.store.close();
      const session = new ToolSession(workspace, "host-a");
      try {
        expect(listTools(session.listing()).map((tool) => tool.name)).toContain("code_graph_edges");
      } finally {
        session.close();
      }
      for (const repo of ["a", "b"]) expect(existsSync(graphDbPath(workspace, repo))).toBe(false);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("the contract: no read-only tool of code-graph is neither served nor excluded, and no tool is named twice", async () => {
    await call("code_graph_map", {});
    await fullGraph();
    const theirs = new GraphSession(project, { db: graphDbPath(project) }).listTools().filter((tool) => tool.annotations?.readOnlyHint === true);
    // The graph holds areas and concepts, so code-graph lists every tool it has, the excluded ones included.
    for (const name of Object.keys(EXCLUDED_CODE_GRAPH_TOOLS)) expect(theirs.map((tool) => tool.name)).toContain(name);
    const listed = servedListing();
    const names = listed.map((tool) => tool.name);
    const unserved = theirs.map((tool) => tool.name).filter((name) => !names.includes(name) && !Object.hasOwn(EXCLUDED_CODE_GRAPH_TOOLS, name));
    expect(unserved).toEqual([]);
    expect(names.filter((name, index) => names.indexOf(name) !== index)).toEqual([]);
    // An excluded tool is tmb's own: the name is listed once, with tmb's operation.
    for (const name of Object.keys(EXCLUDED_CODE_GRAPH_TOOLS)) {
      expect(isOperationName(name)).toBe(true);
      expect(listed.find((tool) => tool.name === name)?.description).toBe(OPERATIONS[name as keyof typeof OPERATIONS].description);
    }
    for (const reason of Object.values(EXCLUDED_CODE_GRAPH_TOOLS)) expect(reason.trim()).not.toBe("");
  });

  test("each served tool's input schema is code-graph's plus feature, task_id, repo and role", () => {
    const theirs = new GraphSession(project, { db: graphDbPath(project) }).listTools();
    for (const tool of listTools().filter((each) => !isOperationName(each.name))) {
      const original = theirs.find((each) => each.name === tool.name)!;
      expect(Object.keys(tool.inputSchema.properties ?? {}).sort()).toEqual([...Object.keys(original.inputSchema.properties ?? {}), "feature", "task_id", "repo", "role"].sort());
      expect(tool.inputSchema.required ?? []).toEqual(original.inputSchema.required ?? []);
    }
  });

  test("code_graph_symbol's description adds that each card lists the issues that changed its file", () => {
    const symbol = listTools().find((tool) => tool.name === "code_graph_symbol")!;
    const original = new GraphSession(project, { db: graphDbPath(project) }).listTools().find((tool) => tool.name === "code_graph_symbol")!;
    expect(symbol.description!.startsWith(original.description!)).toBe(true);
    expect(symbol.description).toContain("issues whose tasks changed its file");
  });

  test("a served tool is not pinned to load at session start", () => {
    for (const tool of listTools().filter((each) => !isOperationName(each.name))) expect(tool._meta?.["anthropic/alwaysLoad"]).toBeUndefined();
  });
});

describe("tools/call runs code-graph's tool on tmb's view", () => {
  test("every answer carries tmb's freshness and the untrusted note, code-graph's own freshness replaced", async () => {
    for (const [name, input] of [
      ["code_graph_map", {}],
      ["code_graph_find", { query: "applyDiscount" }],
      ["code_graph_symbol", { name: "applyDiscount" }],
      ["code_graph_scope", { anchors: ["applyDiscount"] }],
      ["code_graph_impact", { name: "applyDiscount" }],
      ["code_graph_stats", {}],
    ] as const) {
      const answer = await call(name, input);
      expect(answer.untrusted).toBe(UNTRUSTED_NOTE);
      expect(answer.freshness).toMatchObject({ baseBranch: "main", commit: git(project, "rev-parse", "main"), task: null, feature: null });
    }
  });

  test("an answer code-graph gives as text comes back as text, with tmb's fields", async () => {
    const answer = await call("code_graph_stats", {});
    expect(typeof answer.text).toBe("string");
    expect(answer.text as string).toContain("files");
  });

  test("a text answer read on a task or a feature carries tmb's freshness, not code-graph's lines judging it against HEAD", async () => {
    const issueId = issueCreate(store, HUMAN, { title: "Taxes" }).id;
    featureStart(store, HUMAN, { name: "feat/tax" }, context());
    const task = taskStart(
      store,
      PLANNER,
      { issue_id: issueId, kind: "code", intent: "Add tax\n\nAdd a tax step.", files: ["src/pricing"], criteria: ["SC1: tax is added"], feature: "feat/tax" },
      context(),
    );
    const taskCommit = commit(task.worktree!, { "src/pricing/tax.ts": "export function addTax(total: number) { return total * 1.2; }\n" }, "tax");
    git(project, "checkout", "-q", "feat/tax");
    commit(project, { "src/pricing/fee.ts": "export function addFee(total: number) { return total + 1; }\n" }, "fee");
    git(project, "checkout", "-q", "main");

    const onTask = await call("code_graph_stats", { task_id: task.id }, WORKER);
    const onFeature = await call("code_graph_stats", { feature: "feat/tax" });
    for (const answer of [onTask, onFeature]) {
      const text = answer.text as string;
      expect(text).toContain("files");
      expect(text).not.toContain("is behind");
      expect(text).not.toContain("code-graph index");
      expect(text).not.toContain("Code graph of ");
      expect(answer.untrusted).toBe(UNTRUSTED_NOTE);
    }
    expect(onTask.freshness.task).toMatchObject({ id: task.id, commit: taskCommit });
    expect(onFeature.freshness.feature).toEqual({ name: "feat/tax", commit: git(project, "rev-parse", "feat/tax") });
  });

  test("a feature or a task_id answers from that branch tip's or task commit's layer, brought forward first", async () => {
    const issueId = issueCreate(store, HUMAN, { title: "Taxes" }).id;
    featureStart(store, HUMAN, { name: "feat/tax" }, context());
    const task = taskStart(
      store,
      PLANNER,
      { issue_id: issueId, kind: "code", intent: "Add tax\n\nAdd a tax step.", files: ["src/pricing"], criteria: ["SC1: tax is added"], feature: "feat/tax" },
      context(),
    );
    const taskCommit = commit(task.worktree!, { "src/pricing/tax.ts": "export function addTax(total: number) { return total * 1.2; }\n" }, "tax");

    const onBase = await call("code_graph_find", { query: "addTax" }, WORKER);
    expect((onBase.hits as { kind: string }[]).filter((hit) => hit.kind === "symbol")).toEqual([]);
    const onTask = await call("code_graph_symbol", { name: "addTax", task_id: task.id }, WORKER);
    expect((onTask.cards as { symbol: { path: string } }[])[0]?.symbol.path).toBe("src/pricing/tax.ts");
    expect(onTask.freshness.task).toMatchObject({ id: task.id, commit: taskCommit });

    const featureTip = git(project, "rev-parse", "feat/tax");
    git(project, "checkout", "-q", "feat/tax");
    commit(project, { "src/pricing/fee.ts": "export function addFee(total: number) { return total + 1; }\n" }, "fee");
    git(project, "checkout", "-q", "main");
    expect(git(project, "rev-parse", "feat/tax")).not.toBe(featureTip);
    const onFeature = await call("code_graph_find", { query: "addFee", feature: "feat/tax" });
    expect((onFeature.hits as { path: string }[]).map((hit) => hit.path)).toContain("src/pricing/fee.ts");
    expect(onFeature.freshness.feature).toEqual({ name: "feat/tax", commit: git(project, "rev-parse", "feat/tax") });
  });

  test("code_graph_symbol's cards carry the issues whose closed tasks changed their file", async () => {
    const issueId = store.createIssue(HUMAN, { title: "Loyalty discount" });
    const changed = commit(project, { "src/pricing/discount.ts": "export function applyDiscount(total: number, percent: number): number {\n  return Math.max(0, total - (total * percent) / 100);\n}\n" });
    const taskId = store.appendTask(PLANNER, { issueId, title: "work", state: "in_progress", commitSha: null });
    const move: TaskMove = { cause: "folded", causeRef: null };
    store.updateTask(PLANNER, taskId, { state: "done", move, commitSha: changed });
    const answer = await call("code_graph_symbol", { name: "applyDiscount" });
    expect(answer.cards).toEqual([expect.objectContaining({ issues: [{ id: issueId, title: "Loyalty discount", state: "open" }] })]);
    const cart = await call("code_graph_symbol", { name: "cartTotal" });
    expect(cart.cards).toEqual([expect.objectContaining({ issues: [] })]);
  });

  test("a lookup that finds nothing records a miss under its tool's name; one that finds something records none", async () => {
    await call("code_graph_map", { path: "src" });
    await call("code_graph_find", { query: "applyDiscount" });
    await call("code_graph_symbol", { name: "applyDiscount" });
    await call("code_graph_scope", { anchors: ["applyDiscount"] });
    expect(misses()).toEqual([]);

    await call("code_graph_map", { path: "nowhere" });
    await call("code_graph_find", { query: "zzqqxx" });
    await call("code_graph_symbol", { name: "noSuchThing", path: "src/cart.ts" });
    await call("code_graph_scope", { objective: "zzqqxx", anchors: ["ghostFn"] });
    expect(misses()).toEqual([
      { lookup: "code_graph_map", query: "nowhere", detail: "no such directory" },
      { lookup: "code_graph_find", query: "zzqqxx", detail: "" },
      { lookup: "code_graph_symbol", query: "src/cart.ts#noSuchThing", detail: "" },
      { lookup: "code_graph_scope", query: "ghostFn", detail: "anchor not found" },
      { lookup: "code_graph_scope", query: "zzqqxx", detail: "nothing in scope" },
    ]);
  });

  test("code_graph_edges, which takes from and offset, is read to its last row from any offset when its answers are cut", async () => {
    const count = 90;
    const fileOf = (area: string, index: number) => `src/${area}/${"a-folder-with-a-long-name/".repeat(4)}part-${index}.ts`;
    const files = Array.from({ length: count }, (_, index) => [
      [fileOf("callee", index), `export function callee${index}(): number {\n  return ${index};\n}\n`],
      [fileOf("caller", index), `import { callee${index} } from "../${"../".repeat(4)}callee/${"a-folder-with-a-long-name/".repeat(4)}part-${index}";\n\nexport function caller${index}(): number {\n  return callee${index}();\n}\n`],
    ]).flat();
    commit(project, Object.fromEntries(files));
    for (const name of ["callee", "caller"]) await graphAreaUpsert(store, PLANNER, { name, purpose: `The ${name}s.`, include: [`src/${name}/**`] }, context());
    type Page = { total: number; pairs: unknown[]; nextOffset?: number; [ANSWER_CUT_FIELD]?: string };
    const readOn = async (from: number) => {
      const rows: unknown[] = [];
      let cuts = 0;
      let total = 0;
      for (let offset: number | undefined = from; offset !== undefined; ) {
        const input: Record<string, unknown> = { from: "caller", to: "callee", limit: 100, offset };
        const page = JSON.parse(capAnswer(JSON.stringify(await call("code_graph_edges", input)), codeGraphInputFields("code_graph_edges"), TOOL_ANSWER_CAP, input)) as Page;
        if (page[ANSWER_CUT_FIELD] !== undefined) cuts += 1;
        expect(page[ANSWER_CUT_FIELD] ?? "").not.toContain("feature_brief");
        expect(page.nextOffset ?? Infinity).toBeGreaterThan(offset);
        rows.push(...page.pairs);
        total = page.total;
        offset = page.nextOffset;
      }
      return { rows, cuts, total };
    };
    const whole = await readOn(0);
    expect(whole.cuts).toBeGreaterThan(1);
    expect(whole.rows).toHaveLength(whole.total);
    expect((await readOn(7)).rows).toEqual(whole.rows.slice(7));
  });

  test("code-graph's refusal is tmb's, its text unchanged", async () => {
    await call("code_graph_map", {});
    const theirs = await new GraphSession(project, { db: graphDbPath(project) }).call("code_graph_scope", {});
    const error = await refusal(call("code_graph_scope", {}));
    expect(error.message).toBe((theirs.content[0] as { text: string }).text);
    const unknownField = await refusal(call("code_graph_find", { query: "x", nonsense: 1 }));
    expect(unknownField.message).toContain("nonsense");
  });

  test("tmb's fields are checked: a task_id that is no record id is refused before the graph is read", async () => {
    const error = await refusal(call("code_graph_find", { query: "x", task_id: "T-1" }));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("task_id");
  });

  test("a caller without code_graph.read is refused", async () => {
    const error = await refusal(call("code_graph_find", { query: "applyDiscount" }, { kind: "tmb", source: "lifecycle" }));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("code_graph.read");
  });

  test("through the tool server: the answer is JSON with tmb's fields, and an unknown tool is named", async () => {
    const session = new ToolSession(project, "host-a");
    try {
      const result = await session.call("code_graph_find", { query: "applyDiscount", role: "worker" });
      expect(result.isError).toBeUndefined();
      const answer = JSON.parse((result.content[0] as { text: string }).text) as Answer;
      expect(answer.untrusted).toBe(UNTRUSTED_NOTE);
      expect((answer.hits as unknown[]).length).toBeGreaterThan(0);
      await expect(session.call("code_graph_nothing", {})).rejects.toMatchObject({ code: -32602, message: "Unknown tool: code_graph_nothing" });
    } finally {
      session.close();
    }
  });
});

describe("code_graph_diff", () => {
  const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
  type Side = { commit: string };
  type DiffAnswer = Answer & { base: Side; candidate: Side; added: { items: { qualifiedName: string }[] } };
  const diff = (input: Record<string, unknown>, actor: Actor = REVIEWER) => call("code_graph_diff", input, actor) as Promise<DiffAnswer>;
  const added = (answer: DiffAnswer) => answer.added.items.map((item) => item.qualifiedName);

  /** A feature branch with one commit on it past its base, and a task on it with one commit in its worktree. */
  function featureAndTask(): { taskId: string; taskCommit: string } {
    const issueId = issueCreate(store, HUMAN, { title: "Taxes" }).id;
    featureStart(store, HUMAN, { name: "feat/tax" }, context());
    git(project, "checkout", "-q", "feat/tax");
    commit(project, { "src/pricing/fee.ts": "export function addFee(total: number) { return total + 1; }\n" }, "fee");
    git(project, "checkout", "-q", "main");
    const task = taskStart(
      store,
      PLANNER,
      { issue_id: issueId, kind: "code", intent: "Add tax\n\nAdd a tax step.", files: ["src/pricing"], criteria: ["SC1: tax is added"], feature: "feat/tax" },
      context(),
    );
    const taskCommit = commit(task.worktree!, { "src/pricing/tax.ts": "export function addTax(total: number) { return total * 1.2; }\n" }, "tax");
    return { taskId: task.id, taskCommit };
  }

  test("the reviewer's tools/list holds code_graph_diff with code-graph's annotations, the one listed tool whose readOnlyHint is false", () => {
    const theirs = new GraphSession(project, { db: graphDbPath(project) }).listTools().find((tool) => tool.name === "code_graph_diff")!;
    const served = listTools().filter((tool) => !isOperationName(tool.name));
    expect(served.filter((tool) => tool.annotations?.readOnlyHint !== true).map((tool) => tool.name)).toEqual(["code_graph_diff"]);
    const listed = served.find((tool) => tool.name === "code_graph_diff")!;
    expect(listed.annotations).toEqual(theirs.annotations!);
    expect(listed.title).toBe(theirs.title ?? CODE_GRAPH_TITLES.code_graph_diff!);
    expect(toolsOutOfReach(defaultPermissions("reviewer"))).not.toContain("code_graph_diff");
  });

  test("with feature, it diffs the branch's base commit against its tip, no commit id given", async () => {
    featureAndTask();
    const feature = store.findFeature("feat/tax")!;
    const answer = await diff({ feature: "feat/tax" });
    // No base commit merged in since the cut: the merge-base is the commit the branch was cut at.
    expect(answer.base.commit).toBe(feature.baseCommit);
    expect(answer.candidate.commit).toBe(git(project, "rev-parse", "feat/tax"));
    expect(added(answer)).toEqual(["addFee"]);
    expect(answer.freshness.feature).toEqual({ name: "feat/tax", commit: git(project, "rev-parse", "feat/tax") });
  });

  test("after new base commits were merged in, with feature it diffs from the merge-base feature_brief reviews from, so the base's own commits are not in it", async () => {
    featureStart(store, HUMAN, { name: "feat/tax" }, context());
    git(project, "checkout", "-q", "feat/tax");
    commit(project, { "src/pricing/fee.ts": "export function addFee(total: number) { return total + 1; }\n" }, "fee");
    git(project, "checkout", "-q", "main");
    const landed = commit(project, { "src/theirs.ts": "export function theirs() { return 1; }\n" }, "theirs");
    git(project, "checkout", "-q", "feat/tax");
    git(project, "merge", "-q", "--no-edit", "main");
    git(project, "checkout", "-q", "main");
    const feature = store.findFeature("feat/tax")!;
    expect(feature.baseCommit).not.toBe(landed);

    const answer = await diff({ feature: "feat/tax" });
    expect(answer.base.commit).toBe(landed);
    expect(answer.base.commit).toBe(featureBrief(store, PLANNER, { feature: "feat/tax" }, context()).mergeBase);
    expect(answer.candidate.commit).toBe(git(project, "rev-parse", "feat/tax"));
    expect(added(answer)).toEqual(["addFee"]);
  });

  test("with task_id, it diffs the task's base commit against its commit, no commit id given", async () => {
    const { taskId, taskCommit } = featureAndTask();
    const answer = await diff({ task_id: taskId }, WORKER);
    expect(answer.base.commit).toBe(store.getTask(taskId)!.baseCommit!);
    expect(answer.candidate.commit).toBe(taskCommit);
    expect(added(answer)).toContain("addTax");
  });

  test("a closed task uses its recorded fold range even after the feature advances", async () => {
    const { taskId, taskCommit } = featureAndTask();
    const originalBase = store.getTask(taskId)!.baseCommit!;
    await diff({ feature: "feat/tax" });
    const db = openGraphDb(project);
    try {
      db.query("UPDATE layers SET extractor = ? WHERE layer = ?").run(EXTRACTOR_VERSION + 1, featureLayer(store.findFeature("feat/tax")!.id));
    } finally {
      db.close();
    }
    git(project, "checkout", "-q", "feat/tax");
    const sibling = commit(project, { "src/pricing/sibling.ts": "export function addSibling() {}\n" }, "sibling");
    git(project, "cherry-pick", taskCommit);
    const folded = git(project, "rev-parse", "HEAD");
    store.updateTask(WORKER, taskId, { state: "done", move: { cause: "folded", causeRef: null }, commitSha: folded, foldedFrom: sibling });
    commit(project, { "src/pricing/later.ts": "export function addLater() {}\n" }, "later");
    git(project, "checkout", "-q", "main");

    const implicit = await diff({ task_id: taskId });
    expect(implicit.freshness.feature?.commit).toBe(originalBase);
    expect(implicit.base.commit).toBe(sibling);
    expect(implicit.candidate.commit).toBe(folded);
    expect(added(implicit)).toEqual(["addTax"]);

    const explicit = await diff({ task_id: taskId, base: `${originalBase}..${folded}` });
    expect(explicit.base.commit).toBe(originalBase);
    expect(explicit.candidate.commit).toBe(folded);
    expect(added(explicit)).toEqual(["addSibling", "addTax"]);
  });

  test("a base or candidate the caller gives wins over the view's", async () => {
    const { taskCommit } = featureAndTask();
    const tip = git(project, "rev-parse", "feat/tax");
    const answer = await diff({ feature: "feat/tax", base: tip, candidate: taskCommit });
    expect(answer.base.commit).toBe(tip);
    expect(answer.candidate.commit).toBe(taskCommit);
    const baseOnly = await diff({ feature: "feat/tax", base: git(project, "rev-parse", "main") });
    expect(baseOnly.candidate.commit).toBe(tip);
  });

  test("each changed or removed symbol carries the unresolved references to its name, so no callers is told from not known", async () => {
    const base = commit(project, {
      "src/legacy.ts": "export function legacy() {\n  return 0;\n}\n",
      "src/untyped.ts": "export function untyped(x: any) {\n  x.legacy();\n  return x.applyDiscount();\n}\n",
    });
    rmSync(path.join(project, "src/legacy.ts"));
    const candidate = commit(project, { "src/pricing/discount.ts": "export function applyDiscount(total: number): number {\n  return total;\n}\n" });
    type Changed = { removed: { items: { unresolved: { total: number; items: { caller: string }[] } }[] }; changed: { items: { unresolved: { total: number } }[] } };
    const answer = (await diff({ base, candidate })) as DiffAnswer & Changed;
    expect(answer.removed.items.map((item) => item.unresolved.total)).toEqual([1]);
    expect(answer.changed.items.map((item) => item.unresolved.total)).toEqual([1]);
  });

  test("it never reads the main folder's working tree or index: an uncommitted change is not in it, and a side left open or cached is refused", async () => {
    featureAndTask();
    writeFileSync(path.join(project, "src/cart.ts"), "export function uncommitted(): number {\n  return 1;\n}\n");
    const answer = await diff({ feature: "feat/tax" });
    expect(added(answer)).toEqual(["addFee"]);
    expect(answer.candidate.commit).toBe(git(project, "rev-parse", "feat/tax"));

    const noSides = await refusal(diff({}));
    expect(noSides.code).toBe("invalid_input");
    expect(noSides.message).toContain("feature or task_id");
    const baseAlone = await refusal(diff({ base: git(project, "rev-parse", "main") }));
    expect(baseAlone.code).toBe("invalid_input");
    const cached = await refusal(diff({ feature: "feat/tax", cached: true }));
    expect(cached.code).toBe("refused");
    expect(cached.message).toContain("cached");
  });
});

describe("feature_brief impact evidence", () => {
  test("keeps groups and bounds aggregate evidence while retaining stale and legacy diagnostics", () => {
    const issueId = issueCreate(store, HUMAN, { title: "Review callers" }).id;
    featureStart(store, HUMAN, { name: "feat/callers" }, context());
    const feature = store.findFeature("feat/callers")!;
    git(project, "checkout", "-q", feature.name);
    const base = git(project, "rev-parse", "HEAD");
    let from = base;
    const tasks = ["legacy", "stale", "older", "recent", "latest"].map((title) => {
      const to = commit(project, { [`${title}.ts`]: "export function caller() {}\n" }, title);
      const spec = title === "legacy" ? "Legacy task intent" : JSON.stringify({
        intent: title,
        impactEvidence: title === "stale"
          ? { from: base, to, status: "available", callers: [] }
          : { from, to, status: "incomplete", callers: [], gaps: ["x".repeat(3_000)] },
      });
      const id = store.appendTask(PLANNER, { issueId, title, spec, state: "done", kind: "code", baseCommit: from, commitSha: to, featureId: feature.id });
      from = to;
      return id;
    });
    git(project, "checkout", "-q", "main");

    const { groups } = featureBrief(store, PLANNER, { feature: feature.name }, context());
    expect(groups.map(({ task }) => task)).toEqual(tasks);
    expect(groups.map(({ impactEvidence }) => impactEvidence?.status)).toEqual([
      "unavailable", "stale", undefined, "incomplete", "incomplete",
    ]);
    expect(groups[1]!.impactEvidence).toMatchObject({ gaps: [expect.stringMatching(/different commit range/)] });
    expect(groups[1]!.from).not.toBe(base);
  });
});
