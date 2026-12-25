// The tools reach the symbols an area holds by name (trustmybot/tmb#308): code_graph_area_set places functions
// and classes by path and qualified name, code_graph_area_list shows them and marks one
// no longer in the code, and find, symbol and scope name a placed function's own areas and keep or
// drop it by them when they stay inside an area or leave one out.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { indexProject } from "../../../../../src/engine/workspace/fresh.ts";
import { graphAreaRemove, graphAreas, graphAreaUpsert } from "../../../../../src/engine/tools/handlers/graph-areas.ts";
import { graphFind, graphScope, graphSymbol } from "../code-graph-calls.ts";
import { HandlerError } from "../../../../../src/engine/tools/errors.ts";
import { ToolSession } from "../../../../../src/engine/tools/server.ts";
import { OPERATIONS } from "../../../../../src/engine/tools/handlers/index.ts";
import { writeSetting } from "../../../../../src/engine/index.ts";
import type { Actor, Store } from "../../../../../src/engine/record/index.ts";
import { git } from "../../../../lib/git.ts";
import { openCopiedProjectStore } from "../../../../lib/record.ts";
import { gitRepo, writeFiles } from "../../../../lib/project.ts";

setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "claude-code" } as Actor;
const WORKER: Actor = { kind: "agent", role: "worker", host: "claude-code" } as Actor;

let project: string;
let store: Store;
const context = () => ({ projectDir: project });

function write(files: Record<string, string>): void {
  writeFiles(project, files);
}

function commit(message: string): void {
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", message);
}

const UTILS = [
  "export function formatInvoice(n: number) { return `${n}`; }",
  "export function hashPassword(p: string) { return p; }",
  "export function slugify(s: string) { return s; }",
  "",
].join("\n");

const FIXTURE: Record<string, string> = {
  ".gitignore": ".tmb/\n",
  "src/utils.ts": UTILS,
  "src/invoice.ts": "export class Invoice {\n  total() { return 1; }\n  sign() { return 2; }\n}\n",
  "src/shared/strings.ts": "export function pad(s: string) { return s; }\n",
  "README.md": "# shop\n",
};

beforeEach(async () => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-area-placement-tools-")));
  gitRepo(project, FIXTURE);
  const opened = openCopiedProjectStore(project);
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  await indexProject(project, store, { rebuild: false });
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

async function refusal(call: Promise<unknown>): Promise<HandlerError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a refusal");
}

/** billing places formatInvoice and the class Invoice; login places Invoice.sign and hashPassword; shared holds src/utils.ts by pattern. */
async function writeAreas(): Promise<void> {
  await graphAreaUpsert(store, PLANNER, { name: "shared", purpose: "Helpers.", include: ["src/utils.ts", "src/shared"] }, context());
  await graphAreaUpsert(
    store,
    PLANNER,
    { name: "billing", purpose: "Invoices.", symbols: [{ path: "src/utils.ts", name: "formatInvoice" }, { path: "src/invoice.ts", name: "Invoice" }] },
    context(),
  );
  await graphAreaUpsert(
    store,
    PLANNER,
    { name: "login", purpose: "Sign-in.", symbols: [{ path: "src/invoice.ts", name: "Invoice.sign" }, { path: "src/utils.ts", name: "hashPassword" }] },
    context(),
  );
}

describe("code_graph_area_set takes symbols", () => {
  test("its schema takes symbols of a path and a name, and no longer requires include", () => {
    const schema = OPERATIONS.code_graph_area_set.inputSchema;
    expect(schema.required).toEqual(["name", "purpose"]);
    expect(schema.properties.symbols).toMatchObject({ type: "array", items: { type: "object", required: ["path", "name"], additionalProperties: false } });
  });

  test("an area with symbols and no include is written, and its answer shows the symbols", async () => {
    const { area } = await graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "Invoices.", symbols: [{ path: "src/utils.ts", name: "formatInvoice" }] }, context());
    expect(area).toMatchObject({ name: "billing", include: [], symbols: [{ path: "src/utils.ts", name: "formatInvoice" }], placed: 1, status: "ok" });
    expect(area.symbols[0]).not.toHaveProperty("gone");
  });

  test("an area with neither include nor symbols is refused", async () => {
    const error = await refusal(graphAreaUpsert(store, PLANNER, { name: "empty", purpose: "x" }, context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("needs at least one pattern to include or one symbol placed by name");
    const emptyLists = await refusal(graphAreaUpsert(store, PLANNER, { name: "empty", purpose: "x", include: [], symbols: [] }, context()));
    expect(emptyLists.code).toBe("refused");
  });

  test("a symbol not in the code is refused with the name and the next step, and nothing is written", async () => {
    const error = await refusal(
      graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "x", symbols: [{ path: "src/utils.ts", name: "formatInvoice" }, { path: "src/utils.ts", name: "chargeCard" }] }, context()),
    );
    expect(error.code).toBe("refused");
    expect(error.message).toContain("src/utils.ts#chargeCard");
    expect(error.message).not.toContain("src/utils.ts#formatInvoice");
    expect(error.message).toContain("code_graph_find");
    expect((await graphAreas(store, PLANNER, {}, context())).areas.map((a) => a.name)).not.toContain("billing");
  });

  test("a call that still says placements, their former name, writes them", async () => {
    const session = new ToolSession(project, "host-a");
    try {
      const answer = await session.call("code_graph_area_set", { name: "billing", purpose: "Invoices.", placements: [{ path: "src/utils.ts", name: "formatInvoice" }] });
      expect(JSON.parse((answer.content[0] as { text: string }).text).area).toMatchObject({ symbols: [{ path: "src/utils.ts", name: "formatInvoice" }], placed: 1 });
    } finally {
      session.close();
    }
  });

  test("a symbol missing its name is refused as invalid input", async () => {
    const error = await refusal(graphAreaUpsert(store, PLANNER, { name: "billing", purpose: "x", symbols: [{ path: "src/utils.ts" }] }, context()));
    expect(error.code).toBe("invalid_input");
    expect(error.message).toContain("symbols");
  });
});

describe("code_graph_area_list shows symbols", () => {
  test("each area lists the symbols it holds by name and how many; one no longer in the code is marked gone", async () => {
    await writeAreas();
    const before = (await graphAreas(store, PLANNER, {}, context())).areas.find((a) => a.name === "billing")!;
    expect(before).toMatchObject({ placed: 2, status: "ok", symbols: [{ path: "src/utils.ts", name: "formatInvoice" }, { path: "src/invoice.ts", name: "Invoice" }] });

    write({ "src/utils.ts": UTILS.replace("formatInvoice", "renderInvoice") });
    commit("rename formatInvoice");
    await indexProject(project, store, { rebuild: false });
    const after = (await graphAreas(store, PLANNER, {}, context())).areas.find((a) => a.name === "billing")!;
    expect(after.status).toBe("broken");
    expect(after.symbols).toEqual([
      { path: "src/utils.ts", name: "formatInvoice", gone: true },
      { path: "src/invoice.ts", name: "Invoice" },
    ]);
  });
});

describe("lookups name a symbol's own areas and filter by them", () => {
  test("a find hit and a symbol card name a placed function's own areas first, a member its class's, a file its file's", async () => {
    await writeAreas();
    const hit = (await graphFind(store, PLANNER, { query: "formatInvoice" }, context())).hits.find((h) => h.kind === "symbol" && h.qualifiedName === "formatInvoice");
    expect(hit && "areas" in hit && hit.areas).toEqual(["billing", "shared"]);
    const slugify = (await graphFind(store, PLANNER, { query: "slugify" }, context())).hits.find((h) => h.kind === "symbol");
    expect(slugify && "areas" in slugify && slugify.areas).toEqual(["shared"]);

    const total = (await graphSymbol(store, PLANNER, { name: "Invoice.total" }, context())).cards[0]!;
    expect(total.areas).toEqual(["billing"]);
    const sign = (await graphSymbol(store, PLANNER, { name: "Invoice.sign" }, context())).cards[0]!;
    expect(sign.areas).toEqual(["login"]);
    const file = (await graphSymbol(store, PLANNER, { name: "src/utils.ts" }, context())).cards[0]!;
    expect(file.areas).toEqual(["shared", "billing", "login"]);
  });

  test("find inside an area keeps a function when any of its areas matches and drops its file's other functions", async () => {
    await writeAreas();
    const inBilling = async (query: string) => (await graphFind(store, PLANNER, { query, area: "billing" }, context())).hits;
    expect((await inBilling("formatInvoice")).map((h) => h.kind === "symbol" && h.qualifiedName)).toContain("formatInvoice");
    expect((await inBilling("hashPassword")).filter((h) => h.kind === "symbol")).toEqual([]);
    expect((await inBilling("slugify")).filter((h) => h.kind === "symbol")).toEqual([]);
    // A function in billing and shared matches either area.
    const inShared = (await graphFind(store, PLANNER, { query: "formatInvoice", area: "shared" }, context())).hits;
    expect(inShared.some((h) => h.kind === "symbol" && h.qualifiedName === "formatInvoice")).toBe(true);
    // A file-level row is kept by the file's areas: utils.ts holds a function billing places.
    expect((await inBilling("src/utils.ts")).some((h) => h.kind === "file" && h.path === "src/utils.ts")).toBe(true);
  });

  test("find leaving an area out drops a function placed in it and keeps the rest of its file's functions", async () => {
    await writeAreas();
    const skipping = async (query: string) => (await graphFind(store, PLANNER, { query, skip_areas: ["login"] }, context())).hits.filter((h) => h.kind === "symbol");
    expect(await skipping("hashPassword")).toEqual([]);
    expect((await skipping("Invoice.sign")).map((h) => h.kind === "symbol" && h.qualifiedName)).not.toContain("Invoice.sign");
    expect((await skipping("slugify")).map((h) => h.kind === "symbol" && h.qualifiedName)).toContain("slugify");
  });

  test("a misspelt name finds nothing outside the area that holds it, neither a hit nor a near name", async () => {
    await writeAreas();
    const login = await graphFind(store, PLANNER, { query: "formatInvoce", area: "login" }, context());
    expect(login.hits).toEqual([]);
    expect(login.nearest ?? []).toEqual([]);
    const billing = await graphFind(store, PLANNER, { query: "formatInvoce", area: "billing" }, context());
    // Billing holds formatInvoice, so it is offered, as a hit or as a near name.
    const offered = [...billing.hits.flatMap((h) => (h.kind === "symbol" ? [h.qualifiedName] : [])), ...(billing.nearest ?? []).map((n) => n.qualifiedName)];
    expect(offered).toContain("formatInvoice");
  });

  test("a scope inside an area seeds from its functions and names each file's areas", async () => {
    await writeAreas();
    const result = await graphScope(store, PLANNER, { objective: "formatInvoice", area: "billing" }, context());
    expect(result.files.find((f) => f.path === "src/utils.ts")?.areas).toEqual(["shared", "billing", "login"]);
    const unknown = await refusal(graphScope(store, PLANNER, { objective: "formatInvoice", area: "payments" }, context()));
    expect(unknown.code).toBe("invalid_input");
    expect(unknown.message).toContain("payments");
  });
});

describe("tmb's area tools", () => {
  test("they refuse with tmb's codes, writing and removing are the planner's, and the list holds the unplaced files asked for", async () => {
    const missing = await refusal(graphAreaUpsert(store, PLANNER, { name: "payments", purpose: "x", include: ["src/payments/**"] }, context()));
    expect(missing.code).toBe("refused");
    expect(missing.message).toContain("src/payments/**");
    await graphAreaUpsert(store, PLANNER, { name: "shared", purpose: "Helpers.", include: ["src/shared"] }, context());
    for (const [name, input] of [["code_graph_area_set", { name: "login", purpose: "x", include: ["src"] }], ["code_graph_area_remove", { name: "shared" }]] as const) {
      expect((await refusal((async () => OPERATIONS[name].run(store, WORKER, input, context()))())).code).toBe("refused");
    }

    const all = (await graphAreas(store, PLANNER, {}, context())).unplaced;
    expect(all.files).toContain("src/utils.ts");
    expect(all.files).not.toContain("src/shared/strings.ts");
    expect((await graphAreas(store, PLANNER, { unplaced: 1 }, context())).unplaced).toEqual({ count: all.count, files: all.files.slice(0, 1) });

    expect((await refusal(graphAreaRemove(store, PLANNER, { name: "tests" }, context()))).code).toBe("refused");
    expect((await refusal(graphAreaRemove(store, PLANNER, { name: "billing" }, context()))).code).toBe("not_found");
    expect(await graphAreaRemove(store, PLANNER, { name: "shared" }, context())).toMatchObject({ removed: "shared" });
  });
});
