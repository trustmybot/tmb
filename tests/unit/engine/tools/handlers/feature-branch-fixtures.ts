// The setup the feature-branch-*.test.ts files share: a real git repository in a scratch folder, with a project
// record and an issue, and the helpers that start, commit and read tasks on it.
import { Database } from "bun:sqlite";
import { afterEach, beforeEach } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { featureStart, issueCreate, reviewRecord, taskClose, taskStart, toolCatalog } from "../../../../../src/engine/tools/handlers/index.ts";
import { openProjectStore, projectDbPath, writeSetting } from "../../../../../src/engine/index.ts";
import type { GithubGuardReader } from "../../../../../src/engine/platform/index.ts";
import { type Actor, panelAt, type Store } from "../../../../../src/engine/record/index.ts";
import { entryColumns, entryData } from "../../../../../src/engine/record/packed-entries.ts";
import { ordinaryItemsOf, panelItemsOf, panelStateOf, partOf, rulingItemsOf } from "../../../../../src/engine/tools/handlers/panel-review.ts";
import { numbered } from "../../../../../src/engine/tools/handlers/review-checklist.ts";
import { git } from "../../../../lib/git.ts";
import { madeOnce } from "../../../../lib/made-once.ts";
import { gitRepo, OWN_IDENTITY } from "../../../../lib/project.ts";
import { openCopiedProjectStore, openedStore } from "../../../../lib/record.ts";
import { allStoredEvents } from "../../../../lib/store-fixtures.ts";
import { allDone, reviewTicks } from "../../../../lib/checklist.ts";

export { refusal, asyncRefusal } from "../../../../lib/refusal.ts";

export const HUMAN: Actor = { kind: "human" };
export const PLANNER: Actor = { kind: "agent", role: "planner", host: "host-a" };
export const WORKER: Actor = { kind: "agent", role: "worker", host: "host-a" };
export const REVIEWER: Actor = { kind: "agent", role: "reviewer", host: "host-a" };
export const FEATURE = "feat/goal";

export let scratch: string;
export let project: string;
export let store: Store;
export let issueId: string;

/** Makes a new scratch folder with a project, its record and an issue, the ones the exports then name. */
export function openFeatureProject(): void {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "tmb-feature-")));
  project = path.join(scratch, "project");
  gitRepo(project, { ".gitignore": ".tmb/\n", "README.md": "hello\n" }, "main", OWN_IDENTITY);
  store = openedStore(openCopiedProjectStore(project));
  writeSetting(store, HUMAN, "base_branch", "main");
  writeSetting(store, HUMAN, "checks", ["true"]);
  issueId = issueCreate(store, HUMAN, { title: "The goal" }).id;
}

/** Closes the record and removes the scratch folder. */
export function closeFeatureProject(): void {
  store.close();
  rmSync(scratch, { recursive: true, force: true });
}

/** Gives each test of the calling file a fresh project; bun runs every file in one process, so each file calls this once. */
export function useFeatureProject(): void {
  beforeEach(openFeatureProject);
  afterEach(closeFeatureProject);
}

/** The user's `gh` as a test has it: none, so no test starts the real one. */
const NO_GH: GithubGuardReader = () => ({ ok: false, why: "no gh in a test", notFound: false });

/** The context the operation table gives a handler: the project, with tmb's tool catalog for the close's doc review. */
export const context = () => ({ projectDir: project, toolCatalog: toolCatalog(), githubApi: NO_GH });

export function branches(): string[] {
  return git(project, "branch", "--format=%(refname:short)").split("\n").sort();
}

export function startTask(files: string[], fields: Record<string, unknown> = {}) {
  return taskStart(store, PLANNER, { issue_id: issueId, kind: "code", intent: `Change ${files.join(", ")}`, files, criteria: ["SC1"], ...fields }, context());
}

/** Writes `text` to `file` in the worktree and commits it, as a worker would; returns the commit. */
export function commitFile(worktree: string, file: string, text = `${file}\n`): string {
  mkdirSync(path.dirname(path.join(worktree, file)), { recursive: true });
  writeFileSync(path.join(worktree, file), text);
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", `write ${file}`);
  return git(worktree, "rev-parse", "HEAD");
}

export function tip(): string {
  return git(project, "rev-parse", FEATURE);
}

/** Merges `base` into `branch` with plain git, through a checkout of its own, as any agent would; returns the new tip. */
export function mergeInto(dir: string, holder: string, branch: string, base = "main"): string {
  git(dir, "worktree", "add", "-q", holder, branch);
  git(holder, "merge", "-q", "--no-edit", base);
  const tipNow = git(holder, "rev-parse", "HEAD");
  git(dir, "worktree", "remove", "--force", holder);
  return tipNow;
}

type ProjectFile = { file: string; link: boolean; runs: boolean; text: string };

/** Every file, link and empty folder under the project but the record's database, by its path there, a folder's ending in `/`: `text` is the file's bytes, one character each, or where the link points. */
function projectFiles(folder = project): ProjectFile[] {
  const db = path.basename(projectDbPath(project));
  // Not readdirSync's own `recursive`: bun's follows a link to a folder.
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(db))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((entry) => {
      const at = path.join(folder, entry.name);
      if (entry.isDirectory()) {
        const inside = projectFiles(at);
        return inside.length > 0 ? inside : [{ file: `${path.relative(project, at)}/`, link: false, runs: false, text: "" }];
      }
      const link = entry.isSymbolicLink();
      return [{ file: path.relative(project, at), link, runs: !link && (statSync(at).mode & 0o111) !== 0, text: link ? readlinkSync(at) : readFileSync(at, "latin1") }];
    });
}

type Table = { name: string; rows: Record<string, unknown>[] };

/** The record's ordinary and virtual tables with their rows, an entry of the log with the values it packs. */
function recordTables(): Table[] {
  const db = new Database(projectDbPath(project), { readonly: true });
  try {
    const tables = db.query<{ name: string }, []>(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'virtual') AND name <> 'sqlite_schema' ORDER BY name",
    ).all();
    return tables.map(({ name }) => ({ name, rows: name === "events" ? (allStoredEvents(db) as Table["rows"]) : db.query<Record<string, unknown>, []>(`SELECT * FROM "${name}"`).all() }));
  } finally {
    db.close();
  }
}

/** The columns that name the scratch folder, such as a task's worktree; the full-text index reads its texts from the others. */
function columnsNamingScratch(): { table: string; column: string }[] {
  return recordTables().filter(({ name }) => name !== "search").flatMap(({ name, rows }) => {
    const columns = new Set(rows.flatMap((row) => Object.keys(row).filter((column) => String(row[column]).includes(scratch))));
    return [...columns].map((column) => ({ table: name, column }));
  });
}

type Naming = { scratch: string; files: string[]; columns: { table: string; column: string }[] };

/** Puts this test's scratch folder where the copy names the one it was made in; the record's triggers refuse a change of an event, so they are off meanwhile. */
function nameThisScratch({ scratch: from, files, columns }: Naming): void {
  for (const file of files) {
    const at = path.join(project, file);
    writeFileSync(at, readFileSync(at, "latin1").replaceAll(from, scratch), "latin1");
  }
  const db = new Database(projectDbPath(project));
  try {
    db.transaction(() => {
      const triggers = db.query<{ name: string; sql: string }, []>("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger'").all();
      for (const { name } of triggers) db.run(`DROP TRIGGER "${name}"`);
      for (const { table, column } of columns) db.run(`UPDATE "${table}" SET "${column}" = replace("${column}", ?, ?) WHERE instr("${column}", ?)`, [from, scratch, from]);
      // The search above saw an entry's packed values too, which SQL cannot reach.
      const packed = db.query<Parameters<typeof entryData>[0], []>("SELECT id, data, packed FROM events WHERE packed IS NOT NULL").all();
      for (const row of packed) {
        const text = JSON.stringify(entryData(row));
        if (!text.includes(from)) continue;
        const { data, packed: again } = entryColumns(JSON.parse(text.replaceAll(from, scratch)) as Record<string, unknown>);
        db.query("UPDATE events SET data = ?, packed = ? WHERE id = ?").run(data, again, row.id);
      }
      for (const { sql } of triggers) db.run(sql);
      db.run("INSERT INTO search (search) VALUES ('rebuild')");
    })();
  } finally {
    db.close();
  }
}

/** The rows with each id as the count of ids before it and no times: two tests that did the same differ in these alone. */
function withoutIdsAndTimes(rows: string): string {
  const ids = new Map<string, number>();
  return rows
    .replace(/\b[0-7][0-9A-HJKMNP-TV-Z]{25}\b/g, (id) => `id ${ids.get(id) ?? ids.set(id, ids.size).get(id)}`)
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, "a time");
}

/** What the scratch folder holds beside the project, such as a remote or a checkout. */
function besideProject(): string[] {
  return readdirSync(scratch).filter((name) => name !== path.basename(project));
}

/**
 * The project as `setup` leaves it, and what `setup` returned: made once per test process for the same
 * `name`, `args` and state of the project before, then copied over this test's project, so `store` and
 * `issueId` are the copy's. `args` holds everything else that decides what `setup` does, as JSON shows it.
 * A project that names its scratch folder, or has files beside it there (a remote, a checkout), gets
 * no copy: `setup` runs on it as it is. An id made before the setup does not hold in the copy, which has
 * the ids of the project it was made from: take ids from what `setup` returns, or read them from the record after it.
 */
export async function preparedProject<T>(name: string, args: unknown[], setup: () => Promise<T>): Promise<T> {
  const before = JSON.stringify([projectFiles(), recordTables()]);
  if (besideProject().length > 0 || before.includes(scratch)) return await setup();
  const { folder, value } = madeOnce(JSON.stringify([name, args, withoutIdsAndTimes(before)]), async (kept) => {
    const result = await setup();
    const beside = besideProject();
    if (beside.length > 0) throw new Error(`the setup "${name}" leaves ${beside.join(", ")} beside the project, which a copy would lose`);
    // Closed, the record's database file is the whole record.
    store.close();
    const naming = projectFiles().filter(({ text }) => text.includes(scratch));
    if (naming.some(({ link }) => link) || (JSON.stringify(result) ?? "").includes(scratch)) {
      throw new Error(`the setup "${name}" leaves a link into its scratch folder or returns that folder's path, which a copy would keep`);
    }
    cpSync(project, kept, { recursive: true, verbatimSymlinks: true });
    return { result, issueId, naming: { scratch, files: naming.map(({ file }) => file), columns: columnsNamingScratch() } };
  });
  const made = await value;
  store.close();
  rmSync(project, { recursive: true, force: true });
  cpSync(folder, project, { recursive: true, verbatimSymlinks: true });
  nameThisScratch(made.naming);
  store = openedStore(openProjectStore(project, { create: false }));
  issueId = made.issueId;
  return structuredClone(made.result);
}

/** A feature branch with one task folded into it; returns its id and tip. */
export function featureWithWork(): Promise<{ featureId: string; tip: string }> {
  return preparedProject("feature with work", [], async () => {
    featureStart(store, HUMAN, { name: FEATURE }, context());
    const started = startTask(["a.ts"], { feature: FEATURE });
    commitFile(started.worktree, "a.ts");
    await taskClose(store, WORKER, allDone(store, started.id), context());
    return { featureId: store.findFeature(FEATURE)!.id, tip: tip() };
  });
}

/** The reviewer's pass of FEATURE at `commit`, from a reviewer run this host started. */
export async function passFeature(commit: string) {
  store.appendRun(REVIEWER, { role: "reviewer" });
  return await reviewRecord(store, REVIEWER, { feature: FEATURE, commit, verdict: "pass", checklist: reviewTicks(store, project, FEATURE, commit) }, context());
}

/**
 * The items the next verdict of `host`, or with none the planner's ruling, marks: asked of the functions the brief and the
 * verdict take them from, since a whole brief starts some forty git processes and most tests only need a verdict to be in.
 */
export function verdictItems(host?: string): string[] {
  const [branch, at] = [store.findFeature(FEATURE)!, tip()];
  const panel = panelAt(branch, at);
  if (panel === null) return numbered(ordinaryItemsOf(store, project, branch, at));
  const state = panelStateOf(store, branch, panel);
  return numbered(host === undefined ? rulingItemsOf(state) : panelItemsOf(store, project, state, partOf(state, host), host));
}
