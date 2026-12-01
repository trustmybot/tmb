// A concept may name its design page: a doc of the repo, as its path with an optional #heading
// matched as GitHub links to a Markdown heading (trustmybot/tmb#471). The page must be on the base
// branch to be written, each index of the base branch re-checks it with the anchors, and a graph
// of the schema before keeps its concepts, each with no page. Runs against real git repositories.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GRAPH_SCHEMA_VERSION, openGraphDb } from "../../../../src/engine/graph/database/db.ts";
import { indexProject } from "../../../../src/engine/workspace/fresh.ts";
import { graphConcepts, graphConceptUpsert, HandlerError } from "../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, writeSetting } from "../../../../src/engine/index.ts";
import { formatConcepts } from "../../../../src/cli/commands/graph.ts";
import type { Actor, Store } from "../../../../src/engine/record/index.ts";
import { git } from "../../../lib/git.ts";

// Every test file sets this: bun's 5s fails slow tests on a busy machine (tests/README.md).
setDefaultTimeout(30_000);

const HUMAN: Actor = { kind: "human" };
const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };

let project: string;
let store: Store;

function commit(files: Record<string, string | null>): void {
  for (const [file, text] of Object.entries(files)) {
    const full = path.join(project, file);
    if (text === null) {
      rmSync(full, { force: true });
      continue;
    }
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  git(project, "add", "-A");
  git(project, "commit", "-q", "-m", "change");
}

const context = () => ({ projectDir: project });

async function refusal(call: () => Promise<unknown>): Promise<HandlerError> {
  try {
    await call();
  } catch (error) {
    if (error instanceof HandlerError) return error;
    throw error;
  }
  throw new Error("expected a HandlerError, but the call succeeded");
}

const DESIGN = "# Checkout\n\nHow an order is paid.\n\n## Order of steps\n\nThe order is charged before it is saved.\n";

beforeEach(() => {
  project = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-design-page-")));
  git(project, "init", "-q", "-b", "main");
  commit({
    ".gitignore": ".tmb/\n",
    "src/checkout.ts": "export function chargeCard(): void {}\nexport function saveOrder(): void {}\n",
    "docs/design/checkout.md": DESIGN,
  });
  const opened = openProjectStore(project, { create: true });
  if (!opened.ok) throw opened.error;
  store = opened.store;
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "review_mode", "agile");
  writeSetting(store, HUMAN, "checks", ["true"]);
});

afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
});

const concept = (name: string, designPage?: string) => ({
  name,
  kind: "flow",
  body: "An order is charged, then saved.",
  anchors: ["src/checkout.ts#chargeCard", "src/checkout.ts#saveOrder"],
  ...(designPage === undefined ? {} : { design_page: designPage }),
});

const read = async (name: string) => (await graphConcepts(store, PLANNER, { name }, context())).concepts[0]!;

describe("writing a concept with a design page", () => {
  test("a page on the base branch, with or without a #heading, is stored and read back by the tool and the command line", async () => {
    const whole = await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md"), context());
    expect(whole.concept).toMatchObject({ name: "Checkout", status: "verified", designPage: "docs/design/checkout.md" });
    const headed = await graphConceptUpsert(store, PLANNER, concept("Checkout steps", "./docs/design/checkout.md#Order-of-steps"), context());
    expect(headed.concept).toMatchObject({ status: "verified", designPage: "docs/design/checkout.md#order-of-steps" });

    expect((await read("Checkout")).designPage).toBe("docs/design/checkout.md");
    expect((await read("Checkout steps")).designPage).toBe("docs/design/checkout.md#order-of-steps");
    const listed = formatConcepts(await graphConcepts(store, PLANNER, {}, context()));
    expect(listed).toContain("design page: docs/design/checkout.md\n");
    expect(listed).toContain("design page: docs/design/checkout.md#order-of-steps");
  });

  test("a concept with no page reads back with none, and the command line shows no page line", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout"), context());
    expect((await read("Checkout")).designPage).toBeNull();
    expect(formatConcepts(await graphConcepts(store, PLANNER, {}, context()))).not.toContain("design page");
  });

  test("rewriting a concept without its page drops the page", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md"), context());
    await graphConceptUpsert(store, PLANNER, concept("Checkout"), context());
    expect((await read("Checkout")).designPage).toBeNull();
  });

  test("a page that is not on the base branch is refused, naming the missing file", async () => {
    const error = await refusal(() => graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/payments.md"), context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("no file docs/design/payments.md");
    expect((await graphConcepts(store, PLANNER, {}, context())).concepts).toEqual([]);
  });

  test("a page only in the working folder is refused: the page is read from git", async () => {
    mkdirSync(path.join(project, "docs/design"), { recursive: true });
    writeFileSync(path.join(project, "docs/design/draft.md"), "# Draft\n");
    const error = await refusal(() => graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/draft.md"), context()));
    expect(error.message).toContain("no file docs/design/draft.md");
  });

  test("a heading the page does not have is refused, naming the missing heading", async () => {
    const error = await refusal(() => graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md#refunds"), context()));
    expect(error.code).toBe("refused");
    expect(error.message).toContain("no heading #refunds in docs/design/checkout.md");
  });

  test("a missing anchor and a missing page are both named", async () => {
    const error = await refusal(() =>
      graphConceptUpsert(store, PLANNER, { ...concept("Checkout", "docs/design/gone.md"), anchors: ["src/checkout.ts#refund"] }, context()),
    );
    expect(error.message).toContain("src/checkout.ts#refund");
    expect(error.message).toContain("no file docs/design/gone.md");
  });
});

describe("each index of the base branch re-checks the page", () => {
  test("a reworded heading marks the concept broken and names the design page as the cause", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md#order-of-steps"), context());
    await graphConceptUpsert(store, PLANNER, concept("No page"), context());
    commit({ "docs/design/checkout.md": DESIGN.replace("## Order of steps", "## Steps in order") });

    const broken = await read("Checkout");
    expect(broken.status).toBe("broken");
    expect(broken.statusReason).toContain("design page");
    expect(broken.statusReason).toContain("no heading #order-of-steps in docs/design/checkout.md");
    expect(broken.anchors.every((a) => a.present)).toBe(true);
    expect(broken.designPage).toBe("docs/design/checkout.md#order-of-steps");
    expect(await read("No page")).toMatchObject({ status: "verified", statusReason: null });
  });

  test("a removed page marks the concept broken, a rebuild keeps it so, and rewriting the concept mends it", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md"), context());
    commit({ "docs/design/checkout.md": null, "docs/design/flow.md": DESIGN });

    const broken = await read("Checkout");
    expect(broken.status).toBe("broken");
    expect(broken.statusReason).toContain("design page gone at");
    expect(broken.statusReason).toContain("no file docs/design/checkout.md");

    await indexProject(project, store, { rebuild: true });
    expect(await read("Checkout")).toMatchObject({ status: "broken", designPage: "docs/design/checkout.md" });

    const mended = await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/flow.md"), context());
    expect(mended.concept).toMatchObject({ status: "verified", designPage: "docs/design/flow.md" });
  });

  test("a page that stays is still verified at the next index", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout", "docs/design/checkout.md#order-of-steps"), context());
    commit({ "src/other.ts": "export const x = 1;\n" });
    expect(await read("Checkout")).toMatchObject({ status: "verified", statusReason: null });
  });
});

describe(`schema ${GRAPH_SCHEMA_VERSION}: a concept's design page`, () => {
  test("a graph of the schema before opens and keeps its concepts, each with no page", async () => {
    await graphConceptUpsert(store, PLANNER, concept("Checkout"), context());
    const before = openGraphDb(project, null);
    before.run("ALTER TABLE concepts DROP COLUMN design_page");
    before.run(`PRAGMA user_version = ${GRAPH_SCHEMA_VERSION - 1}`);
    before.close();

    const db = openGraphDb(project, null);
    try {
      expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: GRAPH_SCHEMA_VERSION });
      expect(db.query("SELECT name, design_page FROM concepts").all()).toEqual([{ name: "Checkout", design_page: null }]);
    } finally {
      db.close();
    }
    expect(await read("Checkout")).toMatchObject({ status: "verified", designPage: null });
  });
});
