// The session start on base commits not compared with the code graph's areas and concepts: the project map's line, and
// the short one that stands for it when the text is cut to the host's budget.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { handleEvent, rememberCompared } from "../../../../src/engine/index.ts";
import { PROJECT_MAP_HEADING } from "../../../../src/engine/session/project-map.ts";
import { repoOfRow } from "../../../../src/engine/workspace/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { commitFiles, gitRepo } from "../../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../../lib/record.ts";
import { onboarded } from "./session-start-fixtures.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
/** Too small for even the shortest project map. */
const SMALL_BUDGET = 500;
const FULL = "Base commits not compared with the areas and concepts yet:";
const SHORT = "Base commits not compared yet:";

let record: TestRecord;
let ends: Record<string, { from: string; to: string }>;
beforeEach(async () => {
  const policy = { base_branch: "main", checks: [] };
  record = openRecord({ repos: { tmb: policy, api: policy } });
  onboarded(record.store);
  ends = {};
  for (const [name, commits] of [["api", 1], ["tmb", 3]] as const) {
    const dir = path.join(record.dir, name);
    mkdirSync(dir);
    const from = gitRepo(dir, { "price.ts": "export const price = 0;\n" });
    let to = from;
    for (let price = 1; price <= commits; price++) to = commitFiles(dir, { "price.ts": `export const price = ${price};\n` });
    ends[name] = { from, to };
    await buildFirstGraph(record.dir, record.store, name);
    await runTool("code_graph_concept_set", record.store, PLANNER, { name: "Price rule", kind: "rule", body: "A rule.", anchors: ["price.ts"], repo: name }, { projectDir: record.dir });
  }
});
afterEach(() => record.close());

const start = (budget?: number) => handleEvent({ type: "session-start", projectDir: record.dir, unattended: false, texts: { withRole: false, budget, budgetUnit: "bytes" } }).context;
const compareAll = (name: string) => rememberCompared(record.store, repoOfRow(record.store, record.dir, { repo: name }), undefined, ends[name]!);

test("a start whose project map is cut says in one short line how many each repo has left, and a whole one only the full line", () => {
  const whole = start();
  expect(whole.split(FULL)).toHaveLength(3);
  expect(whole).not.toContain(SHORT);

  const cut = start(SMALL_BUDGET);
  expect(Buffer.byteLength(cut)).toBeLessThanOrEqual(SMALL_BUDGET);
  expect(cut).toContain("cut to fit");
  expect(cut.split("\n")).toContain(`${SHORT} api 1, tmb 3 (\`tmb index\`)`);

  compareAll("tmb");
  expect(start(SMALL_BUDGET).split("\n")).toContain(`${SHORT} api 1 (\`tmb index\`)`);
});

test("with nothing left neither line is there, cut or whole", () => {
  for (const name of Object.keys(ends)) compareAll(name);
  expect(start()).toContain(PROJECT_MAP_HEADING);
  for (const text of [start(), start(SMALL_BUDGET)]) {
    expect(text).not.toContain(FULL);
    expect(text).not.toContain(SHORT);
  }
  expect(start(SMALL_BUDGET)).toContain("cut to fit");
});
