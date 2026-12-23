// The graph an earlier tmb kept under .tmb/ (graph.db, or graphs/<repo>.db), before a repo's graph moved
// to the file the `code-graph` command uses. What that graph declares, which no build can make again, is
// copied into the shared file once its base layer is built. A mark beside the old file says what was
// copied, so a declaration removed later never comes back. tmb never deletes an old graph by itself.
import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME, runningName } from "../platform/index.ts";
import { type Actor, type Area, BASE_LAYER, layerRow, listAreas, listConcepts, listDatabases, oldGraphDbPath, openOldGraphDb, recordMiss, TESTS_AREA, upsertArea, upsertConcept, upsertDatabase } from "../graph/index.ts";
import type { Repo } from "./repos.ts";

type Refused = { what: string; why: string };
/** `copied` holds each declaration the shared file has had, so none is written a second time. */
type Mark = { done: boolean; copied: string[]; refused: Refused[] };

/** An old graph file, the bytes it and its side files take, and whether its declarations are all copied. */
export type OldGraph = { repo: string | null; file: string; bytes: number; done: boolean; refused: Refused[] };

const MISSES = "misses";
const filesOf = (file: string): string[] => [file, `${file}-wal`, `${file}-shm`];
const markFile = (file: string): string => `${file}.copied.json`;

function readMark(file: string): Mark {
  try {
    const mark = JSON.parse(readFileSync(markFile(file), "utf8")) as Mark;
    return { done: mark.done === true, copied: mark.copied ?? [], refused: mark.refused ?? [] };
  } catch {
    return { done: false, copied: [], refused: [] };
  }
}

function writeMark(file: string, mark: Mark): void {
  const temporary = `${markFile(file)}.${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(mark, null, 2)}\n`);
  renameSync(temporary, markFile(file));
}

type MissRow = { actor: string; lookup: string; query: string; detail: string };
const missesOf = (db: Database): MissRow[] => db.query("SELECT actor, lookup, query, detail FROM misses ORDER BY id").all() as MissRow[];
const missKey = (miss: MissRow): string => JSON.stringify([miss.actor, miss.lookup, miss.query, miss.detail]);

const sameArea = (area: Area): string => JSON.stringify([area.purpose, area.parent, area.include, area.exclude, area.placements.map((p) => [p.path, p.qualifiedName])]);
/** An area that says nothing of its own, as the built-in tests area does until someone writes it. */
const unwritten = (area: Area): boolean => area.include.length === 0 && area.exclude.length === 0 && area.placements.length === 0;

/** Writes into `db` what `old` declares and `db` has not had, and reads each write back; throws when one differs. */
function copyDeclarations(old: Database, db: Database, repoDir: string, commit: string, copied: Set<string>): Refused[] {
  const actor: Actor = { kind: "program", source: runningName() };
  const refused: Refused[] = [];
  const differs = (what: string): never => {
    throw new Error(`${what} reads back differently from the old graph`);
  };

  const held = new Map(listAreas(db).map((area) => [area.name, area]));
  // Top-level areas first: a nested one needs its parent.
  for (const area of listAreas(old).sort((a, b) => Number(a.parent !== null) - Number(b.parent !== null))) {
    const key = `area:${area.name}`;
    if (copied.has(key)) continue;
    const theirs = held.get(area.name);
    if (theirs !== undefined && !(area.name === TESTS_AREA && theirs.builtin && unwritten(theirs) && !unwritten(area))) {
      copied.add(key);
      continue;
    }
    if (area.name === TESTS_AREA && unwritten(area)) continue;
    const placements = area.placements.map(({ path, qualifiedName }) => ({ path, qualifiedName }));
    const result = upsertArea(db, actor, { name: area.name, purpose: area.purpose, include: area.include, exclude: area.exclude, parent: area.parent ?? undefined, placements }, commit);
    if ("reason" in result) {
      refused.push({ what: `area ${area.name}`, why: result.reason });
      continue;
    }
    if (sameArea(listAreas(db).find((written) => written.name === area.name)!) !== sameArea(area)) differs(`the area ${area.name}`);
    copied.add(key);
  }

  const concepts = new Set(listConcepts(db).map((concept) => concept.name));
  for (const concept of listConcepts(old)) {
    const key = `concept:${concept.name}`;
    if (copied.has(key)) continue;
    if (!concepts.has(concept.name)) {
      const anchors = concept.anchors.map(({ path, qualifiedName }) => ({ path, qualifiedName }));
      const result = upsertConcept(db, actor, { name: concept.name, kind: concept.kind, body: concept.body, anchors, designPage: concept.designPage ?? undefined }, { repoDir, commit });
      if (result.concept === null) {
        const why = [...(result.missing.length > 0 ? [`not in the base branch: ${result.missing.join(", ")}`] : []), ...(result.pageGone === null ? [] : [`its design page: there is ${result.pageGone}`])];
        refused.push({ what: `concept ${concept.name}`, why: why.join("; ") });
        continue;
      }
      const written = listConcepts(db).find((row) => row.name === concept.name)!;
      const said = (row: typeof concept) => JSON.stringify([row.kind, row.body, row.designPage, row.anchors.map((a) => [a.path, a.qualifiedName])]);
      if (said(written) !== said(concept)) differs(`the concept ${concept.name}`);
    }
    copied.add(key);
  }

  const databases = new Set(listDatabases(db).map((database) => database.name));
  for (const database of listDatabases(old)) {
    const key = `database:${database.name}`;
    if (copied.has(key)) continue;
    if (!databases.has(database.name)) {
      const { name, purpose, include, exclude } = database;
      const result = upsertDatabase(db, actor, { name, purpose, include, exclude });
      if ("reason" in result) {
        refused.push({ what: `database ${name}`, why: result.reason });
        continue;
      }
      const said = (row: typeof database) => JSON.stringify([row.purpose, row.include, row.exclude]);
      if (said(listDatabases(db).find((row) => row.name === name)!) !== said(database)) differs(`the database ${name}`);
    }
    copied.add(key);
  }

  if (!copied.has(MISSES)) {
    const there = new Map<string, number>();
    for (const miss of missesOf(db)) there.set(missKey(miss), (there.get(missKey(miss)) ?? 0) + 1);
    const misses = missesOf(old);
    for (const miss of misses) {
      const left = there.get(missKey(miss)) ?? 0;
      if (left > 0) there.set(missKey(miss), left - 1);
      else recordMiss(db, JSON.parse(miss.actor) as Actor, miss.lookup, miss.query, miss.detail);
    }
    const now = new Map<string, number>();
    for (const miss of missesOf(db)) now.set(missKey(miss), (now.get(missKey(miss)) ?? 0) + 1);
    for (const miss of misses) {
      const count = now.get(missKey(miss)) ?? 0;
      if (count === 0) differs(`the miss of ${miss.lookup} ${miss.query}`);
      now.set(missKey(miss), count - 1);
    }
    copied.add(MISSES);
  }
  return refused;
}

const notCopied = (file: string, db: Database, why: string): string => `WARNING, the areas, concepts, databases and misses of the old code graph ${file} are not all copied into ${db.filename}: ${why}`;

/**
 * Copies the old graph's declarations into `db`, the repo's shared graph, once it holds a base layer,
 * unless the mark says it is done. Returns the warning to give when something was not copied, else null.
 * Never throws: a read does not fail for a copy, which the next one tries again.
 */
export function copyOldGraph(projectDir: string, repo: Repo, db: Database): string | null {
  const file = oldGraphDbPath(projectDir, repo.name);
  if (!existsSync(file) || readMark(file).done) return null;
  try {
    const base = layerRow(db, BASE_LAYER);
    if (base === null) return null;
    const old = openOldGraphDb(projectDir, repo.name);
    let mark: Mark;
    try {
      // The write lock first: of two processes copying at once, the second sees what the first wrote.
      mark = db
        .transaction(() => {
          const before = readMark(file);
          if (before.done) return before;
          const copied = new Set(before.copied);
          const refused = copyDeclarations(old, db, repo.dir, base.commit_sha, copied);
          return { done: refused.length === 0, copied: [...copied], refused };
        })
        .immediate();
    } finally {
      old.close();
    }
    writeMark(file, mark);
    if (mark.done) return null;
    const list = mark.refused.map(({ what, why }) => `${what} (${why})`).join("; ");
    return notCopied(file, db, `${list}. Write each again under the same name with code_graph_area_set, code_graph_concept_set or code_graph_database_set, which then stands.`);
  } catch (error) {
    return notCopied(file, db, `${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim()}. The next lookup tries again.`);
  }
}

/** The project's old graph files: .tmb/graph.db and every .db under .tmb/graphs. */
export function oldGraphs(projectDir: string): OldGraph[] {
  const graphs = path.join(projectDir, PROJECT_DIR_NAME, "graphs");
  const names = existsSync(graphs) ? (readdirSync(graphs, { recursive: true }) as string[]).filter((name) => name.endsWith(".db")).sort() : [];
  return [null, ...names.map((name) => name.slice(0, -".db".length).split(path.sep).join("/"))].flatMap((repo) => {
    const file = oldGraphDbPath(projectDir, repo);
    if (!existsSync(file)) return [];
    const bytes = filesOf(file).reduce((sum, part) => sum + (statSync(part, { throwIfNoEntry: false })?.size ?? 0), 0);
    const { done, refused } = readMark(file);
    return [{ repo, file, bytes, done, refused }];
  });
}

/** Removes an old graph whose declarations are all copied, with its side files; the mark stays. */
export function removeOldGraph(graph: OldGraph): void {
  if (!readMark(graph.file).done) throw new Error(`${graph.file} is not copied yet, so it stays`);
  for (const part of filesOf(graph.file)) rmSync(part, { force: true });
}
