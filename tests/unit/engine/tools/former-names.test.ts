// A call by a former name of a tool or an input runs as the call by its name now: the same answer, the
// same permission check, the same change in the record, and no list that shows the former name.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listConcepts, listStoredAreas, openGraphDb, upsertArea, upsertConcept } from "../../../../src/engine/graph/index.ts";
import { writeSetting } from "../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { currentInput, FORMER_INPUT_NAMES, FORMER_TOOL_NAMES } from "../../../../src/engine/tools/former-names.ts";
import { isToolName, OPERATIONS } from "../../../../src/engine/tools/handlers/index.ts";
import { listTools, ToolSession } from "../../../../src/engine/tools/server.ts";
import { git } from "../../../lib/git.ts";
import { gitRepo, OWN_IDENTITY } from "../../../lib/project.ts";
import { openCopiedProjectStore } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const GRANT = { for_role: "worker", permission: "task.abandon", change: "grant" };
const REVOKE = { ...GRANT, change: "revoke" };
const AREA = { name: "billing", purpose: "Invoices.", include: ["src/**"] };
const CONCEPT = { name: "Card retry", kind: "rule", body: "A declined card is tried again.", anchors: ["src/retry.ts#nextTry"], questions: ["Why was my order cancelled?"] };

let project: string;
let store: Store;
let session: ToolSession;
/** How many times the server told the listener to rewrite the agent files. */
let rewrites: number;

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-former-names-")));
  gitRepo(project, { ".gitignore": ".tmb/\n.code-graph/\n", "src/retry.ts": "export function nextTry() { return 1; }\n" }, "main", OWN_IDENTITY);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  rewrites = 0;
  session = new ToolSession(project, "claude-code", false, undefined, undefined, () => {
    rewrites += 1;
    return [];
  });
});

afterEach(() => {
  session.close();
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function call(tool: string, input: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  const result = await session.call(tool, input);
  return { text: (result.content[0] as { text: string }).text, isError: result.isError === true };
}
const answer = async (tool: string, input: Record<string, unknown>) => {
  const { text, isError } = await call(tool, input);
  expect(isError ? text : null).toBeNull();
  return JSON.parse(text) as Record<string, any>;
};
/** What each grant and revoke left in the record, without its own id. */
const changes = () => store.listRoleChanges().map(({ role, permission, change, createdBy }) => ({ role, permission, change, createdBy }));

describe("team_role_change, now team_role_permission_set", () => {
  test("grants and revokes with the same answer, the same record rows and the agent files rewritten", async () => {
    const now = await answer("team_role_permission_set", GRANT);
    await answer("team_role_permission_set", REVOKE);
    const byNow = changes();
    expect(byNow).toHaveLength(2);
    expect(rewrites).toBe(2);

    const former = await answer("team_role_change", GRANT);
    expect({ ...former, id: "" }).toEqual({ ...now, id: "" });
    await answer("team_role_change", REVOKE);
    expect(rewrites).toBe(4);
    expect(changes()).toEqual([...byNow, ...byNow]);
  });

  test("a change that changes nothing rewrites no agent file, as under the name now", async () => {
    expect(await answer("team_role_change", REVOKE)).toEqual(await answer("team_role_permission_set", REVOKE));
    expect(rewrites).toBe(0);
  });

  test("is refused for a role without the permission, in the words of the name now", async () => {
    const former = await call("team_role_change", { ...GRANT, role: "worker" });
    expect(former.isError).toBe(true);
    expect(former).toEqual(await call("team_role_permission_set", { ...GRANT, role: "worker" }));
    expect(changes()).toEqual([]);
  });

  test("a wrong input is refused under the name now", async () => {
    const refused = await call("team_role_change", { ...GRANT, extra: "x" });
    expect(refused).toMatchObject({ isError: true, text: expect.stringContaining("team_role_permission_set does not take extra") });
  });
});

describe("asked_as, now search_terms", () => {
  test.each([
    ["code_graph_area_set", AREA, "area"],
    ["code_graph_concept_set", CONCEPT, "concept"],
  ])("%s takes it with the same answer", async (tool, input, field) => {
    const now = (await answer(tool, { ...input, search_terms: "bounced, give up" }))[field];
    const former = (await answer(tool, { ...input, asked_as: "bounced, give up" }))[field];
    expect(former.searchTerms).toStartWith("bounced, give up");
    expect({ ...former, updatedAt: "" }).toEqual({ ...now, updatedAt: "" });
  });

  test.each([
    ["code_graph_area_set", AREA],
    ["code_graph_concept_set", CONCEPT],
  ])("%s refuses it beside search_terms, and a role without the permission", async (tool, input) => {
    expect(await call(tool, { ...input, asked_as: "a", search_terms: "a" })).toEqual({ isError: true, text: `${tool} takes search_terms once: asked_as is its former name; give search_terms alone` });
    const former = await call(tool, { ...input, asked_as: "a", role: "worker" });
    expect(former.isError).toBe(true);
    expect(former).toEqual(await call(tool, { ...input, search_terms: "a", role: "worker" }));
  });

  test("no other tool takes it", async () => {
    expect(await call("code_graph_area_remove", { name: "billing", asked_as: "a" })).toMatchObject({ isError: true, text: expect.stringContaining("does not take asked_as") });
  });
});

describe("placements, now symbols", () => {
  const PLACED = { name: "retries", purpose: "Tries again." };
  const SYMBOLS = [{ path: "src/retry.ts", name: "nextTry" }];

  test("code_graph_area_set writes the same area by either name, and answers it as symbols", async () => {
    const now = (await answer("code_graph_area_set", { ...PLACED, symbols: SYMBOLS })).area;
    const former = (await answer("code_graph_area_set", { ...PLACED, placements: SYMBOLS })).area;
    expect(former).toMatchObject({ symbols: SYMBOLS, placed: 1, status: "ok" });
    expect({ ...former, updatedAt: "" }).toEqual({ ...now, updatedAt: "" });
    const { areas } = await answer("code_graph_area_list", {});
    expect((areas as { name: string }[]).find(({ name }) => name === "retries")).toEqual(former);
  });

  test("code_graph_area_set refuses both at once", async () => {
    expect(await call("code_graph_area_set", { ...PLACED, symbols: SYMBOLS, placements: SYMBOLS })).toEqual({ isError: true, text: "code_graph_area_set takes symbols once: placements is its former name; give symbols alone" });
  });
});

describe("a former input name of a tool passed on from code-graph", () => {
  test("code_graph_edges filters by from_lane and to_lane as by from_code_type and to_code_type", async () => {
    git(project, "checkout", "-q", "main");
    mkdirSync(path.join(project, "tests"));
    writeFileSync(path.join(project, "src/pay.ts"), 'import { nextTry } from "./retry";\nexport const pay = () => nextTry();\n');
    writeFileSync(path.join(project, "tests/retry.test.ts"), 'import { nextTry } from "../src/retry";\nexport const check = () => nextTry();\n');
    git(project, "add", ".");
    git(project, "commit", "-q", "-m", "callers");
    await answer("code_graph_area_set", { name: "retries", purpose: "Tries again.", include: ["src/retry.ts"] });

    const all = await answer("code_graph_edges", { to: "retries" });
    const now = await answer("code_graph_edges", { to: "retries", from_code_type: "test", to_code_type: "product" });
    expect(all.rows.length).toBeGreaterThan(1);
    expect(now.rows).toEqual([{ area: "tests", count: 2 }]);
    expect(await answer("code_graph_edges", { to: "retries", from_lane: "test", to_lane: "product" })).toEqual(now);
  });
});

describe("the table of former names", () => {
  test("each name now is a tool or an input of the tool, and no former name is", () => {
    for (const [former, name] of Object.entries(FORMER_TOOL_NAMES)) expect([isToolName(name), isToolName(former)]).toEqual([true, false]);
    for (const [tool, inputs] of Object.entries(FORMER_INPUT_NAMES)) {
      const fields = Object.keys(OPERATIONS[tool as keyof typeof OPERATIONS].inputSchema.properties);
      for (const [former, name] of Object.entries(inputs)) expect([fields.includes(name), fields.includes(former)]).toEqual([true, false]);
    }
  });

  test("no tool list, schema or description shows a former name", () => {
    const listed = JSON.stringify(listTools(session.listing()));
    for (const former of [...Object.keys(FORMER_TOOL_NAMES), ...Object.values(FORMER_INPUT_NAMES).flatMap((inputs) => Object.keys(inputs)), "askedAs"]) expect(listed).not.toContain(former);
  });

  test("an input is copied, not changed in place, and a name every object has is no former one", async () => {
    const given = { asked_as: "a" };
    expect(currentInput("code_graph_area_set", given)).toEqual({ search_terms: "a" });
    expect(given).toEqual({ asked_as: "a" });
    await expect(session.call("toString", {})).rejects.toThrow("Unknown tool: toString");
  });
});

test('an area and a concept stored before with the sentence "Also asked as:" are read with their words, and stay stored as they were', async () => {
  await answer("code_graph_area_list", {});
  const purpose = "Invoices.\n\nAlso asked as: charge, money back";
  const body = "A declined card is tried again.\n\nAlso asked as: bounced, Why was my order cancelled?";
  const commit = git(project, "rev-parse", "main");
  const db = openGraphDb(project);
  try {
    expect(upsertArea(db, HUMAN, { name: "billing", purpose, include: ["src/**"], exclude: [], symbols: [] }, commit)).not.toHaveProperty("reason");
    expect(upsertConcept(db, HUMAN, { name: "Card retry", kind: "rule", body, anchors: [{ path: "src/retry.ts", qualifiedName: "nextTry" }] }, { repoDir: project, commit }).concept).not.toBeNull();

    const areas = (await answer("code_graph_area_list", {})).areas as { name: string }[];
    expect(areas.find(({ name }) => name === "billing")).toMatchObject({ purpose: "Invoices.", searchTerms: "charge, money back" });
    expect((await answer("code_graph_concept_list", { name: "Card retry" })).concepts).toMatchObject([{ body: "A declined card is tried again.", searchTerms: "bounced, Why was my order cancelled?" }]);
    expect(listStoredAreas(db).find(({ name }) => name === "billing")!.purpose).toBe(purpose);
    expect(listConcepts(db).map((concept) => concept.body)).toEqual([body]);
  } finally {
    db.close();
  }
});
