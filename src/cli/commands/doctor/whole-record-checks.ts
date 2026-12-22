// Whether the record is whole (trustmybot/tmb#257): runs with no cost, old prices, and tasks that name no repo
// in a workspace. Each reads only and is a warning at most.
import { PLUGIN_IMPORT, type Settings, type Store, tasksWithNoRepo } from "../../../engine/index.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { finding, plural } from "./use.ts";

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

/** How old the last good read of the price file is before doctor says so: a week of daily copies that failed. */
const OLD_PRICES_MS = 7 * 24 * 60 * 60_000;

/** Prices a project needs and tmb could not copy for a week, or ever; nothing when they are fresh, not needed or not copied by this tmb. */
export function pricesCheck(env: DoctorEnv, store: Store): Finding[] {
  if (!env.copiesPrices) return [];
  const { readAt, failure } = store.prices.copyState();
  const old = readAt === null ? failure !== null : env.now().getTime() - Date.parse(readAt) > OLD_PRICES_MS;
  if (!old || store.prices.usedModels().length === 0) return [];
  const since = readAt === null ? "the vendors' prices were never copied" : `the vendors' prices are old: last copied ${readAt}`;
  return [finding("prices", { status: "warn", summary: failure === null ? since : `${since}; the last try failed: ${failure}`, fix: { say: `\`${env.program.name} sync prices\` copies them now` } })];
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
