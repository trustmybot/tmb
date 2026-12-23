// `tmb doctor` and a graph an earlier tmb kept under .tmb/: it names each with its size and deletes none;
// only for one all carried over into the repo's graph does it give the command that does.
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync, existsSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { listAreas, listConcepts, listDatabases, openGraphDb, recordMiss, upsertArea, upsertConcept, upsertDatabase } from "@trustmybot/code-graph";
import { runChecks, runDoctorCommand, sessionStartLine } from "../../../src/cli/commands/doctor/index.ts";
import { openView } from "../../../src/engine/workspace/fresh.ts";
import { git } from "../../lib/git.ts";
import { answering, env, io, of, project, record, setUpEachTest } from "./doctor-fixtures.ts";

setDefaultTimeout(30_000);

setUpEachTest();

type Db = ReturnType<typeof openGraphDb>;

/** Writes into the project's shared graph, or with `dataDir` ".tmb" into an old one, as an older tmb does. */
function inGraph(dataDir: string | undefined, repo: string | null, use: (db: Db) => void, dir: string = project): void {
  const db = openGraphDb(dir, repo, { program: "tmb", dataDir });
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
function compared(file: string, said: Record<string, string> = {}, repo: string | null = null): void {
  let graph = "";
  // A repo's shared graph is in its own folder.
  inGraph(undefined, null, (db) => {
    graph = listAreas(db).find((area) => area.name === "tests")!.id;
  }, repo === null ? project : path.join(project, repo));
  writeFileSync(`${file}.copied.json`, JSON.stringify({ graph, said, left: [], at: "" }));
}

const found = () => of(runChecks(env()), "code graph").filter((finding) => finding.summary.includes("old code graph"));

describe("an old code graph", () => {
  test("is named with its size, and only one all carried over gets the delete command, which --fix never runs", async () => {
    const old = oldGraph(null, "shop");
    // Never compared: the next lookup copies it.
    expect(found()).toMatchObject([{ status: "warn", fix: { say: expect.stringContaining("the next lookup") } }]);
    expect(JSON.stringify(found())).not.toContain("rm -f");

    compared(old);
    expect(found()[0]!.details).toEqual(["database shop: not copied yet"]);
    expect(JSON.stringify(found())).not.toContain("rm -f");

    inGraph(undefined, null, database("shop"));
    expect(found()).toMatchObject([{ status: "ok", summary: expect.stringMatching(/\(\d+ kB\), is all carried over into/) }]);
    expect(found()[0]!.details).toEqual([`once no session on an older tmb is open, delete it with: rm -f -- ${old} ${old}-wal ${old}-shm`]);
    // Information, not a fault: no line at a session start.
    expect(sessionStartLine(env())).toBeNull();

    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(old)).toBe(true);
  });

  test("is not all carried over while the shared graph, restored from before the copy, lacks what was copied", async () => {
    const shared = path.join(project, ".code-graph", "graph.db");
    const files = ["", "-wal", "-shm"];
    const move = (from: string, to: string) => {
      for (const suffix of files) {
        rmSync(`${to}${suffix}`, { force: true });
        if (existsSync(`${from}${suffix}`)) copyFileSync(`${from}${suffix}`, `${to}${suffix}`);
      }
    };
    const lookup = async () => {
      const view = await openView(project, record.store);
      view.db.close();
      return view.freshness.warning ?? "";
    };
    const held = () => {
      let names: string[] = [];
      inGraph(undefined, null, (db) => {
        names = [...listAreas(db).filter((area) => area.include.length > 0), ...listConcepts(db), ...listDatabases(db)].map((entry) => entry.name);
      });
      return names;
    };
    await lookup();
    const backup = path.join(project, ".code-graph", "backup.db");
    move(shared, backup);
    const commit = git(project, "rev-parse", "main");
    const human = { kind: "human" } as const;
    // Declared in the shared graph, then moved to where an older tmb kept it, and the copy made before put back.
    inGraph(undefined, null, (db) => {
      const written = [
        ...["pricing", "tests"].map((name) => upsertArea(db, human, { name, purpose: "Prices.", include: ["a.ts"], exclude: [] }, commit)),
        upsertConcept(db, human, { name: "Loyalty", kind: "rule", body: "A rule.", anchors: [{ path: "a.ts", qualifiedName: "a" }] }, { repoDir: project, commit }),
      ];
      expect(written.filter((result) => "reason" in result)).toEqual([]);
      database("shop")(db);
      for (const query of ["coupon", "refund"]) recordMiss(db, human, "code_graph_find", query, "nothing");
    });
    move(shared, path.join(project, ".tmb", "graph.db"));
    move(backup, shared);
    expect(held()).toEqual([]);
    await lookup();
    expect(held().sort()).toEqual(["Loyalty", "pricing", "shop", "tests"]);
    expect(found()).toMatchObject([{ status: "ok", summary: expect.stringContaining("is all carried over") }]);
    expect(JSON.stringify(found())).toContain("rm -f");

    move(backup, shared);
    // The base moving has the next lookup compare again.
    writeFileSync(path.join(project, "b.ts"), "export const b = 1;\n");
    git(project, "add", "b.ts");
    git(project, "commit", "-qm", "second");
    expect(await lookup()).not.toContain("old code graph");
    expect(held()).toEqual([]);

    const [finding] = found();
    expect(finding).toMatchObject({ status: "warn", summary: expect.stringContaining("was copied into") });
    expect(finding!.details).toEqual(["area tests", "area pricing", "concept Loyalty", "database shop", "2 recorded misses"].map((what) => `${what}: copied before, not there now`));
    expect(finding!.fix?.say).toContain("removed there since, or lost with an earlier state of that graph");
    expect(finding!.fix?.say).toContain("delete .tmb/graph.db by hand");
    expect(finding!.fix?.say).toContain("code_graph_*_set tools");
    expect(JSON.stringify(finding)).not.toContain("all carried over");
    expect(JSON.stringify(finding)).not.toContain("rm -f");
  });

  test("names what was copied and is gone beside what is not copied yet", () => {
    const old = oldGraph(null, "shop");
    inGraph(".tmb", null, database("audit"));
    compared(old, { "database:shop": JSON.stringify(["The shop.", ["db/**"], []]) });

    const [finding] = found();
    expect(finding!.details).toEqual(["database audit: not copied yet", "database shop: copied before, not there now"]);
    expect(finding!.fix?.say).toContain("the next lookup");
    expect(finding!.fix?.say).toContain("removed there since, or lost");
  });

  test("in a folder with a space in its name gets a command that deletes it and its side files", () => {
    record.set("repos", { "my app": { base_branch: "main", checks: ["true"] } });
    const old = oldGraph("my app", null);
    compared(old, {}, "my app");
    for (const suffix of ["-wal", "-shm"]) writeFileSync(`${old}${suffix}`, "");

    const command = found()[0]!.details![0]!.split("delete it with: ")[1]!;
    expect(Bun.spawnSync(["sh", "-c", command], { cwd: project }).exitCode).toBe(0);
    for (const suffix of ["", "-wal", "-shm"]) expect(existsSync(`${old}${suffix}`)).toBe(false);
  });

  test("shows what a declaration changed after its copy says there, and both ways out", () => {
    const old = oldGraph(null, "shop");
    compared(old, { "database:shop": "as it was" });

    const [finding] = found();
    expect(finding!.details).toEqual(['database shop: changed in the old graph after its copy, which now says ["The shop.",["db/**"],[]]']);
    expect(finding!.fix?.say).toContain("a changed one as the old graph says it");
    expect(finding!.fix?.say).toContain("delete .tmb/graph.db by hand");
  });

  test("of an exempt repo is said to be read by no lookup of tmb, and gets no command", () => {
    oldGraph("api", "shop");
    record.set("repos", { api: { base_branch: "main", checks: ["true"], exempt: true } });

    expect(found()).toMatchObject([{ status: "warn", summary: expect.stringContaining("is of the exempt repo api: tmb reads no graph for it"), details: ["database shop"] }]);
    expect(JSON.stringify(found())).not.toContain("rm -f");
    expect(found()[0]!.summary).not.toContain("belongs to no repo");
  });

  test("of no repo of the project is said to be copied by no lookup, and gets no command", async () => {
    const declaring = oldGraph("apps/web", "shop");
    const empty = oldGraph("api", null);
    const [api, web] = found();
    expect(web!.summary).toContain("belongs to no repo of this project any more, so no lookup copies it; it stays");
    expect(web!.details).toEqual(["database shop"]);
    expect(web!.fix).toBeUndefined();
    expect(api!.summary).toMatch(/graphs\/api\.db \(\d+ kB\), belongs to no repo.*it declares nothing/);
    expect(api!.fix).toBeUndefined();

    expect(JSON.stringify(found())).not.toContain("rm -f");

    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(declaring)).toBe(true);
    expect(existsSync(empty)).toBe(true);
  });
});
