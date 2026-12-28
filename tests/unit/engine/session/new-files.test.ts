// Which files that commits added `tmb index --commits` names as code no concept covers, from the graph of a real build.
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { outdatedEntries } from "../../../../src/engine/session/outdated-entries.ts";
import { repoOfRow } from "../../../../src/engine/workspace/index.ts";
import { buildFirstGraph } from "../../../lib/first-graph.ts";
import { git } from "../../../lib/git.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;
/** A rule of its own for each name, so that git takes no file for a rename of another. */
const rule = (name: string) => `export function ${name}(${name}Given: number) {\n  const ${name}Limit = ${name.length};\n  return ${name}Given > ${name}Limit;\n}\n`;

let record: TestRecord;
let project: string;
beforeAll(() => {
  record = openRecord({ base_branch: "main" });
  project = record.dir;
});
afterAll(() => record.close());

const newFiles = (commits: string) => outdatedEntries(project, repoOfRow(record.store, project, { repo: null }), { commits })!.newFiles;

describe("of the files a commit added", () => {
  const ACTING = {
    "function.ts": rule("limit"),
    "arrow.ts": "export const double = (n: number) => n * 2;\n",
    "class.ts": "export class Till {\n  open(): number {\n    return 1;\n  }\n}\n",
    "component.tsx": "export function Page() {\n  return <p>Hello</p>;\n}\n",
    "program.ts": 'import { limit } from "./function.ts";\n\nlimit(3);\n',
    "rules/index.ts": rule("indexRule"),
    "types.ts": `export type Named = { name: string };\n\n${rule("namedRule")}`,
    "rule.py": "class Rule:\n    def holds(self):\n        return True\n",
    "place.sh": "set -e\n",
    "place.ps1": 'Write-Output "placed"\n',
  };
  const LEFT_OUT = {
    "index.ts": 'export { limit } from "./function.ts";\nexport * from "./class.ts";\n',
    "shapes.ts": "export interface Check {\n  run(given: string): boolean;\n}\n\nexport type Place = { at: string; go(): void };\n",
    "values.ts": 'export const FIRST = 1;\nexport const NAMES = new Set(["a", "b"]);\n',
    "outside.d.ts": "export declare function outside(given: string): void;\n",
    "tests/function.test.ts": rule("tested"),
    "notes.md": "# Notes\n",
    "settings.json": '{ "a": 1 }\n',
  };
  let added: string;

  beforeAll(async () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "old.ts": rule("old") });
    added = commitFiles(project, { ...ACTING, ...LEFT_OUT });
    await buildFirstGraph(project, record.store);
  });

  test.each(Object.keys(ACTING))("%s is named", (file) => {
    expect(newFiles(added)).toContain(file);
  });

  test.each([...Object.keys(LEFT_OUT), "old.ts"])("%s is left out", (file) => {
    expect(newFiles(added)).not.toContain(file);
  });

  test("the list is sorted, each file once", () => {
    expect(newFiles(added)).toEqual(Object.keys(ACTING).sort());
  });

  test("one whose function a concept is anchored to is covered, as is one a concept names whole", async () => {
    const anchors = ["function.ts#limit", "class.ts"];
    await runTool("code_graph_concept_set", record.store, PLANNER, { name: "Limit", kind: "rule", body: "A rule.", anchors }, { projectDir: project });
    expect(newFiles(added)).toEqual(Object.keys(ACTING).filter((file) => !anchors.some((anchor) => anchor.startsWith(file))).sort());
  });

  test("a function placed in the tests area by name leaves its product file named", async () => {
    await runTool("code_graph_area_set", record.store, PLANNER, { name: "tests", purpose: "The tests.", include: [], symbols: [{ path: "arrow.ts", name: "double" }] }, { projectDir: project });
    expect(newFiles(added)).toContain("arrow.ts");
  });

  test("a rename adds nothing; one added and renamed after the range is named where it is now, and one deleted since is not", async () => {
    git(project, "mv", "old.ts", "renamed.ts");
    const renamed = commitFiles(project, { "moves.ts": rule("moves"), "goes.ts": rule("goes") });
    git(project, "mv", "moves.ts", "moved.ts");
    git(project, "rm", "-q", "goes.ts");
    commitFiles(project, { "later.ts": rule("later") });
    await buildFirstGraph(project, record.store);
    expect(newFiles(renamed)).toEqual(["moved.ts"]);
    expect(newFiles(`${added}..main`)).toEqual(["later.ts", "moved.ts"]);
  });

  test("more files with no concept than one page of code-graph's list holds are all read", async () => {
    const many = Object.fromEntries(Array.from({ length: 201 }, (_, at) => [`many/rule${at}.ts`, rule(`rule${at}`)]));
    const commit = commitFiles(project, many);
    await buildFirstGraph(project, record.store);
    expect(newFiles(commit)).toEqual(Object.keys(many).sort());
  });
});
