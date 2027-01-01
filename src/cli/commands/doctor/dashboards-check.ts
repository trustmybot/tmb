// The machine's check of running dashboards: each moves to the installed build by itself, and one that
// cannot is named with why and how to start it again. It only reads.
import { dashboardUrl } from "../../../dashboard/index.ts";
import { dashboardEntries } from "../../updates/index.ts";
import { dashboardCommand } from "../dashboard.ts";
import { finding } from "./program-checks.ts";
import { DASHBOARDS_CHECK, type DoctorEnv, type Finding } from "./types.ts";

export function dashboardsCheck(env: DoctorEnv): Finding[] {
  const { name } = env.program;
  const running = dashboardEntries(env.stateDir).filter((entry) => env.isRunning(entry.pid));
  // A run from source is not the installed build, so only what a dashboard says of itself counts then.
  const late = running.filter((entry) => (env.installed === null ? entry.stays !== null : entry.build !== env.version));
  if (late.length === 0) return [finding(DASHBOARDS_CHECK, { status: "ok", summary: running.length === 0 ? "no dashboard is running" : "no running dashboard stays on an older build" })];
  return late.map(({ project, port, build, stays }) => {
    const which = `the dashboard of ${project} at ${dashboardUrl(port)} runs ${name} ${build}`;
    if (stays === null) return finding(DASHBOARDS_CHECK, { status: "ok", summary: `${which} and is about to move to ${env.version}` });
    return finding(DASHBOARDS_CHECK, {
      status: "warn",
      summary: `${which} and stays on it: ${stays}`,
      fix: { say: `press Ctrl+C where it runs, then run \`${dashboardCommand(name, port)}\` in ${project} again` },
    });
  });
}
