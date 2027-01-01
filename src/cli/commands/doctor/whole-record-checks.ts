// Whether the record is whole (trustmybot/tmb#257): runs with no cost or duration, amounts that are not what the host says, old prices, and tasks that name no repo
// in a workspace. Each reads only and is a warning at most.
import { DURATION_WINDOW_DAYS, PLUGIN_IMPORT, type Run, type Settings, type Store, tasksWithNoRepo, windowStart } from "../../../engine/index.ts";
import { displayTitle } from "../record.ts";
import type { DoctorEnv, Finding } from "./types.ts";
import { finding, plural } from "./use.ts";

/**
 * The ended runs with no cost or no duration, and the ended sessions with no cost, by reason. Only the
 * window of the last DURATION_WINDOW_DAYS warns: what is older cannot be measured any more, so it is one
 * figure in the details. A run whose agent never started is no gap.
 */
export function costCheck(store: Store, now: Date): Finding {
  const since = windowStart(now);
  const { recent, older } = store.measureGaps(since);
  const sessions = store.sessionsEndedWithoutCost(since);
  const window = `the last ${DURATION_WINDOW_DAYS} days`;
  // Runs brought from the plugin are counted too, so an old gap is not read as a new fault.
  const migrated = store.listImports(PLUGIN_IMPORT).length > 0 ? ", runs migrated from the plugin included" : "";
  const before = older.runs + sessions.older === 0 ? [] : [`before ${window}: ${plural(older.runs, "run")} and ${plural(sessions.older, "session")} with a measure missing${migrated}`];
  if (recent.runs + sessions.recent === 0) {
    const summary = recent.ended === 0 ? `no run ended in ${window}` : `every one of ${plural(recent.ended, "run")} that ended in ${window} carries its cost and duration`;
    return finding("run costs", { status: "ok", summary, ...(before.length === 0 ? {} : { details: before }) });
  }
  const reasons: [count: number, line: string][] = [
    [recent.noStop, `${plural(recent.noStop, "run")} with no cost: no stop of the agent reached tmb`],
    [recent.noUsage, `${plural(recent.noUsage, "run")} with no cost: the agent's stop carried no usage`],
    [recent.noDuration, `${plural(recent.noDuration, "run")} with no duration: the end is before the start`],
    [sessions.recent, `${plural(sessions.recent, "main session")} with no cost`],
  ];
  return finding("run costs", {
    status: "warn",
    summary: `${recent.runs} of ${plural(recent.ended, "run")} and ${plural(sessions.recent, "main session")} that ended in ${window} lack a measure`,
    details: [...reasons.filter(([count]) => count > 0).map(([, line]) => line), ...before],
    fix: { say: "shown only: the host reported no measure for those, so what the work cost is not whole" },
  });
}

/**
 * The part by which a run's amount may differ from the cost its host names before doctor says so. Of the 64 priced
 * runs compared when it was chosen, 63 lay within 2%, on roundings and a request or two, and the one
 * with a wrong count was off by nearly half (trustmybot/tmb#1436).
 */
export const HOST_COST_DIFFERENCE = 0.02;

const money = (currency: string, amount: number) => `${currency} ${amount.toLocaleString("en-US", { maximumSignificantDigits: 4, useGrouping: false })}`;

/** A run's amount beside the cost its host names, and the part of the larger one they differ by; null when they cannot be compared, as when some of the run's tokens have no price. */
function besideHostCost({ id, amount, vendorReportedCost: host }: Run): { id: string; amount: string; host: string; difference: number } | null {
  if (host === null || amount === null || amount.lines.length === 0 || amount.missing.length > 0 || amount.lines.some(({ currency }) => currency !== host.currency)) return null;
  const sum = (end: "low" | "high") => amount.lines.reduce((total, line) => total + line[end], 0);
  // Where more than one price may apply, the end of the range nearer to the host's cost counts.
  const nearest = Math.min(Math.max(host.amount, sum("low")), sum("high"));
  const larger = Math.max(nearest, host.amount);
  return { id, amount: money(host.currency, nearest), host: money(host.currency, host.amount), difference: larger === 0 ? 0 : Math.abs(nearest - host.amount) / larger };
}

/** The runs of the last DURATION_WINDOW_DAYS whose amount is not what their host says they cost, which shows a wrong count or a wrong price; nothing when every one agrees. */
export function hostCostCheck(store: Store, now: Date): Finding[] {
  const compared = store.runsWithHostCost(windowStart(now)).flatMap((run) => besideHostCost(run) ?? []);
  const off = compared.filter(({ difference }) => difference > HOST_COST_DIFFERENCE).sort((a, b) => b.difference - a.difference);
  const [largest] = off;
  if (largest === undefined) return [];
  const percent = (part: number) => `${Math.round(part * 100)}%`;
  return [finding("host costs", {
    status: "warn",
    summary: `${off.length} of ${plural(compared.length, "run")} that ended in the last ${DURATION_WINDOW_DAYS} days ${off.length === 1 ? "has" : "have"} an amount more than ${percent(HOST_COST_DIFFERENCE)} from the cost ${off.length === 1 ? "its host" : "their hosts"} reported, the largest ${largest.amount} where the host says ${largest.host} (${percent(largest.difference)})`,
    details: [`runs, the largest difference first: ${off.map(({ id }) => id).join(", ")}`],
    fix: { say: "shown only: the count of those runs' tokens or the price they took may be wrong" },
  })];
}

/** How old the last good read of the price file is before doctor says so: a week of daily copies that failed. */
const OLD_PRICES_MS = 7 * 24 * 60 * 60_000;

/** Prices a project needs and tmb could not copy for a week, or ever; nothing when they are fresh, not needed or not copied by this tmb. */
export function pricesCheck(env: DoctorEnv, store: Store): Finding[] {
  if (!env.copiesPrices) return [];
  const { readAt, failure } = store.prices.copyState();
  const old = readAt === null ? failure !== null : env.now().getTime() - Date.parse(readAt) > OLD_PRICES_MS;
  if (!old || store.modelRequests.modelsByProvider().length === 0) return [];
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
    details: tasks.map((task) => `task ${env.showRecordTitles ? "" : `${task.id} `}"${displayTitle(task.title, "untitled task")}"`),
    fix: { say: `\`${env.program.name} init\` again gives each task the repo its migration, branch or pull request shows; one that nothing shows stays as it is` },
  });
}
