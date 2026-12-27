// The `tmb index` command a planner's session start prints for the base commits not compared yet runs as printed,
// as a process of its own, and the next session start no longer counts what it compared.
import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { projectMapSection } from "../../../src/engine/session/index.ts";
import { buildFirstGraph } from "../../lib/first-graph.ts";
import { CLI_ENTRY } from "../../lib/paths.ts";
import { commitFiles, gitRepo, RECORD_IGNORE } from "../../lib/project.ts";
import { openRecord, runTool, type TestRecord } from "../../lib/record.ts";

setDefaultTimeout(30_000);

const PLANNER = { kind: "agent", role: "planner", host: "test" } as const;

let record: TestRecord;
let project: string;
beforeEach(() => {
  record = openRecord({ base_branch: "main" });
  project = record.dir;
});
afterEach(() => record.close());

describe("the session start", () => {
  const conceptOn = (anchor: string, repo?: string) =>
    runTool("code_graph_concept_set", record.store, PLANNER, { name: "Price rule", kind: "rule", body: "A rule.", anchors: [anchor], ...(repo === undefined ? {} : { repo }) }, { projectDir: project });
  const printedCommand = (section: string) => /Run `(\S+) index ([^`]*)`/.exec(section)![2]!;
  const run = (command: string) => spawnSync(process.execPath, [CLI_ENTRY, "index", ...command.split(" ")], { cwd: project, encoding: "utf8" });

  test("gives a command that runs as printed once the area is filled in, and the line goes when that lists nothing", async () => {
    gitRepo(project, { ".gitignore": RECORD_IGNORE, "billing/price.ts": "export const price = 1;\n" });
    commitFiles(project, { "billing/price.ts": "export const price = 2;\n" });
    await buildFirstGraph(project, record.store);
    await runTool("code_graph_area_set", record.store, PLANNER, { name: "billing", purpose: "Payments.", include: ["billing/**"] }, { projectDir: project });
    const section = projectMapSection(project, record.store, 40);
    expect(section).toContain("yet: 1 for all areas.");
    expect(run(printedCommand(section).replace("<your area>", "billing"))).toMatchObject({ status: 0, stderr: "" });
    expect(projectMapSection(project, record.store, 40)).not.toContain("not compared");
  });

  test("of a workspace says it for each repo that has commits left, and names the repo in the command", async () => {
    const policy = { base_branch: "main", checks: [] };
    for (const name of ["api", "web", "empty"]) {
      mkdirSync(path.join(project, name));
      gitRepo(path.join(project, name), { "price.ts": "export const price = 1;\n" });
      commitFiles(path.join(project, name), { "price.ts": "export const price = 2;\n" });
    }
    record.set("repos", { api: policy, web: policy, empty: policy });
    for (const name of ["api", "web", "empty"]) await buildFirstGraph(project, record.store, name);
    for (const name of ["api", "web"]) await conceptOn("price.ts", name);

    const section = projectMapSection(project, record.store, 40);
    const lineOf = (name: string, told = section) => told.split("\n").find((each) => each.startsWith(`- ${name} on`))!;
    expect(lineOf("api")).toMatch(/yet: 1\. Run `\S+ index api --new`, update what it lists, then run the command it ends with\.$/);
    expect(lineOf("web")).toContain(" index web --new`");
    expect(lineOf("empty")).not.toContain("not compared");
    const listing = run(printedCommand(lineOf("api")));
    expect(listing).toMatchObject({ status: 0, stderr: "" });
    expect(lineOf("api", projectMapSection(project, record.store, 40))).toContain("yet: 1.");
    const [, done] = /run: \S+ index (api .* --done)\n$/.exec(listing.stdout)!;
    expect(run(done!)).toMatchObject({ status: 0, stderr: "" });
    const after = projectMapSection(project, record.store, 40);
    expect(lineOf("api", after)).not.toContain("not compared");
    expect(lineOf("web", after)).toContain("not compared");
  });
});
