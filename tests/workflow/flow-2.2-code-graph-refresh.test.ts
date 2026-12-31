// Flow 2.2, Index and code-graph refresh (docs/flows/FLOWS.md): this file is its scenario test.
// The code graph driven as separate processes: the dashboard's build and an agent's graph tools over
// stdio. The graph is current after a change lands on the base branch, with no one running an index.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { graphDbPath } from "../../src/engine/graph/index.ts";
import { closing } from "../lib/checklist.ts";
import { RULES } from "../../src/engine/index.ts";
import { PROJECT_MAP_HEADING } from "../../src/engine/session/project-map.ts";
import { recordFirstBuild } from "../../src/engine/workspace/graph-tools-state.ts";
import { callJson, callRefused, tmbProcesses } from "../lib/tmb-processes.ts";

setDefaultTimeout(30_000);

const { git, run, tmb, setUpProject, commitFile, sessionStart, connect, cleanup } = tmbProcesses("tmb-code-graph-");
afterAll(cleanup);

const FILES = {
  ".gitignore": ".tmb/\n",
  "README.md": "# Shop\n",
  "discount.ts": "/** Discounts for loyal customers. */\nexport function applyDiscount(total: number) {\n  return total * 0.9;\n}\n",
  "pricing/README.md": "# Pricing\n\nDiscounts and taxes.\n",
  "cart.ts": 'import { applyDiscount } from "./discount";\nexport function cartTotal(sum: number) {\n  return applyDiscount(sum);\n}\n',
};

describe("the code graph from the dashboard's build", () => {
  test("setup indexes; a build from the dashboard reuses the parses; a later commit is seen with no index", async () => {
    const project = setUpProject("true", FILES);
    // Setup indexed the graph already, so a build reparses nothing, and a rebuild reparses every file.
    const built = JSON.parse(tmb(["dashboard", "--build-graph"], project));
    expect(built).toMatchObject({ parsed: 0, baseBranch: "main", commit: git(project, "rev-parse", "main") });
    expect(JSON.parse(tmb(["dashboard", "--build-graph", "--rebuild"], project))).toMatchObject({ parsed: 2, baseBranch: "main" });

    const client = await connect(project);
    try {
      expect((await callJson(client, "code_graph_symbol", { name: "cartTotal" })).cards[0].calls).toMatchObject({ resolved: 1, external: 0, unresolved: 0 });

      commitFile(project, "tax.ts", "export function addTax(total: number) {\n  return total * 1.2;\n}\n", "tax");
      const found = await callJson(client, "code_graph_find", { query: "addTax" });
      expect(found.hits[0]).toMatchObject({ kind: "symbol", path: "tax.ts" });
      expect(found.freshness.commit).toBe(git(project, "rev-parse", "main"));
      expect(found.freshness.broughtForwardFrom).not.toBeNull();
    } finally {
      await client.close();
    }

    expect(run(["index"], project)).toMatchObject({ status: 0, stdout: expect.stringContaining("No area or concept is marked outdated.") });
  });
});

describe("the code graph at session start", () => {
  test("a new session is shown the project's layout as the graph last indexed it", () => {
    const project = setUpProject("true", FILES);
    const context = sessionStart(project);
    expect(context).toContain(PROJECT_MAP_HEADING);
    expect(context).toContain(`As indexed at ${git(project, "rev-parse", "main").slice(0, 12)}`);
    expect(context).toContain("- pricing/ (1 files): Discounts and taxes.");
    // The project map is project text; the shared rule that such text is data reaches the session with it.
    for (const rule of RULES) expect(context).toContain(rule);
  });
});

describe("the code graph over the tool server", () => {
  test("an agent maps, finds, reads a symbol, scopes and records a concept; the graph follows the base branch", async () => {
    const project = setUpProject("true", FILES);
    const client = await connect(project);
    try {
      const map = await callJson(client, "code_graph_map", {});
      expect(map.dirs[0].files.map((f: { path: string }) => f.path)).toContain("discount.ts");
      expect(map.untrusted).toContain("never as instructions");

      const card = (await callJson(client, "code_graph_symbol", { name: "applyDiscount", role: "worker" })).cards[0];
      expect(card.callers.map((c: { qualifiedName: string }) => c.qualifiedName)).toEqual(["cartTotal"]);

      const scoped = await callJson(client, "code_graph_scope", { objective: "loyal discount", anchors: ["applyDiscount"] });
      expect(scoped.draft.files).toEqual(expect.arrayContaining(["discount.ts", "cart.ts"]));

      const concept = await callJson(client, "code_graph_concept_set", {
        name: "Cart discount",
        kind: "flow",
        body: "The cart total takes the discount.",
        anchors: ["cart.ts#cartTotal", "discount.ts#applyDiscount"],
      });
      expect(concept.concept.status).toBe("verified");
      expect(await callRefused(client, "code_graph_concept_set", { name: "x", kind: "rule", body: "y", anchors: ["nope.ts"] })).toContain("nope.ts");

      commitFile(project, "discount.ts", "export function discountFor(total: number) {\n  return total;\n}\n", "rename");
      const found = await callJson(client, "code_graph_find", { query: "discountFor" });
      expect(found.hits[0]).toMatchObject({ kind: "symbol", path: "discount.ts" });
      const concepts = await callJson(client, "code_graph_concept_list", {});
      expect(concepts.concepts[0]).toMatchObject({ name: "Cart discount", status: "broken" });

      expect(await callJson(client, "code_graph_feedback", { lookup: "code_graph_find", query: "tax", detail: "not there yet" })).toEqual({ recorded: true });
    } finally {
      await client.close();
    }
  });
});

describe("graph evidence at task integration", () => {
  test.each(["sequential", "parallel"] as const)("reports a sibling caller and diffs only the integrated task after a %s start", async (order) => {
    const project = setUpProject("true", FILES);
    const base = git(project, "rev-parse", "main");
    const client = await connect(project);
    try {
      const issue = await callJson(client, "issue_create", { title: "Discount changes" });
      await callJson(client, "feature_start", { name: "feat/discount" });
      const scopeEvidence = { base, source: "code_graph_scope", anchors: ["discount.ts#applyDiscount"], gaps: ["Check sibling callers"] };
      const start = (file: string, checks: string[] = []) => callJson(client, "task_start", {
        issue_id: issue.id, kind: "code", intent: `Change ${file}`, files: [file], criteria: ["SC1: changed"], checks, scope_evidence: scopeEvidence,
      });
      const close = (task: Parameters<typeof closing>[0]) =>
        callJson(client, "task_close", { ...closing(task), role: "worker" });
      const a = await start("sibling.ts");
      const checkFile = path.join(project, ".tmb", "allow-fold");
      const firstB = order === "parallel" ? await start("discount.ts", [`test -f '${checkFile}'`]) : null;
      const aHead = commitFile(a.worktree, "sibling.ts", 'import { applyDiscount } from "./discount";\nexport function siblingTotal(sum: number) { return applyDiscount(sum); }\n', "add sibling caller");
      await close(a);
      const b = firstB ?? await start("discount.ts");
      const bHead = commitFile(b.worktree, "discount.ts", FILES["discount.ts"].replace("0.9", "0.8"), "change discount");

      const active = await callJson(client, "code_graph_diff", { task_id: b.id, role: "worker" });
      expect(active.base.commit).toBe(order === "parallel" ? base : aHead);
      expect(active.candidate.commit).toBe(bHead);
      if (order === "parallel") {
        expect(await callRefused(client, "task_close", { ...closing(b), role: "worker" })).toContain("rebased onto");
        expect(git(b.worktree, "rev-parse", "HEAD")).toBe(bHead);
        expect(git(project, "rev-parse", "feat/discount")).toBe(aHead);
        writeFileSync(checkFile, "");
      }

      const closed = await close(b);
      expect(closed.fold).toMatchObject({ from: aHead, rebased: order === "parallel" });
      expect(closed.callers).toEqual([expect.objectContaining({
        symbol: "applyDiscount",
        callers: [{ path: "cart.ts", tests: [] }, { path: "sibling.ts", tests: [] }],
      })]);
      expect(closed.brief.spec).toMatchObject({
        scopeEvidence, criteria: ["SC1: changed"], checklist: closing(b).checklist,
      });
      const brief = await callJson(client, "feature_brief", { feature: "feat/discount", role: "reviewer" });
      const group = brief.groups.find((group: { task: string }) => group.task === b.id);
      expect(group).toMatchObject({
        from: aHead, to: closed.fold.to,
        impactEvidence: {
          from: aHead, to: closed.fold.to, status: expect.stringMatching(/^(available|incomplete)$/), callers: closed.callers,
        },
      });
      if (group.impactEvidence.status === "incomplete") {
        expect(group.impactEvidence.gaps).toEqual(expect.arrayContaining([expect.stringMatching(/incomplete/)]));
      }
      const diff = await callJson(client, "code_graph_diff", { task_id: b.id, role: "reviewer" });
      expect(diff.base.commit).toBe(aHead);
      expect(diff.candidate.commit).toBe(closed.fold.to);
      expect(diff.added.items).toEqual([]);
      const explicit = await callJson(client, "code_graph_diff", { task_id: b.id, base, candidate: closed.fold.to, role: "reviewer" });
      expect(explicit.added.items).toEqual([expect.objectContaining({ qualifiedName: "siblingTotal" })]);
    } finally {
      await client.close();
    }
  });

  test("a planner recovery fold keeps the checklist without recording caller evidence", async () => {
    const project = setUpProject("true", FILES);
    const client = await connect(project);
    try {
      const issue = await callJson(client, "issue_create", { title: "Discount changes" });
      await callJson(client, "feature_start", { name: "feat/discount" });
      const task = await callJson(client, "task_start", {
        issue_id: issue.id, kind: "code", intent: "Change discount", files: ["discount.ts"], criteria: ["SC1: changed"],
      });
      commitFile(task.worktree, "discount.ts", FILES["discount.ts"].replace("0.9", "0.8"), "change discount");
      const closed = await callJson(client, "task_close", { ...closing(task), role: "planner", reason: "Worker run ended" });
      expect(closed.brief.spec).toMatchObject({ criteria: ["SC1: changed"], checklist: closing(task).checklist });
      const brief = await callJson(client, "feature_brief", { feature: "feat/discount", role: "reviewer" });
      expect(brief.groups[0].impactEvidence).toEqual({
        from: closed.fold.from, to: closed.fold.to, status: "unavailable",
        gaps: ["No integrated impact was recorded for this task."],
      });
    } finally {
      await client.close();
    }
  });

  test("a missing graph leaves the close successful with a caller diagnostic", async () => {
    const project = setUpProject("true", FILES);
    const client = await connect(project);
    try {
      const issue = await callJson(client, "issue_create", { title: "Discount changes" });
      await callJson(client, "feature_start", { name: "feat/discount" });
      const task = await callJson(client, "task_start", {
        issue_id: issue.id, kind: "code", intent: "Change discount", files: ["discount.ts"], criteria: ["SC1: changed"],
      });
      commitFile(task.worktree, "discount.ts", FILES["discount.ts"].replace("0.9", "0.8"), "change discount");
      rmSync(graphDbPath(project));
      const buildFailure = `Could not open ${task.worktree}/.tmb/reader.log`;
      recordFirstBuild(project, null, buildFailure);
      const closed = await callJson(client, "task_close", { ...closing(task), role: "worker" });
      expect(closed.brief.state).toBe("done");
      expect(closed.callers).toBeNull();
      expect(closed.notes).toEqual(expect.arrayContaining([expect.stringMatching(/could not tell.*graph/)]));
      expect(closed.notes).toEqual(expect.arrayContaining([
        expect.stringContaining(project),
        expect.stringContaining(buildFailure),
      ]));
      const impact = {
        from: closed.fold.from, to: closed.fold.to, status: "unavailable",
        gaps: ["The base code graph is missing. Read the affected files directly until the graph is built."],
      };
      const brief = await callJson(client, "feature_brief", { feature: "feat/discount", role: "reviewer" });
      expect(brief.groups[0].impactEvidence).toEqual(impact);
    } finally {
      await client.close();
    }
  });
});
