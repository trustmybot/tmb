// The two migrations: a plugin project into a new single-repo record, and a multi-repo plugin
// project into a workspace's one record.
import { statSync } from "node:fs";
import path from "node:path";
import { PLUGIN_IMPORT, type RepoPolicies, type Store } from "../../../engine/index.ts";
import { copyRecords, type MigrationResult } from "./copy.ts";
import { chooseRepo, MigrationError, pluginRepos, withPluginDb } from "./plugin-db.ts";

/**
 * Copies the plugin project's records at `pluginDbPath` into `store`, in one transaction:
 * either every record carries over or none does. Refuses a database at any schema version
 * but 76, and a record that already holds issues or tasks.
 */
export function migratePluginProject(store: Store, options: { pluginDbPath: string; projectDir: string; repo?: string }): MigrationResult {
  if (!statSync(path.resolve(options.pluginDbPath), { throwIfNoEntry: false })?.isFile()) {
    throw new MigrationError(`no plugin database at ${path.resolve(options.pluginDbPath)}`);
  }
  if (store.listIssues().length > 0 || store.listTasks().length > 0) {
    throw new MigrationError("the tmb record already holds issues or tasks; a migration only fills a new record");
  }
  return withPluginDb(options.pluginDbPath, (db, from, pluginVersion) => {
    const repo = chooseRepo(db, options.repo, options.projectDir);
    return store.transaction(() => copyRecords(db, store, { from, pluginVersion, repo, into: null, withRepoless: true, targets: new Map() }));
  });
}

/** What a workspace migration did: one result per plugin repo copied, and each plugin repo it left out, with why. */
export type WorkspaceMigration = { results: MigrationResult[]; leftOut: { repo: string; reason: string }[] };

/**
 * Why a workspace folder cannot take a plugin repo's rows; null when it can. An exempt repo can:
 * copying history into the record is not work in the repo, and the repo stays exempt.
 */
function targetRefusal(repos: RepoPolicies, name: string): string | null {
  const policy = repos[name];
  if (policy === undefined) return `the workspace has no repo ${JSON.stringify(name)}; its repos are ${Object.keys(repos).join(", ") || "none"}`;
  if (policy.git === false) return `${name} is a folder that is not a repo, so tmb does no work in it`;
  return null;
}

/**
 * Copies a multi-repo plugin project into a workspace's one record (trustmybot/tmb#193), in one
 * transaction. A plugin repo goes to the workspace repo of the same name, or to `into` when
 * `repo` names it; nothing else is guessed. With no `repo`, every plugin repo that maps is
 * copied and each one left out is named. An exempt workspace repo takes the rows like any other
 * and stays exempt; a folder that is not a repo is refused. A plugin repo already migrated into
 * the record is refused, and the plugin's issues of no repo are copied once, with the first
 * migration.
 * Each copied task names its workspace repo; issues stay repo-less.
 */
export function migratePluginWorkspace(
  store: Store,
  repos: RepoPolicies,
  options: { pluginDbPath: string; repo?: string; into?: string },
): WorkspaceMigration {
  if (options.into !== undefined && options.repo === undefined) throw new MigrationError("--into names where --repo's rows go; name the plugin repo with --repo");
  const earlier = store.listImports(PLUGIN_IMPORT).map((entry) => entry.repo);
  const migrated = new Set(earlier.filter((repo): repo is string => repo !== null));
  return withPluginDb(options.pluginDbPath, (db, from, pluginVersion) => {
    const plugin = pluginRepos(db);
    const workspace = Object.keys(repos).sort();
    const sides = `the plugin's repos are ${plugin.join(", ") || "none"}; the workspace's are ${workspace.join(", ") || "none"}`;
    const targets = new Map<string, string>();
    const leftOut: WorkspaceMigration["leftOut"] = [];
    if (options.repo !== undefined) {
      if (!plugin.includes(options.repo)) throw new MigrationError(`the plugin database has no issues in repo ${JSON.stringify(options.repo)}; ${sides}`);
      if (migrated.has(options.repo)) throw new MigrationError(`the plugin's repo ${options.repo} is already migrated into this record`);
      const into = options.into ?? (repos[options.repo] !== undefined ? options.repo : null);
      if (into === null) {
        throw new MigrationError(`the workspace has no repo named ${options.repo}; name where its rows go with --repo ${options.repo} --into <workspace repo>: ${sides}`);
      }
      const refusal = targetRefusal(repos, into);
      if (refusal !== null) throw new MigrationError(`the plugin's repo ${options.repo} cannot go to ${into}: ${refusal}`);
      targets.set(options.repo, into);
    } else {
      for (const name of plugin) {
        if (migrated.has(name)) leftOut.push({ repo: name, reason: "already migrated into this record" });
        else if (repos[name] === undefined) leftOut.push({ repo: name, reason: `the workspace has no repo of that name; map it with --repo ${name} --into <workspace repo>` });
        else {
          const refusal = targetRefusal(repos, name);
          if (refusal !== null) leftOut.push({ repo: name, reason: `${refusal}; map it with --repo ${name} --into <workspace repo>` });
          else targets.set(name, name);
        }
      }
      if (targets.size === 0) {
        const why = leftOut.map((left) => `${left.repo}: ${left.reason}`).join("; ");
        throw new MigrationError(`no plugin repo maps to a workspace repo to migrate (${why || "the plugin has no repos"}); ${sides}`);
      }
    }
    return store.transaction(() => {
      let withRepoless = earlier.length === 0;
      const results: MigrationResult[] = [];
      for (const [repo, into] of targets) {
        results.push(copyRecords(db, store, { from, pluginVersion, repo, into, withRepoless, targets }));
        withRepoless = false;
      }
      return { results, leftOut };
    });
  });
}
