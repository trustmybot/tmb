// `tmb doctor` and a graph an earlier tmb kept under .tmb/: it names each with its size and deletes none;
// only for one all carried over into the repo's graph does it give the command that does.
import { Database } from "bun:sqlite";
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import path from "node:path";
import { listAreas, openGraphDb, recordMiss, upsertDatabase } from "@trustmybot/code-graph";
import { runChecks, runDoctorCommand } from "../../../src/cli/commands/doctor/index.ts";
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

const database = (name: string, purpose = "The shop.") => (db: Db) => {
  upsertDatabase(db, { kind: "human" }, { name, purpose, include: ["db/**"] });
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

/** Gives a graph file the schema version `version`, as one a tmb of that schema made. */
function atSchema(file: string, version: number): void {
  const db = new Database(file);
  db.run(`PRAGMA user_version = ${version}`);
  db.close();
}

/** Overwrites the last page of a graph file only, so its header and table list still read. */
function damage(file: string): void {
  const fd = openSync(file, "r+");
  writeSync(fd, Buffer.alloc(4096, 0x5a), 0, 4096, statSync(file).size - 4096);
  closeSync(fd);
}

const found = () => of(runChecks(env()), "code graph").filter((finding) => finding.summary.includes("old code graph"));

describe("an old code graph", () => {
  test("is named with its size, and only one all carried over gets the delete command, which --fix never runs", async () => {
    const old = oldGraph(null, "shop");
    // Never compared: the next lookup copies it.
    expect(found()).toMatchObject([{ status: "warn", fix: { say: expect.stringContaining("the next lookup") } }]);
    expect(JSON.stringify(found())).not.toContain("rm -f");

    compared(old);
    expect(found()[0]!.details).toEqual(["database shop (missing): purpose The shop.; include db/**"]);
    expect(JSON.stringify(found())).not.toContain("rm -f");

    inGraph(undefined, null, database("shop"));
    expect(found()).toMatchObject([{ status: "ok", summary: expect.stringMatching(/\(\d+ kB\), is all carried over into/) }]);
    expect(found()[0]!.details).toEqual([`once no session on an older tmb is open, delete it with: rm -f -- ${old} ${old}-wal ${old}-shm`]);
    await runDoctorCommand(["--fix"], env(), io(answering("y").ask).io);
    expect(existsSync(old)).toBe(true);
  });

  test("names what the shared graph lacks or holds with another text, whatever the mark says, and gets no command", () => {
    const old = oldGraph(null, "shop");
    inGraph(".tmb", null, database("audit", "Old."));
    inGraph(".tmb", null, (db) => {
      for (const query of ["coupon", "refund"]) recordMiss(db, { kind: "human" }, "code_graph_find", query, "nothing");
    });
    inGraph(undefined, null, database("audit", "Shared."));
    // Both settled by the mark, as after the shared graph is put back to an earlier state.
    compared(old, { "database:shop": JSON.stringify(["The shop.", ["db/**"], []]), "database:audit": JSON.stringify(["Old.", ["db/**"], []]) });

    const [finding] = found();
    expect(finding).toMatchObject({
      status: "warn",
      summary: expect.stringContaining("does not hold all it declares"),
      details: ["database audit (different): purpose Old.; include db/**", "database shop (missing): purpose The shop.; include db/**", "2 recorded misses (missing): they go with the file"],
    });
    expect(finding!.fix?.say).toContain("code_graph_*_set tools, then delete .tmb/graph.db by hand; that drops the rest named here");
    expect(JSON.stringify(finding)).not.toContain("all carried over");
    expect(JSON.stringify(finding)).not.toContain("rm -f");
  });

  test("that cannot be read is named with the reason, not as one a lookup copies", () => {
    writeFileSync(path.join(project, ".tmb", "graph.db"), "not a database ".repeat(500));

    const [finding] = found();
    expect(finding).toMatchObject({ status: "warn", summary: expect.stringMatching(/stays: it cannot be read: .*not a database/) });
    expect(finding!.fix).toBeUndefined();
    expect(JSON.stringify(finding)).not.toContain("the next lookup");
  });

  test("of an older schema, never copied, is one the next lookup copies, and stays as it was", () => {
    const old = oldGraph(null, "shop");
    atSchema(old, 17);
    // As a graph at rest is: all in the one file.
    for (const suffix of ["-wal", "-shm"]) rmSync(`${old}${suffix}`, { force: true });
    const was = readFileSync(old);
    const copies = () => {
      expect(found()).toMatchObject([{ status: "warn", fix: { say: expect.stringContaining("the next lookup") } }]);
      expect(JSON.stringify(found())).not.toContain("cannot be");
    };

    // No shared graph yet; then one of the older schema too; then a current one.
    copies();
    inGraph(undefined, null, () => {});
    const shared = path.join(project, ".code-graph", "graph.db");
    atSchema(shared, 17);
    copies();
    atSchema(shared, 28);
    copies();
    expect(readFileSync(old)).toEqual(was);
    expect(statSync(`${old}-wal`, { throwIfNoEntry: false })?.size ?? 0).toBe(0);
  });

  test("of an older schema its -wal alone holds is one the next lookup copies", () => {
    const old = oldGraph(null, "shop");
    // An older tmb's session still open: what it wrote is not yet in the file itself.
    const writer = new Database(old);
    try {
      writer.run("PRAGMA user_version = 17");
      expect(statSync(`${old}-wal`).size).toBeGreaterThan(0);
      expect(found()).toMatchObject([{ fix: { say: expect.stringContaining("the next lookup") } }]);
    } finally {
      writer.close();
    }
  });

  test("of an older schema, copied before, is one the next lookup upgrades and compares again", () => {
    const old = oldGraph(null, "shop");
    compared(old);
    atSchema(old, 17);
    const upgrades = () => {
      const findings = found();
      expect(findings).toMatchObject([{ status: "warn", summary: expect.stringMatching(/stays: it is of an older schema.*was copied into .* before/), fix: { say: "the next lookup of the code graph upgrades it and compares it again" } }]);
      expect(JSON.stringify(findings)).not.toContain("cannot be");
    };

    upgrades();
    // As right after an update of tmb: no lookup has upgraded the shared graph either.
    atSchema(path.join(project, ".code-graph", "graph.db"), 17);
    upgrades();
  });

  test("damaged, is found so by a whole-file check only when it was never copied", () => {
    const old = oldGraph(null, "shop");
    atSchema(old, 17);
    damage(old);
    expect(found()[0]!.summary).toMatch(/graph\.db .*it cannot be read: /);
    expect(found()[0]!.fix).toBeUndefined();

    // Copied before, the damage goes unseen, which shows that no such check ran: it is left to the lookup.
    compared(old);
    expect(found()).toMatchObject([{ summary: expect.stringContaining("it is of an older schema"), fix: { say: expect.stringContaining("the next lookup") } }]);

    // A mark made with another shared graph is no copy into this one.
    writeFileSync(`${old}.copied.json`, JSON.stringify({ graph: "another", said: {}, left: [], at: "" }));
    expect(found()[0]!.summary).toContain("it cannot be read: ");
  });

  test("that is a database but no graph is not taken for one of an older schema", () => {
    mkdirSync(path.join(project, ".tmb", "graphs"));
    const other = new Database(path.join(project, ".tmb", "graphs", "api.db"), { create: true });
    other.run("CREATE TABLE notes (body TEXT)");
    other.close();
    record.set("repos", { api: { base_branch: "main", checks: ["true"] } });
    expect(found().find((finding) => finding.summary.includes("api.db"))!.summary).toContain("cannot be read: ");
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
