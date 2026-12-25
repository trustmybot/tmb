// The graph an earlier tmb kept under .tmb/ (graph.db, or graphs/<repo>.db), before a repo's graph moved
// to the file the `code-graph` command uses. What that graph declares, which no build can make again, is
// copied into the shared file once its base layer is built. A mark beside the old file keeps what each
// declaration said when it was copied or settled, so one removed later never comes back, and one written
// or changed in the old file since is told apart. The mark holds for one shared graph only: into one
// deleted and built again, all is copied again. tmb never deletes an old graph.
import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_DIR_NAME, runningName } from "../platform/index.ts";
import { type Actor, BASE_LAYER, checkUndamaged, GRAPH_SCHEMA_VERSION, graphDbPath, hasOlderSchema, layerRow, listAreas, listConcepts, listDatabases, listStoredAreas, oldGraphDbPath, olderTestsAreaId, openGraphDbReadOnly, openOldGraphDb, openOldGraphDbReadOnly, recordMiss, TESTS_AREA, upsertArea, upsertConcept, upsertDatabase } from "../graph/index.ts";
import { splitSearchTerms } from "../../topic-search.ts";
import type { Repo } from "./repos.ts";

/** A declaration a graph holds: the key that names it, and everything it says. */
type Said = { key: string; what: string; said: string };
/** One of the old graph's that is not carried over, and why. */
type Left = Said & { why: string };
/** `graph` names the shared graph the mark was made with; `said` is what each declaration said when it was copied or settled; `at` is what the last comparison read. */
type Mark = { graph: string; said: Record<string, string>; left: Left[]; at: string };

/** One declaration of an old graph the shared graph does not hold with the same text; `differs` when it holds another under that name. */
type Lacked = { key: string; what: string; reads: string; differs: boolean };

/**
 * An old graph file and the bytes it and its side files take. `lacks` is what it declares that the
 * shared graph does not hold with the same text, all of it for one of no repo of the project (`orphan`);
 * null before a copy is made with that shared graph, when `problem` says why it is not known, or when
 * `upgradeDue`: it was copied before and is of an older schema, which the next lookup upgrades and compares.
 */
export type OldGraph = { repo: string | null; file: string; bytes: number; orphan: boolean; lacks: Lacked[] | null; problem: string | null; upgradeDue: boolean };

const CHANGED = "changed in the old graph after its copy";
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim();
const filesOf = (file: string): string[] => [file, `${file}-wal`, `${file}-shm`];
const markFile = (file: string): string => `${file}.copied.json`;

/** The built-in tests area's id: made with the graph file, kept through rewrites, rebuilds and schema upgrades, and never removed. */
const graphId = (db: Database): string => listAreas(db).find((area) => area.name === TESTS_AREA && area.builtin)!.id;

/** The id of the repo's shared graph, only read: one of an older schema, as before the first lookup after an update of tmb, has it too. */
function sharedGraphId(projectDir: string, repo: string | null): string | null {
  let db: Database;
  try {
    db = openGraphDbReadOnly(projectDir, repo);
  } catch (error) {
    const file = graphDbPath(projectDir, repo);
    if (!hasOlderSchema(file)) throw error;
    return olderTestsAreaId(file);
  }
  try {
    return graphId(db);
  } finally {
    db.close();
  }
}

/** The mark of the old graph `file`, null when there is none for the shared graph named `graph`. */
function readMark(file: string, graph: string): Mark | null {
  try {
    const mark = JSON.parse(readFileSync(markFile(file), "utf8")) as Mark;
    return mark.graph === graph && typeof mark.said === "object" && Array.isArray(mark.left) ? mark : null;
  } catch {
    return null;
  }
}

function writeMark(file: string, mark: Mark): void {
  const temporary = `${markFile(file)}.${process.pid}`;
  writeFileSync(temporary, `${JSON.stringify(mark, null, 2)}\n`);
  renameSync(temporary, markFile(file));
}

/** Changes when the file or its -wal is written; an empty -wal holds nothing, as none does. */
const stampOf = (file: string): string =>
  [file, `${file}-wal`]
    .map((part) => {
      const stat = statSync(part, { bigint: true, throwIfNoEntry: false });
      return stat === undefined || stat.size === 0n ? "" : `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
    })
    .join(" ");

/** The fields that say something, one after the other. */
const readable = (fields: [string, string | readonly string[] | null][]): string =>
  fields.flatMap(([label, value]) => (value === null || value.length === 0 ? [] : [`${label} ${typeof value === "string" ? value : value.join(", ")}`])).join("; ");
const symbols = (list: { path: string; qualifiedName: string | null }[]): string[] => list.map(({ path, qualifiedName }) => (qualifiedName === null ? path : `${path}#${qualifiedName}`));

/** A declaration, as a person reads it and how it is written into another graph: `write` returns why code-graph refused it, or null. */
type Declared = Said & { reads: string; write: (db: Database, repoDir: string, commit: string) => string | null };
type MissRow = { actor: string; lookup: string; query: string; detail: string };

/** All that `db` declares, parents before the areas nested in them. */
function declared(db: Database): Declared[] {
  const actor: Actor = { kind: "program", source: runningName() };
  const areas = listStoredAreas(db)
    // An area that says nothing of its own, as the built-in tests area does until someone writes it, is no declaration.
    .filter((area) => !(area.name === TESTS_AREA && area.builtin && area.include.length === 0 && area.exclude.length === 0 && area.placements.length === 0))
    .sort((a, b) => Number(a.parent !== null) - Number(b.parent !== null))
    .map(({ name, purpose, parent, include, exclude, placements }): Declared => {
      const { shown, searchTerms } = splitSearchTerms(purpose);
      const placed = placements.map(({ path, qualifiedName }) => ({ path, qualifiedName }));
      return {
        key: `area:${name}`,
        what: `area ${name}`,
        said: JSON.stringify([purpose, parent, include, exclude, placed]),
        reads: readable([["purpose", shown], ["search terms", searchTerms], ["parent", parent], ["include", include], ["exclude", exclude], ["placed", symbols(placed)]]),
        write: (to, _repoDir, commit) => {
          const result = upsertArea(to, actor, { name, purpose, include, exclude, parent: parent ?? undefined, placements: placed }, commit);
          return "reason" in result ? result.reason : null;
        },
      };
    });
  const concepts = listConcepts(db).map(({ name, kind, body, designPage, anchors }): Declared => {
    const anchored = anchors.map(({ path, qualifiedName }) => ({ path, qualifiedName }));
    return {
      key: `concept:${name}`,
      what: `concept ${name}`,
      said: JSON.stringify([kind, body, designPage, anchored]),
      reads: readable([["kind", kind], ["body", body], ["design page", designPage], ["anchors", symbols(anchored)]]),
      write: (to, repoDir, commit) => {
        const result = upsertConcept(to, actor, { name, kind, body, anchors: anchored, designPage: designPage ?? undefined }, { repoDir, commit });
        if (result.concept !== null) return null;
        const why = [...(result.missing.length > 0 ? [`not in the base branch: ${result.missing.join(", ")}`] : []), ...(result.pageGone === null ? [] : [`its design page: there is ${result.pageGone}`])];
        return why.join("; ");
      },
    };
  });
  const databases = listDatabases(db).map(({ name, purpose, include, exclude }): Declared => ({
    key: `database:${name}`,
    what: `database ${name}`,
    said: JSON.stringify([purpose, include, exclude]),
    reads: readable([["purpose", purpose], ["include", include], ["exclude", exclude]]),
    write: (to) => {
      const result = upsertDatabase(to, actor, { name, purpose, include, exclude });
      return "reason" in result ? result.reason : null;
    },
  }));
  // Misses have no name, and the same one can be recorded twice: each is named by what it says and which time it is.
  const times = new Map<string, number>();
  const misses = (db.query("SELECT actor, lookup, query, detail FROM misses ORDER BY id").all() as MissRow[]).map((miss): Declared => {
    const said = JSON.stringify([miss.actor, miss.lookup, miss.query, miss.detail]);
    times.set(said, (times.get(said) ?? 0) + 1);
    return {
      key: `miss:${said}#${times.get(said)}`,
      what: `miss ${miss.lookup} ${miss.query}`,
      said,
      reads: miss.detail,
      write: (to) => {
        recordMiss(to, JSON.parse(miss.actor) as Actor, miss.lookup, miss.query, miss.detail);
        return null;
      },
    };
  });
  return [...areas, ...concepts, ...databases, ...misses];
}

const saidBy = (db: Database): Map<string, string> => new Map(declared(db).map(({ key, said }) => [key, said]));

/**
 * What of `old` is not carried over to the graph that says `shared`. Settled are: one that says what it
 * said when it was copied or settled, so one removed from the shared graph since stays removed; one the
 * shared graph says the same; and, the first time, any name the shared graph holds, whose own stays.
 */
function compare(old: readonly Said[], shared: Map<string, string>, mark: Mark): Pick<Mark, "said" | "left"> {
  const said = { ...mark.said };
  const left: Left[] = [];
  for (const { key, what, said: says } of old) {
    const before = Object.hasOwn(said, key);
    if (said[key] === says || shared.get(key) === says || (!before && shared.has(key))) {
      said[key] = says;
      continue;
    }
    // One neither settled nor changed since is one code-graph refused, listed with why.
    const why = before ? `${CHANGED}, which now says ${says}` : mark.left.find((entry) => entry.key === key && entry.said === says)!.why;
    left.push({ key, what, said: says, why });
  }
  return { said, left };
}

/** Writes into `db` what `old` declares and neither the mark nor `db` has, and reads each write back; throws when one differs. */
function copyDeclarations(old: Database, db: Database, repoDir: string, commit: string, mark: Mark): Pick<Mark, "said" | "left"> {
  const theirs = declared(old);
  const held = saidBy(db);
  const written: Declared[] = [];
  const refused: Left[] = [];
  for (const entry of theirs) {
    if (Object.hasOwn(mark.said, entry.key) || held.has(entry.key)) continue;
    const why = entry.write(db, repoDir, commit);
    if (why === null) written.push(entry);
    else refused.push({ key: entry.key, what: entry.what, said: entry.said, why });
  }
  const now = saidBy(db);
  const differs = written.find((entry) => now.get(entry.key) !== entry.said);
  if (differs !== undefined) throw new Error(`the ${differs.what} reads back differently from the old graph`);
  return compare(theirs, now, { ...mark, left: refused });
}

const notCopied = (file: string, db: Database, why: string): string => `WARNING, the areas, concepts, databases and misses of the old code graph ${file} are not all copied into ${db.filename}: ${why}`;

/**
 * Copies the old graph's declarations into `db`, the repo's shared graph, once it holds a base layer. The
 * old graph is opened only when it, the base or this build's graph schema moved since the last comparison. Returns the warning to
 * give when something is not carried over, else null. Never throws: a read does not fail for a copy,
 * which the next one tries again.
 */
export function copyOldGraph(projectDir: string, repo: Repo, db: Database): string | null {
  const file = oldGraphDbPath(projectDir, repo.name);
  if (!existsSync(file)) return null;
  try {
    const base = layerRow(db, BASE_LAYER);
    if (base === null) return null;
    // Read before the old graph is: a write made while it is copied changes the stamp again.
    // The schema is counted, so one a newer schema left behind is opened, and with that upgraded.
    const at = `${base.commit_sha} ${stampOf(file)} schema ${GRAPH_SCHEMA_VERSION}`;
    const graph = graphId(db);
    let mark = readMark(file, graph);
    if (mark?.at !== at) {
      const old = openOldGraphDb(projectDir, repo.name);
      try {
        // The write lock first: of two processes copying at once, the second sees what the first wrote.
        mark = db.transaction(() => ({ graph, ...copyDeclarations(old, db, repo.dir, base.commit_sha, readMark(file, graph) ?? { graph, said: {}, left: [], at }), at })).immediate();
      } finally {
        old.close();
      }
      writeMark(file, mark);
    } else if (mark.left.length > 0) {
      // Writing one in the shared graph settles it, which needs nothing from the old graph.
      const now = compare(mark.left, saidBy(db), mark);
      if (now.left.length < mark.left.length) {
        mark = { graph, ...now, at };
        writeMark(file, mark);
      }
    }
    if (mark.left.length === 0) return null;
    const list = mark.left.map(({ what, why }) => `${what} (${why})`).join("; ");
    const advice = [
      ...(mark.left.some(({ why }) => !why.startsWith(CHANGED)) ? ["Write each refused one again under the same name with code_graph_area_set, code_graph_concept_set or code_graph_database_set, which then stands."] : []),
      ...(mark.left.some(({ why }) => why.startsWith(CHANGED))
        ? [`A changed one is not written over the shared graph's: write it there as the old graph now says it, or, to keep the shared graph's, delete ${file} by hand, which also drops all else it holds that is not carried over.`]
        : []),
    ];
    return notCopied(file, db, `${list}. ${advice.join(" ")}`);
  } catch (error) {
    return notCopied(file, db, `${reasonOf(error)}. The next lookup tries again.`);
  }
}

/** Compares what the old graph declares with what the shared one holds, as both are now. */
function lacking(projectDir: string, repo: string | null, orphan: boolean): Pick<OldGraph, "lacks" | "problem" | "upgradeDue"> {
  const unknown = { lacks: null, problem: null, upgradeDue: false };
  const file = oldGraphDbPath(projectDir, repo);
  const target = graphDbPath(projectDir, repo);
  let problem = "cannot be read";
  try {
    let theirs: Declared[] = [];
    try {
      const old = openOldGraphDbReadOnly(projectDir, repo);
      try {
        theirs = declared(old);
      } finally {
        old.close();
      }
    } catch (error) {
      if (orphan || !hasOlderSchema(file)) throw error;
      // The mark first: the check reads the whole file, and one copied before is the next lookup's to open.
      if (existsSync(markFile(file)) && existsSync(target)) {
        problem = `cannot be compared with ${target}`;
        const graph = sharedGraphId(projectDir, repo);
        if (graph !== null && readMark(file, graph) !== null) return { ...unknown, upgradeDue: true };
        problem = "cannot be read";
      }
      // Not copied: the next lookup upgrades the file and copies it, unless it is damaged.
      checkUndamaged(file);
      return unknown;
    }
    let held = new Map<string, string>();
    if (!orphan) {
      if (!existsSync(target)) return unknown;
      problem = `cannot be compared with ${target}`;
      const shared = openGraphDbReadOnly(projectDir, repo);
      try {
        if (readMark(file, graphId(shared)) === null) return unknown;
        held = saidBy(shared);
      } finally {
        shared.close();
      }
    }
    const lacks = theirs.filter(({ key, said }) => held.get(key) !== said).map(({ key, what, reads }) => ({ key, what, reads, differs: held.has(key) }));
    return { ...unknown, lacks };
  } catch (error) {
    return { ...unknown, problem: `${problem}: ${reasonOf(error)}` };
  }
}

/** The project's old graph files: .tmb/graph.db and every .db under .tmb/graphs. `repos` names a workspace's repos; null, the project is its one repo. */
export function oldGraphs(projectDir: string, repos: readonly string[] | null): OldGraph[] {
  const graphs = path.join(projectDir, PROJECT_DIR_NAME, "graphs");
  const names = existsSync(graphs) ? (readdirSync(graphs, { recursive: true }) as string[]).filter((name) => name.endsWith(".db")).sort() : [];
  return [null, ...names.map((name) => name.slice(0, -".db".length).split(path.sep).join("/"))].flatMap((repo) => {
    const file = oldGraphDbPath(projectDir, repo);
    if (!existsSync(file)) return [];
    const bytes = filesOf(file).reduce((sum, part) => sum + (statSync(part, { throwIfNoEntry: false })?.size ?? 0), 0);
    const orphan = repos === null ? repo !== null : repo === null || !repos.includes(repo);
    return [{ repo, file, bytes, orphan, ...lacking(projectDir, repo, orphan) }];
  });
}
