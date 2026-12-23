// `tmb doctor` and a graph an earlier tmb kept under .tmb/: it names each with its size, and `--fix`
// removes, on the Human's yes, only those that hold nothing left to carry over into the repo's graph.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { listAreas, openGraphDb, upsertDatabase } from "@trustmybot/code-graph";
import { runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { answering, env, io, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

type Db = ReturnType<typeof openGraphDb>;

/** Writes into the project's shared graph, or with `dataDir` ".tmb" into an old one, as an older tmb does. */
function inGraph(dataDir: string | undefined, repo: string | null, use: (db: Db) => void): void {
  const db = openGraphDb(project, repo, { program: "tmb", dataDir });
  try {
    use(db);
  } finally {
    db.close();
  }
}

const database = (name: string) => (db: Db) => {
  upsertDatabase(db, { kind: "human" }, { name, purpose: "The shop.", include: ["db/**"] });
};

/** An old graph that declares the database `declares`, or nothing. */
function oldGraph(repo: string | null, declares: string | null): string {
  inGraph(".tmb", repo, declares === null ? () => {} : database(declares));
  return path.join(project, ".tmb", repo === null ? "graph.db" : `graphs/${repo}.db`);
}

/** The mark of an old graph tmb has compared with the project's shared graph before. */
function compared(file: string, said: Record<string, string> = {}): void {
  let graph = "";
  inGraph(undefined, null, (db) => {
    graph = listAreas(db).find((area) => area.name === "tests")!.id;
  });
  writeFileSync(`${file}.copied.json`, JSON.stringify({ graph, said, left: [], at: "" }));
}

const found = () => of(runChecks(env()), "code graph").filter((finding) => finding.summary.includes("old code graph"));

describe("an old code graph", () => {
  test("is named with its size, and --fix removes it only while all it declares is carried over, after a yes", async () => {
    const old = oldGraph(null, "shop");
    // Never compared: the next lookup copies it.
    expect(found()).toMatchObject([{ status: "warn", fix: { say: expect.stringContaining("the next lookup") } }]);
    expect(found()[0]!.fix?.apply).toBeUndefined();

    compared(old);
    expect(found()[0]!.details).toEqual(["database shop: not copied yet"]);
    expect(found()[0]!.fix?.apply).toBeUndefined();

    inGraph(undefined, null, database("shop"));
    expect(found()[0]!.summary).toMatch(/\(\d+ kB\), is copied into/);
    // Nothing of it is a line at a session start: an older session may still read these files.
    expect(sessionStartLine(env())).toBeNull();

    const no = answering("n");
    await runDoctorCommand(["--fix"], env(), io(no.ask).io);
    expect(no.asked.join("")).toContain("graph.db");
    expect(existsSync(old)).toBe(true);

    // Written between the check and the yes: the removal compares again and keeps the file.
    const offered = found()[0]!.fix!.apply!;
    inGraph(".tmb", null, database("late"));
    expect(offered()).toStartWith("Kept: ");
    expect(existsSync(old)).toBe(true);

    inGraph(undefined, null, database("late"));
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(old)).toBe(false);
  });

  test("shows what a declaration changed after its copy says there, and both ways out", () => {
    const old = oldGraph(null, "shop");
    compared(old, { "database:shop": "as it was" });

    const [finding] = found();
    expect(finding!.details).toEqual(['database shop: changed in the old graph after its copy, which now says ["The shop.",["db/**"],[]]']);
    expect(finding!.fix?.say).toContain("a changed one as the old graph says it");
    expect(finding!.fix?.say).toContain("delete .tmb/graph.db by hand");
  });

  test("of an exempt repo is treated as one of no repo", () => {
    oldGraph("api", "shop");
    record.set("repos", { api: { base_branch: "main", checks: ["true"], exempt: true } });

    expect(found()).toMatchObject([{ summary: expect.stringContaining("so no lookup copies it; it stays"), details: ["database shop"] }]);
  });

  test("of no repo of the project is said to be copied by no lookup, and is never offered for removal", async () => {
    const declaring = oldGraph("apps/web", "shop");
    const empty = oldGraph("api", null);
    const [api, web] = found();
    expect(web!.summary).toContain("belongs to no repo of this project any more, so no lookup copies it; it stays");
    expect(web!.details).toEqual(["database shop"]);
    expect(web!.fix).toBeUndefined();
    expect(api!.summary).toMatch(/graphs\/api\.db \(\d+ kB\), belongs to no repo.*it declares nothing/);
    expect(api!.fix).toBeUndefined();

    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(declaring)).toBe(true);
    expect(existsSync(empty)).toBe(true);
  });
});
