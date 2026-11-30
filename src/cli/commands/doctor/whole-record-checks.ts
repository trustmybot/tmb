// Whether the record is whole (trustmybot/tmb#257): a plugin record that holds more than came
// across, runs with no cost, and tasks that name no repo in a workspace. Each reads only and is a
// warning at most.
import { Database } from "bun:sqlite";
import path from "node:path";
import { findPluginDb } from "../../../adapters/index.ts";
import { inGitWorkTree, PLUGIN_IMPORT, type Settings, type Store, tasksWithNoRepo, unnamedRepos } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { finding, plural } from "./use.ts";

type RepoCounts = { issues: number; tasks: number; runs: number };

/** What the plugin's record holds per plugin repo; a repo of null counts what names none. */
function pluginCounts(file: string): Map<string | null, RepoCounts> | null {
  let db: Database;
  try {
    db = new Database(file, { readonly: true });
  } catch {
    return null;
  }
  try {
    const counts = new Map<string | null, RepoCounts>();
    const at = (repo: string | null) => {
      const row = counts.get(repo) ?? { issues: 0, tasks: 0, runs: 0 };
      counts.set(repo, row);
      return row;
    };
    const taskRepo = "coalesce(t.repo, i.repo)";
    for (const row of db.query("SELECT repo, count(*) AS n FROM issues WHERE id <> -1 GROUP BY repo").all() as { repo: string | null; n: number }[]) at(row.repo).issues = row.n;
    for (const row of db.query(`SELECT ${taskRepo} AS repo, count(*) AS n FROM tasks t LEFT JOIN issues i ON i.id = t.issue_id GROUP BY 1`).all() as { repo: string | null; n: number }[]) {
      at(row.repo).tasks = row.n;
    }
    for (const row of db
      .query(`SELECT ${taskRepo} AS repo, count(*) AS n FROM agent_runs a JOIN tasks t ON t.id = a.task_id LEFT JOIN issues i ON i.id = t.issue_id GROUP BY 1`)
      .all() as { repo: string | null; n: number }[]) {
      at(row.repo).runs = row.n;
    }
    return counts;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

function countsLine(counts: RepoCounts): string {
  return [plural(counts.issues, "issue"), plural(counts.tasks, "task"), plural(counts.runs, "run")].join(", ");
}

/**
 * A plugin record beside this one that holds repos no migration brought over: their counts, and
 * the steps that bring them, init first when the folder's repos are not named yet.
 */
export function pluginHistoryCheck(env: DoctorEnv, projectDir: string, store: Store, settings: Settings): Finding {
  const file = findPluginDb(projectDir);
  if (file === null) return finding("plugin history", { status: "ok", summary: "no plugin record beside this one" });
  const counts = pluginCounts(file);
  if (counts === null) return finding("plugin history", { status: "ok", summary: `the plugin record at ${file} could not be read, so what it holds is not compared` });
  const earlier = store.listImports(PLUGIN_IMPORT).map((entry) => entry.repo);
  const named = [...counts.keys()].filter((repo): repo is string => repo !== null).sort();
  const program = env.program.name;
  const single = settings.repos === null && inGitWorkTree(projectDir);
  let left: string[];
  if (single) {
    // A project of one repo takes one plugin repo: the folder's namesake, or the plugin's only one.
    const folder = path.basename(projectDir);
    const wanted = named.includes(folder) ? folder : named.length === 1 ? named[0]! : null;
    left = earlier.length > 0 || (wanted === null && named.length > 0) ? [] : [wanted ?? ""];
  } else {
    // A migration of a plugin with one repo or none records no repo: it brought everything.
    left = earlier.includes(null) ? [] : named.filter((repo) => !earlier.includes(repo));
  }
  left = left.filter((repo) => {
    const row = counts.get(repo === "" ? null : repo);
    return row !== undefined && row.issues + row.tasks + row.runs > 0;
  });
  if (left.length === 0) return finding("plugin history", { status: "ok", summary: `the plugin record at ${file} holds nothing this record lacks` });
  const details = left.map((repo) => `${repo === "" ? "the plugin's record" : `plugin repo ${repo}`}: ${countsLine(counts.get(repo === "" ? null : repo)!)}`);
  let say: string;
  if (single) {
    say = store.listIssues().length + store.listTasks().length === 0 ? `\`${program} migrate\`` : `shown only: \`${program} migrate\` fills only a new record, and this one holds issues or tasks`;
  } else if (unnamedRepos(projectDir, settings.repos).length > 0) {
    // Migrate by repo needs the workspace's repos named first (trustmybot/tmb#257, point 8).
    say = `two steps: \`${program} init\` again in the project folder, which names its repos; then ${left.map((repo) => `\`${program} migrate --repo ${repo}\``).join(", ")}`;
  } else {
    const repos = settings.repos ?? {};
    say = left.map((repo) => `\`${program} migrate --repo ${repo}${repos[repo] === undefined ? " --into <workspace repo>" : ""}\``).join(", ");
  }
  return finding("plugin history", {
    status: "warn",
    summary: `the plugin record at ${file} holds ${plural(left.length, "repo")} no migration brought here`,
    details,
    fix: { say },
  });
}

/** Ended runs that carry no cost, as a count and a share. */
export function costCheck(store: Store): Finding {
  const { ended, withoutCost } = store.runCostCounts();
  // Runs brought from the plugin are counted too, so an old share is not read as a new fault.
  const migrated = store.listImports(PLUGIN_IMPORT).length > 0 ? ", runs migrated from the plugin included" : "";
  if (withoutCost === 0) return finding("run costs", { status: "ok", summary: ended === 0 ? "no run has ended yet" : `every one of ${plural(ended, "ended run")} carries its cost` });
  const share = Math.round((withoutCost / ended) * 100);
  return finding("run costs", {
    status: "warn",
    summary: `${withoutCost} of ${plural(ended, "ended run")} (${share}%) carry no cost${migrated}`,
    fix: { say: "shown only: the host reported no cost for those runs, so what the work cost is not whole" },
  });
}

/** Tasks that name no repo in a workspace: made before it became one, and not placed since. */
export function repoOfTasksCheck(env: DoctorEnv, store: Store, settings: Settings): Finding {
  const tasks = tasksWithNoRepo(store, settings.repos);
  if (tasks.length === 0) return finding("task repos", { status: "ok", summary: settings.repos === null ? "a project of one repo: its tasks need no repo named" : "every task names its repo" });
  return finding("task repos", {
    status: "warn",
    summary: `${plural(tasks.length, "task names", "tasks name")} no repo, so ${tasks.length === 1 ? "its" : "their"} runs and checks name none either`,
    details: tasks.map((task) => `task ${task.id} "${task.title}"`),
    fix: { say: `\`${env.program.name} init\` again gives each task the repo its migration, branch or pull request shows; one that nothing shows stays as it is` },
  });
}
